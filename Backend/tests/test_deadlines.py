"""Due dates, contract dates, reminders, and invoices checked against contracts. No language model and no search needed."""
from datetime import date, datetime, timedelta

import pymupdf
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from app import contract_check, deadlines, terms
from app.auth import current_user
from app.db import Document, Flag, Invoice, Notice, Page, Session, User, init_db
from scripts import make_samples

TODAY = date(2026, 12, 1)


def contract_text(version):
    return "\n".join(p.get_text() for p in pymupdf.open(stream=make_samples.contract(version), filetype="pdf"))


@pytest.fixture
def web():
    init_db()
    app = FastAPI()
    app.include_router(deadlines.router)
    app.dependency_overrides[current_user] = lambda: User(id=1, username="admin", name="Admin")
    yield TestClient(app)
    with Session() as s:                                      # leave nothing behind for the other tests
        for d in s.scalars(select(Document).where(Document.filename == "made up")):
            s.delete(d)
        s.commit()


def add(kind, text, name="A document", flags=(), created=datetime(2026, 11, 25), **invoice):
    with Session() as s:
        d = Document(filename="made up", name=name, sha256="", kind=kind, status="ready", steps=[], created_at=created, pages=[Page(number=1, text=text)],
                     flags=[Flag(kind="Possible duplicate", severity="bad", detail="", status=f) for f in flags])
        if kind == "invoice":
            d.invoice = Invoice(**{"items": [], "confidence": {}, "boxes": {}, "checks": [], "total": 1000.0, "invoice_no": "A-1", **invoice})
        s.add(d)
        s.commit()
        return d.id


def test_terms_of_the_sample_contracts():
    one, two = (terms.contract_terms(contract_text(v)) for v in (1, 2))
    assert one["vendor"] == two["vendor"] == "Nimbus Cloud Services Pvt Ltd"
    assert (one["start"], one["end"], one["renews_months"], one["payment_days"]) == (date(2025, 1, 15), date(2026, 1, 14), None, 30)
    assert (two["start"], two["end"], two["renews_months"], two["notice_days"]) == (date(2026, 10, 1), date(2027, 9, 30), 12, 90)
    assert two["payment_days"] == 45 and two["max_increase"] == 10


@pytest.mark.parametrize("text, expected", [
    ("This lease commences on 01/04/2026 and expires on 31/03/2027.", (date(2026, 4, 1), date(2027, 3, 31))),
    ("Effective from April 1st, 2026, it remains in force for a period of six months.", (date(2026, 4, 1), date(2026, 9, 30))),
    ("The parties may meet on 5 May 2026.", (None, None)),
])
def test_other_ways_to_write_dates(text, expected):
    t = terms.contract_terms(text)
    assert (t["start"], t["end"]) == expected


def test_a_renewing_contract_gets_a_new_end_date():
    end = date(2024, 2, 29)
    assert terms.current_end(end, 12, date(2026, 12, 1)) == date(2027, 2, 28)
    assert terms.current_end(end, None, date(2026, 12, 1)) == end


@pytest.mark.parametrize("text, days", [("Due Date: 16-11-2026", 15), ("Terms: Net 45", 45), ("Payment due within 15 days", 15), ("Payable on receipt", 0),
                                        ("Total 45 days of service", None), ("Date: 01-11-2026", None)])
def test_due_date_printed_on_the_invoice(text, days):
    day = date(2026, 11, 1)
    assert terms.printed_due(text, day) == (None if days is None else day + timedelta(days=days))


def test_company_names():
    assert terms.same_company("Kaveri Logistics", "KAVERI LOGISTICS PVT. LTD.")
    assert not terms.same_company("Kaveri Logistics", "Kaveri Textiles") and not terms.same_company("", None)


def test_where_a_due_date_comes_from(web):
    add("contract", contract_text(2))
    nimbus = add("invoice", "x", vendor="Nimbus Cloud Services", invoice_date=date(2026, 11, 1))
    other = add("invoice", "x", vendor="Somebody Else", invoice_date=date(2026, 11, 1))
    held = add("invoice", "Due date: 02-12-2026", vendor="Somebody Else", invoice_date=date(2026, 11, 1), flags=["held"])
    with Session() as s:
        rows = {p["doc_id"]: p for p in deadlines.payments(s, TODAY)}
    assert (rows[nimbus]["due_on"], rows[nimbus]["due_from"], rows[nimbus]["state"]) == (date(2026, 12, 16), "contract", "later")
    assert (rows[other]["due_on"], rows[other]["due_from"], rows[other]["state"]) == (date(2026, 12, 1), "guess", "due_soon")
    assert (rows[held]["due_from"], rows[held]["state"]) == ("invoice", "on_hold")

    put = lambda i, **body: web.put(f"/api/payments/{i}", json=body)
    assert put(held, paid_on="2026-11-20").status_code == 409                     # a payment on hold can't be marked paid
    assert put(other, paid_on=str(date.today() + timedelta(days=1))).status_code == 422
    assert put(other, paid_on="2026-11-20").json()["state"] == "paid"
    assert put(other, due_on="2026-12-20").json()["due_from"] == "you"            # and no longer paid
    assert put(99999).status_code == 404
    assert {p["doc_id"] for p in web.get("/api/payments").json()["payments"]} == {nimbus, other, held}


def test_reminders_come_once(web):
    contract = add("contract", contract_text(2), "Nimbus v2")
    late = add("invoice", "Due date: 20-11-2026", vendor="Somebody Else", invoice_date=date(2026, 11, 1), total=123456.0)
    with Session() as s:
        assert deadlines.remind(s, TODAY) == 1 and deadlines.remind(s, TODAY) == 0
        assert "₹1,23,456 was due on 20 Nov 2026" in s.scalar(select(Notice.text).where(Notice.document_id == late))
        assert deadlines.remind(s, date(2027, 6, 10)) == 1                         # 90 days before 30 September, minus a month
        assert "give notice by 2 Jul 2027" in s.scalar(select(Notice.text).where(Notice.document_id == contract))


def test_correcting_a_contract(web):
    i = add("contract", "An agreement without any dates.")
    assert web.get("/api/contracts").json()[0]["state"] == "unknown"
    c = web.put(f"/api/contracts/{i}", json={"start": "2026-01-01", "end": "2099-12-31", "vendor": "Acme"}).json()
    assert (c["end"], c["state"], c["corrected"]) == ("2099-12-31", "active", ["end", "start", "vendor"])
    assert web.put(f"/api/contracts/{i}", json={"notice_days": 60}).json()["vendor"] == "Acme"      # the rest is kept
    assert web.put(f"/api/contracts/{i}", json={"start": "2026-01-02", "end": "2026-01-01"}).status_code == 422


def test_invoice_against_contract(web):
    add("contract", 'Agreement between Sharma Office Supplies Pvt Ltd (Vendor) and Asterion (Client). It starts on 1 January 2026 and expires on 30 November 2026.\n'
        "Prices may increase by up to 5% a year.\nA4 paper, box of 5 reams: Rs 285\nStapler - ₹220.00", "Sharma contract")
    item = lambda what, rate, qty=1: {"description": what, "qty": qty, "rate": rate, "amount": rate * qty}
    add("invoice", "x", vendor="Sharma Office Supplies", invoice_date=date(2026, 7, 1), items=[item("Toner cartridge 85A", 3000)])

    def alerts(day, *items):
        i = add("invoice", "x", vendor="Sharma Office Supplies Pvt Ltd", invoice_date=day, items=list(items))
        with Session() as s:
            return {f.kind: f.detail for f in contract_check.find_flags(s, s.get(Document, i).invoice)}

    assert alerts(date(2026, 8, 1), item("A4 paper, box of 5 reams", 285, 30), item("Stapler", 220)) == {}
    over = alerts(date(2026, 8, 2), item("A4 paper, box of 5 reams", 300, 30))
    assert list(over) == ["Above contract price"] and "Total extra before tax: ₹450" in over["Above contract price"]
    rise = alerts(date(2026, 8, 3), item("Toner cartridge 85A", 3450))
    assert list(rise) == ["Price rise above contract limit"] and "up 15%" in rise["Price rise above contract limit"]
    assert "Contract had ended" in alerts(date(2026, 12, 4), item("Stapler", 220))
    assert alerts(date(2025, 12, 1), item("Stapler", 999)) == {}                   # before the contract started


def test_invoices_added_long_after_their_due_date(web):
    """Last year's invoices bring no reminders, and can be marked as paid together."""
    old, late = (add("invoice", "x", created=datetime.now(), invoice_date=date.today() - timedelta(days=n)) for n in (400, 45))
    with Session() as s:
        assert [x["doc_id"] for x in deadlines.coming_up(s) if x["doc_id"] in (old, late)] == [late]
    page = web.get("/api/payments", params={"state": "open"}).json()
    assert page["old"] == {"count": 1, "total": 1000.0} and [p["doc_id"] for p in page["payments"]] == [late, old]
    assert web.post("/api/payments/old-ones-paid").json() == {"doc_ids": [old]}
    p = web.get(f"/api/payments/{old}").json()
    assert (p["state"], p["paid_on"], p["old"]) == ("paid", p["due_on"], False)
    assert web.post("/api/payments/not-paid", json={"doc_ids": [old, late]}).json() == {"changed": 1}
    assert web.get(f"/api/payments/{old}").json()["old"] is True


def test_many_reminders_become_one_line(web):
    ids = [add("invoice", "x", created=datetime.now(), invoice_date=date.today() - timedelta(days=35)) for _ in range(deadlines.MANY + 1)]
    with Session() as s:
        before = {n.id for n in s.scalars(select(Notice))}
        assert deadlines.remind(s) == len(ids) and deadlines.remind(s) == 0
        new = [n for n in s.scalars(select(Notice)) if n.id not in before]
        assert len(new) == 1 and new[0].document_id is None and new[0].title.startswith(f"{len(ids)} payments")
        s.delete(new[0])
        s.commit()
