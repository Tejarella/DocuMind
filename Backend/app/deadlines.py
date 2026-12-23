"""What has to be paid and which contracts are about to end or renew, with reminders behind the bell.

Dates are worked out from the documents each time (terms.py). Only what a person adds is stored: paid dates and corrections.
"""
import logging
import threading
import time
from datetime import date, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import JSON, Date, ForeignKey, select
from sqlalchemy.orm import Mapped, joinedload, mapped_column, selectinload

from . import terms, wording
from .auth import current_user, db
from .db import Base, Document, Notice, Session, Setting, User, audit, get_setting

log = logging.getLogger("documind")
router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])
USUAL_PAYMENT_DAYS = 30          # used, and shown as a guess, when neither the invoice nor a contract says
OLD_DAYS = 30                    # this late on the day it was added, an invoice was most likely paid long ago: no reminders for it
SOON = {"payment_days": 7, "contract_days": 30}     # this close, something counts as "soon" and gets a reminder. Changed in Settings.


class Payment(Base):
    __tablename__ = "payments"
    document_id: Mapped[int] = mapped_column(ForeignKey("documents.id", ondelete="CASCADE"), primary_key=True)
    paid_on: Mapped[date | None] = mapped_column(Date)
    due_on: Mapped[date | None] = mapped_column(Date)            # only if a person corrected it


class ContractFix(Base):
    __tablename__ = "contract_fixes"
    document_id: Mapped[int] = mapped_column(ForeignKey("documents.id", ondelete="CASCADE"), primary_key=True)
    changes: Mapped[dict] = mapped_column(JSON, default=dict)    # the terms a person corrected


class Reminded(Base):
    """Reminders already given, so each is given once."""
    __tablename__ = "reminded"
    document_id: Mapped[int] = mapped_column(ForeignKey("documents.id", ondelete="CASCADE"), primary_key=True)
    about: Mapped[str] = mapped_column(primary_key=True)


def _text(d: Document) -> str:
    return "\n".join(p.text for p in d.pages)


def soon(s) -> dict[str, int]:
    return {k: int(get_setting(s, f"remind_{k}", str(v))) for k, v in SOON.items()}


# ---------- contracts ----------
DATES = ("start", "end")


def contracts(s, today: date | None = None) -> list[dict]:
    today = today or date.today()
    fixes = {f.document_id: f.changes for f in s.scalars(select(ContractFix))}
    out = []
    for d in s.scalars(select(Document).where(Document.kind == "contract", Document.status == "ready").order_by(Document.id).options(selectinload(Document.pages))):
        fixed = fixes.get(d.id, {})
        t = terms.contract_terms(_text(d)) | {k: date.fromisoformat(v) if k in DATES and v else v for k, v in fixed.items()}
        end = terms.current_end(t["end"], t["renews_months"], today)
        cancel_by = end - timedelta(days=t["notice_days"] or 0) if end and t["renews_months"] else None
        if cancel_by and cancel_by < today:                  # too late for this round: it will renew once more
            state = "renewing"
        elif end and end < today:
            state = "ended"
        else:
            state = "active" if end else "unknown"
        out.append({"doc_id": d.id, "name": d.name, "superseded": d.superseded, **t, "first_end": t["end"], "end": end,
                    "cancel_by": cancel_by, "state": state, "corrected": sorted(fixed)})
    return out


def contract_for(vendor: str | None, on: date | None, known: list[dict]) -> dict | None:
    """The contract with this company that applied on that day; if none did, the latest one that had started."""
    mine = [c for c in known if not c["superseded"] and terms.same_company(c["vendor"], vendor)
            and not (on and c["start"] and c["start"] > on)]
    return max(mine, key=lambda c: (c["start"] or date.min, c["doc_id"]), default=None)


# ---------- payments ----------
def payments(s, today: date | None = None, only: int | None = None) -> list[dict]:
    today = today or date.today()
    known, saved, near = contracts(s, today), {p.document_id: p for p in s.scalars(select(Payment))}, soon(s)["payment_days"]
    out = []
    for d in s.scalars(select(Document).where(Document.kind == "invoice", Document.status == "ready", *([Document.id == only] if only else [])).order_by(Document.id)
                       .options(joinedload(Document.invoice), selectinload(Document.pages), selectinload(Document.flags))):
        i, p = d.invoice, saved.get(d.id)
        if not i or not i.total:
            continue
        contract = contract_for(i.vendor, i.invoice_date, known)
        due, source = terms.printed_due(_text(d), i.invoice_date), "invoice"
        if p and p.due_on:
            due, source = p.due_on, "you"
        elif not due and i.invoice_date:
            days = contract and contract["payment_days"]
            due, source = i.invoice_date + timedelta(days=days or USUAL_PAYMENT_DAYS), "contract" if days else "guess"
        held = any(f.status == "held" for f in d.flags)
        left = (due - today).days if due else None
        state = ("paid" if p and p.paid_on else "on_hold" if held else "unknown" if left is None else "overdue" if left < 0
                 else "due_soon" if left <= near else "later")
        old = state == "overdue" and source != "you" and (d.created_at.date() - due).days > OLD_DAYS
        out.append({"doc_id": d.id, "vendor": i.vendor, "invoice_no": i.invoice_no, "invoice_date": i.invoice_date, "total": i.total,
                    "due_on": due, "due_from": source if due else None, "days_left": left, "paid_on": p.paid_on if p else None, "state": state, "old": old,
                    "alerts": [f.kind for f in d.flags if f.status == "open"]})
    return sorted(out, key=lambda x: (x["state"] == "paid", x["old"], x["due_on"] or date.max, x["doc_id"]))


# ---------- reminders ----------
MANY = 5


def coming_up(s, today: date | None = None, later=False) -> list[dict]:
    """Payments and contract dates that are close or have passed, the most urgent first. `about` names the event, so it is told once.
    `later` also gives what comes after that, with a plain tone."""
    today = today or date.today()
    near, out = soon(s)["contract_days"], []

    def add(doc_id, name, about, on, text, tone):
        if later or tone != "plain":
            out.append({"doc_id": doc_id, "title": name, "about": about, "on": on, "text": text, "tone": tone})
    for p in payments(s, today):
        if p["state"] in ("overdue", "due_soon", "later") and not p["old"]:
            late = p["state"] == "overdue"
            add(p["doc_id"], ", ".join(filter(None, [p["vendor"], p["invoice_no"]])), f"payment {p['state']} {p['due_on']}", p["due_on"],
                f"{wording.rupees(p['total'])} {'was' if late else 'is'} due on {wording.day(p['due_on'])}{' (estimated date)' if p['due_from'] == 'guess' else ''}", {"overdue": "bad", "due_soon": "warn", "later": "plain"}[p["state"]])
    for c in contracts(s, today):
        on = c["cancel_by"] or c["end"]
        if c["superseded"] or not on or on < today:
            continue
        tone = "warn" if (on - today).days <= near else "plain"
        if c["cancel_by"]:
            add(c["doc_id"], c["name"], f"cancel by {on}", on, f"Renews by itself. To stop it, give notice by {wording.day(on)}", tone)
        else:
            add(c["doc_id"], c["name"], f"ends {on}", on, f"Ends on {wording.day(on)}", tone)
    return sorted(out, key=lambda x: (("bad", "warn", "plain").index(x["tone"]), x["on"]))


def remind(s, today: date | None = None) -> int:
    """Adds a line behind the bell for everything that has come close. Many at once become one line. Returns how many things were new."""
    new = [x for x in coming_up(s, today) if not s.get(Reminded, (x["doc_id"], x["about"]))]
    s.add_all(Reminded(document_id=x["doc_id"], about=x["about"]) for x in new)
    if len(new) > MANY:
        s.add(Notice(kind="reminder", title=f"{len(new)} payments and contract dates need you", text=f"The first: {new[0]['title']}. {new[0]['text']}", tone=new[0]["tone"]))
    else:
        s.add_all(Notice(kind="reminder", document_id=x["doc_id"], title=x["title"], text=x["text"], tone=x["tone"]) for x in new)
    s.commit()
    return len(new)


def _keep_reminding():
    while True:
        try:
            with Session() as s:
                remind(s)
        except Exception:
            log.exception("Reminder error")
        time.sleep(3600)


def start():
    threading.Thread(target=_keep_reminding, daemon=True).start()


# ---------- web addresses ----------
def _doc(s, doc_id: int, kind: str) -> Document:
    d = s.get(Document, doc_id)
    if not d or d.kind != kind:
        raise HTTPException(404, "Document not found.")
    return d


STATES = ("overdue", "due_soon", "later", "on_hold", "unknown", "paid")


@router.get("/payments")
def get_payments(state: Literal["", "open", "overdue", "due_soon", "later", "on_hold", "unknown", "paid"] = "", vendor: str = Query("", max_length=200),
                 page: int = Query(1, ge=1), size: int = Query(50, ge=1, le=200), s=Depends(db)):
    """One screenful, the most urgent first. `totals` covers all of them. "open" is everything that isn't paid."""
    everything = [p for p in payments(s) if vendor.lower() in (p["vendor"] or "").lower()]
    rows = [p for p in everything if state in ("", p["state"]) or (state == "open" and p["state"] != "paid")]
    if state == "paid":
        rows.sort(key=lambda p: (p["paid_on"], p["doc_id"]), reverse=True)
    def add_up(some):
        return {"count": len(some), "total": round(sum(p["total"] for p in some), 2)}
    return {"payments": rows[(page - 1) * size:page * size], "total": len(rows), "page": page, "size": size,
            "totals": {k: add_up([p for p in everything if p["state"] == k]) for k in STATES}, "old": add_up([p for p in everything if p["old"]])}


@router.post("/payments/old-ones-paid")
def old_ones_paid(user: User = Depends(current_user), s=Depends(db)):
    """Marks what was long overdue on the day it was added as paid, on its due date. Returns which ones, so it can be undone."""
    old = [p for p in payments(s) if p["old"]]
    for p in old:
        s.merge(Payment(document_id=p["doc_id"], paid_on=p["due_on"], due_on=None))
    audit(s, user.username, "paid", f"{len(old)} old invoices, on their due dates")
    s.commit()
    return {"doc_ids": [p["doc_id"] for p in old]}


class NotPaidIn(BaseModel):
    doc_ids: list[int] = Field(max_length=100_000)


@router.post("/payments/not-paid")
def not_paid(body: NotPaidIn, user: User = Depends(current_user), s=Depends(db)):
    """The way back from the one above."""
    ids = set(body.doc_ids)
    changed = [p for p in s.scalars(select(Payment)) if p.document_id in ids and p.paid_on]
    for p in changed:
        p.paid_on = None
    audit(s, user.username, "payment changed", f"{len(changed)} invoices are not paid after all")
    s.commit()
    return {"changed": len(changed)}


@router.get("/payments/{doc_id}")
def one_payment(doc_id: int, s=Depends(db)):
    """None for an invoice that still has to be checked, or has no total."""
    _doc(s, doc_id, "invoice")
    return next(iter(payments(s, only=doc_id)), None)


class PaymentIn(BaseModel):
    paid_on: date | None = None
    due_on: date | None = None           # none: go back to the date worked out from the documents


@router.put("/payments/{doc_id}")
def set_payment(doc_id: int, body: PaymentIn, user: User = Depends(current_user), s=Depends(db)):
    d = _doc(s, doc_id, "invoice")
    if body.paid_on and body.paid_on > date.today():
        raise HTTPException(422, "The payment date can't be in the future.")
    if body.paid_on and any(f.status == "held" for f in d.flags):
        raise HTTPException(409, "This payment is on hold. Mark its alert as fine first.")
    s.merge(Payment(document_id=doc_id, paid_on=body.paid_on, due_on=body.due_on))
    audit(s, user.username, "paid" if body.paid_on else "payment changed", d.name)
    s.commit()
    return one_payment(doc_id, s)


@router.get("/contracts")
def get_contracts(s=Depends(db)):
    return sorted(contracts(s), key=lambda c: (c["state"] == "ended", c["cancel_by"] or c["end"] or date.max))


@router.get("/contracts/{doc_id}")
def one_contract(doc_id: int, s=Depends(db)):
    """Also with the agreed prices that invoices are checked against. None while the contract is still being read."""
    d = _doc(s, doc_id, "contract")
    c = next((c for c in contracts(s) if c["doc_id"] == doc_id), None)
    return c and {**c, "prices": [{"what": what, "price": price} for what, price in terms.price_list(_text(d))]}


class ContractIn(BaseModel):
    vendor: str | None = Field(None, max_length=200)
    start: date | None = None
    end: date | None = None
    notice_days: int | None = Field(None, ge=0, le=730)
    renews_months: int | None = Field(None, ge=1, le=120)
    payment_days: int | None = Field(None, ge=0, le=365)
    max_increase: float | None = Field(None, ge=0, le=1000)


@router.put("/contracts/{doc_id}")
def fix_contract(doc_id: int, body: ContractIn, user: User = Depends(current_user), s=Depends(db)):
    """Send only what should change. Null means the contract doesn't have it."""
    d = _doc(s, doc_id, "contract")
    if body.start and body.end and body.end < body.start:
        raise HTTPException(422, "The end date is before the start date.")
    row = s.get(ContractFix, doc_id) or ContractFix(document_id=doc_id, changes={})
    row.changes = {**row.changes, **body.model_dump(mode="json", exclude_unset=True)}
    s.add(row)
    audit(s, user.username, "contract terms corrected", d.name)
    s.commit()
    return one_contract(doc_id, s)


@router.get("/today")
def needs_you(s=Depends(db)):
    """For the Home page: what is waiting for someone, the most urgent first. At most six of each kind; `counts` says how many
    there are. A plain tone means it isn't close yet: those only fill the list, and aren't counted."""
    rows = [{"kind": "contract" if x["about"].startswith(("cancel", "ends")) else "payment", **{k: x[k] for k in ("doc_id", "title", "text", "tone", "on")}} for x in coming_up(s, later=True)]
    for d in s.scalars(select(Document).where(Document.status.in_(("failed", "in_review", "ready"))).order_by(Document.id.desc()).options(selectinload(Document.flags))):
        alerts = [f.kind for f in d.flags if f.status == "open"]
        kind, text = ("failed", d.error) if d.status == "failed" else ("review", "Some fields need checking") if d.status == "in_review" else ("alert", ", ".join(alerts))
        if text:
            rows.append({"kind": kind, "doc_id": d.id, "title": d.name, "text": text, "tone": "warn" if kind == "review" else "bad", "on": None})
    by_kind = {k: [r for r in rows if r["kind"] == k] for k in ("payment", "contract", "alert", "failed", "review")}
    return {"items": sorted((r for some in by_kind.values() for r in some[:6]), key=lambda r: ("bad", "warn", "plain").index(r["tone"])),
            "counts": {k: sum(r["tone"] != "plain" for r in some) for k, some in by_kind.items()}}


class SoonIn(BaseModel):
    payment_days: int = Field(ge=1, le=60)
    contract_days: int = Field(ge=1, le=180)


@router.get("/reminders")
def reminder_timing(s=Depends(db)):
    return soon(s)


@router.put("/reminders")
def set_reminder_timing(body: SoonIn, user: User = Depends(current_user), s=Depends(db)):
    for k, v in body.model_dump().items():
        s.merge(Setting(key=f"remind_{k}", value=str(v)))
    audit(s, user.username, "reminder timing", f"payments {body.payment_days} days, contracts {body.contract_days} days before")
    s.commit()
    remind(s)
    return soon(s)
