"""Email import against a pretend mail server, reports and the Excel file."""
import imaplib
import io
from datetime import date
from email.message import EmailMessage

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from openpyxl import load_workbook
from sqlalchemy import select
from test_deadlines import add

from app import mailbox, pipeline, reading, recycle, reports
from app.auth import current_user
from app.config import FILES
from app.db import Document, Session, Setting, User, init_db


@pytest.fixture
def web():
    init_db()
    app = FastAPI()
    for part in (mailbox, reports):
        app.include_router(part.router)
    app.dependency_overrides[current_user] = lambda: User(id=1, username="admin", name="Admin")
    yield TestClient(app)
    with Session() as s:
        for d in s.scalars(select(Document).where(Document.filename == "made up")):
            s.delete(d)
        for x in s.scalars(select(Setting).where(Setting.key == "mailbox")):
            s.delete(x)
        s.commit()


class Server:
    """Answers like an IMAP server, and only knows the commands that read."""
    messages, identity = {}, 7

    def __init__(self, *_):
        pass

    def login(self, user, password):
        if password != "app password":
            raise imaplib.IMAP4.error("no")

    def select(self, folder, readonly=False):
        assert readonly
        return ("OK" if folder == '"INBOX"' else "NO"), [b""]

    def response(self, _):
        return "UIDVALIDITY", [str(self.identity).encode()]

    def uid(self, command, *more):
        if command == "SEARCH":
            low = int(more[1].split()[1].split(":")[0]) if more[1] != "ALL" else 0
            ids = [n for n in self.messages if n >= low] or list(self.messages)[-1:]        # real servers always name the last one
            return "OK", [" ".join(map(str, ids)).encode()]
        raw = self.messages[int(more[0])]
        assert "PEEK" in more[1] or "SIZE" in more[1]                                       # anything else would mark it as read
        return "OK", [f"1 (RFC822.SIZE {len(raw)})".encode()] if "SIZE" in more[1] else [(b"1 (BODY[]", raw), b")"]

    def logout(self):
        pass


def message(sender, *files):
    m = EmailMessage()
    m["From"], m["Subject"] = sender, "Invoice"
    m.set_content("See attached.")
    for name, data in files:
        m.add_attachment(data, maintype="application", subtype="octet-stream", filename=name)
    return m.as_bytes()


def test_email_import(web, monkeypatch):
    got = []

    def accept(s, name, data, user_id=None):
        if data == b"broken":
            raise reading.BadFile("This file is damaged.")
        got.append(name)
    monkeypatch.setattr(mailbox, "_connect", Server)
    monkeypatch.setattr(pipeline, "accept", accept)
    Server.messages, Server.identity = {4: message("a@acme.com", ("old.pdf", b"old"))}, 7
    form = {"host": "imap.example.com", "username": "me@example.com", "password": "app password", "only_from": ["acme.com", "Boss@other.com "]}
    assert "app password" in web.put("/api/mailbox", json=form | {"password": "wrong"}).json()["detail"]
    assert web.put("/api/mailbox", json=form | {"folder": "Bills"}).status_code == 422 and not web.get("/api/mailbox").json()["connected"]
    shown = web.put("/api/mailbox", json=form).json()
    assert shown["connected"] and "password" not in shown and b"app password" not in (FILES / "mailbox_password.enc").read_bytes()
    assert web.post("/api/mailbox/check").json() == {"added": 0} and got == []              # mail from before stays out

    with Session() as s:
        s.add(recycle.Binned(name="x", filename="x", kind="other", sha256=__import__("hashlib").sha256(b"binned").hexdigest()))
        s.commit()
    Server.messages |= {5: message("Acme <billing@acme.com>", ("bill.PDF", b"one"), ("bad.pdf", b"broken"), ("logo.png", b"tiny"), ("photo.jpg", b"x" * 70_000), ("run.exe", b"x")),
                        6: message("spam@notacme.com", ("spam.pdf", b"two")), 7: message("boss@other.com", ("../../up.docx", b"three"), ("again.pdf", b"binned"))}
    assert web.post("/api/mailbox/check").json() == {"added": 3} and got == ["bill.PDF", "photo.jpg", "up.docx"]
    assert web.post("/api/mailbox/check").json() == {"added": 0} and web.get("/api/mailbox").json()["imported"] == 3
    Server.identity = 8                                                                     # numbered again: nothing is read twice
    assert web.post("/api/mailbox/check").json() == {"added": 0} and len(got) == 3
    assert web.delete("/api/mailbox").json() == {"connected": False} and not (FILES / "mailbox_password.enc").exists() and mailbox.check() == 0
    with Session() as s:
        for b in s.scalars(select(recycle.Binned)).all():
            recycle.erase(s, b)


def test_reports(web):
    bill = lambda month, total, vendor="Acme", **more: add("invoice", "x", vendor=vendor, invoice_date=date(2026, month, 5), total=total, tax=more.pop("tax", 18.0), **more)
    for month, total in ((1, 100.0), (2, 110.0), (3, 90.0), (4, 300.0)):
        bill(month, total, "Acme" if month % 2 else "ACME Pvt Ltd", gstin="27AABCS1234F1ZR")
    bill(4, 1000.0, "=Other", tax=None, invoice_no="O-9")
    bill(4, 60.0, "Third", flags=["open"], invoice_no="T-1")
    r = web.get("/api/reports").json()
    assert (r["total"], r["invoices"], r["tax"]) == (1660.0, 6, 90.0) and r["possible_duplicates"] == {"invoices": 1, "total": 60.0}
    rise = [{"vendor": "Acme", "month": "2026-04", "total": 300.0, "usual": 100.0, "times": 3.0}]
    assert r["rises"] == rise and r["gst"][0] == {"month": "2026-01", "vendor": "Acme", "gstin": "27AABCS1234F1ZR", "invoices": 1, "before_tax": 82.0, "tax": 18.0, "total": 100.0, "unclear": []}
    april = web.get("/api/reports", params={"start": "2026-04-01", "end": "2026-04-30"}).json()
    assert april["rises"] == rise and [(g["vendor"], g["unclear"]) for g in april["gst"]] == [("=Other", ["O-9"]), ("ACME Pvt Ltd", []), ("Third", ["T-1"])]
    assert web.get("/api/reports", params={"start": "2026-02-01", "end": "2026-02-28"}).json()["rises"] == []


def test_excel_file(web):
    i = add("invoice", "x", vendor="=HYPERLINK(1)", invoice_date=date(2026, 4, 5), total=118.0, tax=18.0, gstin="27AABCS1234F1ZR")
    book = load_workbook(io.BytesIO(web.get("/api/reports/invoices.xlsx").content))
    top, row = (next(r for r in book["Invoices"].iter_rows(min_row=n)) for n in (1, 2))
    found = {t.value: c for t, c in zip(top, row)}
    assert i and found["Vendor"].data_type == "s" and found["Vendor"].value == "=HYPERLINK(1)" and (found["Before tax"].value, found["Total"].value, found["Total"].number_format) == (100, 118, "#,##0.00")
    assert found["Date"].is_date and found["Due"].value.date() == date(2026, 5, 5) and (found["Due date from"].value, found["Status"].value) == ("Estimate", "Overdue") and book["GST by month"]["F2"].value == 18
