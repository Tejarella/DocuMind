"""The encrypted database, run history files, old chats, Word export, phone photos, Home, reminder timing and settings."""
import io
import json
import os
import sqlite3
import zipfile
from datetime import date, datetime, timedelta

import docx
import httpx
import pymupdf
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import select
from test_deadlines import add

from app import autobackup, autostart, chatfiles, deadlines, history, phone, pipeline, reading, upkeep, vault
from app.auth import current_user
from app.config import DATA, HISTORY
from app.db import Clause, Document, RagSession, RagTurn, Session, Setting, User, init_db


@pytest.fixture
def web():
    init_db()
    app = FastAPI()
    for part in (autobackup, autostart, chatfiles, deadlines, phone, upkeep):
        app.include_router(part.router)
    app.dependency_overrides[current_user] = lambda: User(id=1, username="admin", name="Admin")
    yield TestClient(app)
    history.set_encrypted(False)
    with Session() as s:
        for d in s.scalars(select(Document).where(Document.filename == "made up")):
            history.delete_document(d.id)
            s.delete(d)
        for x in [*s.scalars(select(RagSession).where(RagSession.username == "made up")), *s.scalars(select(Setting).where(Setting.key.like("remind%")))]:
            s.delete(x)
        s.commit()


def chat(*turns, title="", days_ago=0):
    at = datetime.now() - timedelta(days=days_ago)
    with Session() as s:
        c = RagSession(id=f"test-{at:%d%H%M%S%f}", title=title, user_id=1, username="made up", started_at=at, last_at=at,
                       turns=[RagTurn(question=q, result={"kind": "answer", "lines": [{"text": a, "cite": [1]}], "sources": [], "widgets": [], **more}, created_at=at) for q, a, more in turns])
        s.add(c)
        s.commit()
        return c.id


# ---------- encrypted database ----------
def test_a_readable_database_gets_encrypted(tmp_path):
    path = tmp_path / "old.db"
    con = sqlite3.connect(path)
    con.executescript("PRAGMA journal_mode=WAL; CREATE TABLE t (a, b); CREATE INDEX i ON t (a); INSERT INTO t VALUES (1, 'secret vendor'), (2, 'ok');")
    con.close()
    vault.encrypt(path)
    vault.encrypt(path)                                                 # the second start changes nothing
    assert b"secret vendor" not in path.read_bytes() and not vault.readable(path) and [f.name for f in tmp_path.iterdir()] == ["old.db"]
    assert vault.connect(path).execute("SELECT b FROM t ORDER BY a").fetchall() == [("secret vendor",), ("ok",)]
    with pytest.raises(vault.sqlite.DatabaseError):
        vault.sqlite.connect(path).execute("SELECT * FROM t")


def test_the_real_database_is_encrypted(web):
    add("policy", "Nobody may read this sentence.")
    assert not vault.readable(DATA / "documind.db")
    assert not any(b"Nobody may read" in f.read_bytes() for f in DATA.glob("documind.db*"))


# ---------- run history ----------
def test_run_history_can_be_encrypted_and_back(web):
    i, c = add("policy", "Private text"), chat(("What is private?", "This answer", {}))
    history.save_document(i)
    with Session() as s:
        history._save_chat(s.get(RagSession, c))
    assert web.get("/api/run-history").json() == {"folder": str(HISTORY), "encrypted": False}
    assert web.put("/api/run-history", json={"encrypted": True}).json()["encrypted"] is True
    files = [f for f in HISTORY.rglob("*") if f.is_file()]
    assert {f.suffix for f in files} == {".locked"} and not any(b"Private text" in f.read_bytes() or b"This answer" in f.read_bytes() for f in files)
    z = zipfile.ZipFile(io.BytesIO(web.get("/api/export/run-history.zip").content))
    assert json.loads(z.read(f"documents/{i}_made_up.json"))["pages"][0]["text"] == "Private text" and json.loads(z.read(f"rag sessions/{c}.json"))["questions"][0]["question"] == "What is private?"
    web.put("/api/run-history", json={"encrypted": False})
    assert {f.suffix for f in HISTORY.rglob("*") if f.is_file()} == {".json"} and json.loads((HISTORY / f"documents/{i}_made_up.json").read_text(encoding="utf-8"))["pages"]


# ---------- chats ----------
def test_old_chats_are_found(web):
    old = chat(("Notice period of Nimbus?", "Ninety days before the end.", {}), ("And in Hindi?", "नब्बे दिन", {}), title="Nimbus", days_ago=9)
    new = chat(("Total spend", "₹4,000", {"sources": [{"doc_id": 1, "doc": "Nimbus MSA v2", "page": 1, "text": "x"}]}))
    find = lambda q: [(r["id"], r["matches"]) for r in web.get("/api/chat-search", params={"q": q}).json()]
    assert find("ninety DAYS") == [(old, 1)] and find("नब्बे") == [(old, 1)] and find("nimbus") == [(new, 1), (old, 1)] and find("ninety spend") == []
    assert "Ninety days" in web.get("/api/chat-search", params={"q": "ninety"}).json()[0]["text"]


def test_answers_as_a_word_file(web):
    doc = add("contract", "x", "Nimbus MSA")
    with Session() as s:
        s.get(Document, doc).clauses = [Clause(number="7", page=2, text="t", risk="low", title="Fees", why="Late fee", fix="Lower it"), Clause(number="9", page=2, text="t", risk="high", title="Liability", why="No limit", fix="Add a cap")]
        s.commit()
    bill = add("invoice", "x", vendor="Acme", invoice_date=date(2026, 5, 2), total=123456.0)
    c = chat(("Risks?", "One high risk.", {"widgets": [{"type": "risks", "doc_id": doc}], "sources": [{"doc_id": doc, "doc": "Nimbus MSA", "page": 2, "text": "No limit applies."}]}),
             ("By month?", "May is highest.", {"widgets": [{"type": "chart", "by": "month", "unit": "money", "points": [{"label": "2026-05", "value": 5000.0, "invoices": 2}]}, {"type": "invoices", "doc_ids": [bill, 99999]}]}),
             ("What changed?", "One change.", {"note": "Page 1 only.", "widgets": [{"type": "changes", "old": {"id": 1, "name": "v1"}, "new": {"id": 2, "name": "v2"}, "changes": [{"change": "Added", "old": None, "new": {"number": "4", "text": "New duty", "page": 1, "risk": ""}}]}]}), title="Work: ₹/\\ notes")
    r = web.get(f"/api/chats/{c}/answers.docx")
    d = docx.Document(io.BytesIO(r.content))
    cells = [[[x.text for x in row.cells] for row in t.rows] for t in d.tables]
    assert [row[0] for row in cells[0]] == ["Risk", "High", "Low"] and cells[1][1] == ["May 2026", "₹5,000", "2"] and cells[2][1] == ["Acme", "A-1", "2 May 2026", "₹1,23,456"] and cells[3][1] == ["Added", "", "4 New duty"]
    assert any(p.text.startswith("[1] Nimbus MSA, page 2: “No limit applies.”") for p in d.paragraphs) and "Work" in r.headers["content-disposition"]
    with Session() as s:
        last = s.get(RagSession, c).turns[-1].id
    assert len(docx.Document(io.BytesIO(web.get(f"/api/chats/{c}/answers.docx", params={"turn": last}).content)).tables) == 1
    assert web.get("/api/chats/none/answers.docx").status_code == 404


# ---------- phone photos ----------
def picture(kind, size=(300, 400)):
    out = io.BytesIO()
    if kind == "HEIF":
        import pillow_heif
        pillow_heif.from_pillow(Image.new("RGB", size, "white")).save(out)
    else:
        exif = Image.Exif()
        exif[0x0112] = 6                                                # the phone was held on its side
        Image.new("RGB", size, "white").save(out, kind, exif=exif)
    return out.getvalue()


def test_photos_from_a_phone(web, monkeypatch):
    got = []
    monkeypatch.setattr(phone, "_network_address", lambda: "127.0.0.1")
    monkeypatch.setattr(pipeline, "accept", lambda s, name, data, user_id: got.append((name, data)) or Document(filename=name))
    assert web.get("/api/phone").json() == {"open": False}
    opened = web.post("/api/phone").json()
    link, one = opened["link"], ("photos", ("a.jpg", picture("JPEG"), "image/jpeg"))
    assert opened["qr"].startswith("data:image/svg+xml") and "Take a photo" in httpx.get(link).text
    root = link.rsplit("/", 1)[0]
    assert [httpx.get(f"{root}/{x}").status_code for x in ("", "wrong", "docs", "openapi.json", "api/documents")] == [404] * 5 and httpx.post(f"{root}/wrong", files=[one]).status_code == 404
    assert httpx.post(link, files=[one]).json() == {"added": 1}
    assert httpx.post(f"{link}?together=true", files=[one, ("photos", ("b.heic", picture("HEIF"), "image/heic"))]).json() == {"added": 1}
    assert httpx.post(link, files=[("photos", ("x.pdf", b"%PDF-1.4", "application/pdf"))]).status_code == 422
    assert httpx.post(link, files=[("photos", ("x.jpg", b"\xff\xd8\xffbroken", "image/jpeg"))] * 2, params={"together": True}).status_code == 422
    pages = pymupdf.open(stream=got[1][1], filetype="pdf")
    assert got[0][0].endswith(".jpg") and got[1][0].endswith(".pdf") and len(pages) == 2 and pages[0].rect.width > pages[0].rect.height       # turned upright
    assert web.get("/api/phone").json()["received"] == 2 and web.delete("/api/phone").json() == {"open": False}
    for _ in range(50):
        try:
            httpx.get(link, timeout=1)
        except httpx.TransportError:
            break
    else:
        pytest.fail("The address is still open.")


def test_iphone_photos_open():
    assert reading.sniff(picture("HEIF")) == "image" and reading.photo(picture("HEIF")).size == (300, 400)
    with pytest.raises(reading.BadFile, match="HEIC"):
        reading.sniff(b"\0\0\0 ftypisom")                               # a video


# ---------- Home, reminders, settings ----------
def test_home_shows_what_needs_you(web):
    day = date.today()
    late, soon = add("invoice", "x", vendor="Late", invoice_date=day - timedelta(days=50)), add("invoice", "x", vendor="Soon", invoice_date=day - timedelta(days=20))
    broken, odd = add("other", "x", "Broken"), add("invoice", "x", "Odd", vendor="Odd", invoice_date=day, flags=["open"])
    ends = add("contract", f"starts on 1 January 2020. It ends on {day + timedelta(days=40):%d %B %Y}.", "Lease")
    with Session() as s:
        d = s.get(Document, broken)
        d.status, d.error = "failed", "This file is damaged."
        s.commit()
    mine = lambda: [(r["kind"], r["doc_id"], r["tone"]) for r in web.get("/api/today").json()["items"] if r["doc_id"] in (late, soon, broken, odd, ends)]
    assert [x for x in mine() if x[2] != "plain"] == [("payment", late, "bad"), ("alert", odd, "bad"), ("failed", broken, "bad")]
    everything = web.get("/api/today").json()                           # what isn't close yet comes last and isn't counted
    tones = [r["tone"] == "plain" for r in everything["items"]]
    assert ("payment", soon, "plain") in mine() and ("contract", ends, "plain") in mine() and tones == sorted(tones)
    assert everything["counts"]["contract"] == sum(r["kind"] == "contract" and r["tone"] != "plain" for r in everything["items"])
    assert web.get("/api/reminders").json() == {"payment_days": 7, "contract_days": 30} and web.put("/api/reminders", json={"payment_days": 0, "contract_days": 30}).status_code == 422
    assert web.put("/api/reminders", json={"payment_days": 14, "contract_days": 60}).json() == {"payment_days": 14, "contract_days": 60}
    assert ("payment", soon, "warn") in mine() and ("contract", ends, "warn") in mine()


def test_space_used(web):
    r = web.get("/api/storage").json()
    assert r["used"]["database"] > 0 and r["total"] == sum(r["used"].values()) and 0 < r["free"] < r["disk"]


def test_putting_a_backup_back(web, monkeypatch):
    name = web.post("/api/backups").json()["name"]
    monkeypatch.delenv("DOCUMIND_BACKGROUND", raising=False)
    assert "manage.py restore" in web.post(f"/api/backups/{name}/restore").json()["detail"] and not (DATA / "restore.txt").exists()
    monkeypatch.setenv("DOCUMIND_BACKGROUND", "1")
    assert web.post("/api/backups/other.zip/restore").status_code == 404 and web.post(f"/api/backups/{name}/restore").status_code == 202
    assert (DATA / "restore.txt").read_text(encoding="utf-8").endswith(name)
    (DATA / "restore.txt").unlink()


@pytest.mark.skipif(os.name != "nt", reason="Windows only")
def test_start_with_windows(web, monkeypatch):
    import winreg
    monkeypatch.setattr(autostart, "RUN_KEY", r"Software\DocuMind-test")          # not the real one
    try:
        assert web.get("/api/autostart").json() | {"in_background": False} == {"available": True, "on": False, "in_background": False}
        assert web.put("/api/autostart", json={"on": True}).json()["on"] is True and "DocuMind.pyw" in autostart.COMMAND and autostart.STARTER.exists()
        assert web.put("/api/autostart", json={"on": False}).json()["on"] is False
    finally:
        winreg.DeleteKey(winreg.HKEY_CURRENT_USER, r"Software\DocuMind-test")
