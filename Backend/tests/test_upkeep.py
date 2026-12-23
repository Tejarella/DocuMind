"""The bin, daily backups, finding documents and the error log. No language model and no search models needed."""
import logging
import zipfile
from datetime import date, datetime, timedelta

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from test_deadlines import add

from app import autobackup, deadlines, errorlog, history, library, pipeline, recycle, search, storage
from app.auth import current_user
from app.config import FILES
from app.db import Document, Session, Setting, User, init_db


@pytest.fixture
def web(monkeypatch):
    monkeypatch.setattr(search, "remove", lambda doc_id: None)
    monkeypatch.setattr(pipeline, "index_document", lambda s, doc: None)
    init_db()
    app = FastAPI()
    for part in (recycle, autobackup, library, errorlog, deadlines):
        app.include_router(part.router)
    app.dependency_overrides[current_user] = lambda: User(id=1, username="admin", name="Admin")
    yield TestClient(app)
    with Session() as s:
        for d in s.scalars(select(Document).where(Document.filename == "made up")):
            storage.delete_document(d.id)
            s.delete(d)
        for b in s.scalars(select(recycle.Binned)).all():
            recycle.erase(s, b)
        for x in s.scalars(select(Setting).where(Setting.key == "backup_folder")):
            s.delete(x)
        s.commit()


def throw_away(doc_id):
    with Session() as s:
        return recycle.put(s, s.get(Document, doc_id))


def test_bin_and_back(web):
    i = add("invoice", "Total for the red chairs", "Acme, A-1", vendor="Acme", invoice_date=date(2026, 11, 1), flags=["held"], items=[{"description": "Chair", "qty": 1, "rate": 5.0, "amount": 5.0}])
    storage.save(f"{i}_original", b"the file")
    storage.save(f"{i}_page1", b"a picture")
    web.put(f"/api/payments/{i}", json={"due_on": "2026-12-20"})
    web.put(f"/api/documents/{i}/tags", json={"tags": ["Office"]})
    before = web.get("/api/library", params={"q": "chairs"}).json()["documents"]
    history.save_document(i)

    number = throw_away(i)
    assert web.get("/api/library", params={"q": "chairs"}).json()["total"] == 0 and web.get("/api/payments").json()["payments"] == []
    assert not list(FILES.glob(f"{i}_*.enc")) and not list(history.DOCUMENTS.glob(f"{i}_*.json"))
    assert b"red chairs" not in (FILES / f"bin{number}_rows.enc").read_bytes()          # encrypted, like the files
    assert [b["name"] for b in web.get("/api/bin").json()] == ["Acme, A-1"]

    assert web.post(f"/api/bin/{number}/restore").json() == {"doc_id": i}
    assert web.get("/api/library", params={"q": "chairs"}).json()["documents"] == before
    with Session() as s:
        d = s.get(Document, i)
        assert (d.invoice.vendor, d.invoice.items[0]["description"], d.flags[0].status) == ("Acme", "Chair", "held")
        assert deadlines.payments(s)[0]["due_on"] == date(2026, 12, 20)
    assert storage.load(f"{i}_original") == b"the file" and storage.load(f"{i}_page1") == b"a picture"
    assert web.get("/api/bin").json() == [] and not list(FILES.glob("bin*")) and list(history.DOCUMENTS.glob(f"{i}_*.json"))


def test_bin_when_the_number_or_the_file_is_taken(web):
    first = add("policy", "one", "First")
    storage.save(f"{first}_original", b"first")
    number = throw_away(first)
    second = add("policy", "two", "Second")
    storage.save(f"{second}_original", b"second")
    new = web.post(f"/api/bin/{number}/restore").json()["doc_id"]
    assert new != second and storage.load(f"{new}_original") == b"first" and storage.load(f"{second}_original") == b"second"

    number = throw_away(new)
    with Session() as s:
        s.get(recycle.Binned, number).sha256 = "abc"
        s.get(Document, second).sha256 = "abc"
        s.commit()
    assert web.post(f"/api/bin/{number}/restore").status_code == 409


def test_bin_empties_itself(web):
    old, new = (throw_away(add("policy", "x", n)) for n in ("Old", "New"))
    with Session() as s:
        s.get(recycle.Binned, old).deleted_at -= timedelta(days=31)
        s.commit()
        assert recycle.empty_old(s) == 1
    assert [b["id"] for b in web.get("/api/bin").json()] == [new] and not list(FILES.glob(f"bin{old}_*"))
    assert web.delete(f"/api/bin/{new}").status_code == 200 and web.delete(f"/api/bin/{new}").status_code == 404


def test_daily_backup(web, tmp_path):
    where = tmp_path / "my backups"
    assert web.put("/api/backups", json={"folder": "backups"}).status_code == 422
    assert web.put("/api/backups", json={"folder": str(where)}).json()["backups"] == []
    assert autobackup.make_if_due() is False                                     # nothing to lose yet
    add("policy", "x")
    (where / "holiday photos.zip").write_bytes(b"mine")
    for n in range(8):
        (where / (datetime.now() - timedelta(days=n + 2)).strftime(autobackup.NAME)).write_bytes(b"old")
    assert autobackup.make_if_due() is True and autobackup.make_if_due() is False
    shown = web.get("/api/backups").json()
    assert len(shown["backups"]) == autobackup.KEEP and (where / "holiday photos.zip").exists() and not list(where.glob("*.part"))
    with zipfile.ZipFile(where / shown["backups"][0]["name"]) as z:
        assert {"documind.db", "files.key", "jwt.key"} <= set(z.namelist()) and z.testzip() is None


def test_finding_documents(web):
    a = add("invoice", "Laptop service\nPay 100% now", "Pioneer, P-1", vendor="Pioneer Infotech", invoice_no="P-1", invoice_date=date(2026, 10, 14))
    b = add("contract", "The laptop stays with the client.\nLaptop service is included.", "Hosting")
    find = lambda **q: [d["id"] for d in web.get("/api/library", params=q).json()["documents"]]
    assert find(q="LAPTOP") == [b, a] and find(q="laptop pioneer") == [a] and find(q="laptop tractor") == []
    assert find(q="100%") == [a] and find(q="_") == []                           # % and _ are ordinary characters
    assert find(kind="contract") == [b] and find(vendor="pioneer") == [a] and find(start="2026-10-01", end="2026-10-31") == [a]
    assert web.get("/api/library", params={"q": "laptop service"}).json()["documents"][0]["found"][0] == {"page": 1, "text": "Laptop service is included."}
    first = web.get("/api/library", params={"size": 1}).json()
    assert (first["total"], [d["id"] for d in first["documents"]]) == (2, [b]) and find(size=1, page=2) == [a]

    assert web.put(f"/api/documents/{a}/tags", json={"tags": [" Urgent ", "urgent", "IT  team", ""]}).json() == ["it team", "urgent"]
    assert find(tag="Urgent") == [a] and web.get("/api/tags").json() == [{"name": "it team", "documents": 1}, {"name": "urgent", "documents": 1}]
    assert web.put(f"/api/documents/{a}/tags", json={"tags": []}).json() == [] and find(tag="urgent") == []


def test_original_file(web):
    i = add("policy", "x")
    assert web.get(f"/api/documents/{i}/original").status_code == web.get("/api/documents/99999/original").status_code == 404
    storage.save(f"{i}_original", b"<script>")
    r = web.get(f"/api/documents/{i}/original")
    assert r.content == b"<script>" and r.headers["content-disposition"].startswith("attachment") and r.headers["content-type"] == "application/octet-stream"


def test_error_log(web):
    before = logging.getLogger().handlers[:]
    errorlog.start(), errorlog.start()
    try:
        assert len(logging.getLogger().handlers) == len(before) + 1              # added once
        logging.getLogger("documind").info("nothing to see")
        try:
            1 / 0
        except ZeroDivisionError:
            logging.getLogger("documind").exception("Document 7 failed")
        top = web.get("/api/errors").json()["problems"][0]
        assert (top["level"], top["text"]) == ("error", "Document 7 failed") and "ZeroDivisionError" in top["details"]
        assert "nothing to see" not in errorlog.FILE.read_text(encoding="utf-8")
    finally:
        for h in [h for h in logging.getLogger().handlers if h not in before]:
            logging.getLogger().removeHandler(h)
            logging.getLogger("uvicorn.error").removeHandler(h)
            h.close()
