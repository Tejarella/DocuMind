"""The web API. Each function below answers one address. Try them all at http://127.0.0.1:8000/docs

The page itself is not served here: it runs on port 4173 (see manage.py) and passes /api on to this server.
Asking and chats are in chats.py, downloads in exports.py.
"""
import hashlib
import json
import logging
import threading
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta
from typing import Literal

from fastapi import Depends, FastAPI, HTTPException, Response, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select, update
from sqlalchemy.orm import selectinload

from . import (autobackup, autostart, chatfiles, chats, deadlines, errorlog, exports, extraction, history, library, llm, mailbox, phone, pipeline, recycle, reports,
               search, spending, storage, upkeep)
from .auth import COOKIE, change_password, current_user, db, ensure_account, login, token_for
from .config import BACKEND, DEFAULT_REVIEW_THRESHOLD, INBOX, LLM_MODEL, MAX_UPLOAD_MB, TOKEN_HOURS
from .db import Audit, Clause, Document, Feedback, Flag, Notice, Page, Setting, TraceRow, User, audit, get_setting, init_db
from .reading import BadFile
from .wording import plural


@asynccontextmanager
async def lifespan(_):
    logging.basicConfig(level=logging.INFO)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    errorlog.start()
    init_db()
    ensure_account()
    history.catch_up()
    pipeline.start()
    for part in (deadlines, recycle, autobackup, mailbox):           # reminders, emptying the bin, daily backups, email
        part.start()
    threading.Thread(target=search.warm_up, daemon=True).start()     # load search models in the background
    yield
    phone.close()
    search.close()


class SafeHeaders:
    """Tells browsers never to guess what a reply is. A picture stays a picture, even if it contains a script."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        async def send_safely(message):
            if message["type"] == "http.response.start":
                message["headers"] = [*message["headers"], (b"x-content-type-options", b"nosniff")]
            await send(message)
        await self.app(scope, receive, send_safely if scope["type"] == "http" else send)


app = FastAPI(title="DocuMind", lifespan=lifespan)
app.add_middleware(SafeHeaders)
app.include_router(chats.router)
app.include_router(exports.router)
for extra in (autobackup, autostart, chatfiles, deadlines, errorlog, library, mailbox, phone, recycle, reports, upkeep):
    app.include_router(extra.router)


@app.exception_handler(llm.LLMUnavailable)
def _llm_down(_, e):
    return JSONResponse({"detail": str(e)}, 503)


@app.get("/", include_in_schema=False)
def nothing_here():
    return {"this is": "the DocuMind backend", "the page": "http://127.0.0.1:4173", "try the API": "/docs"}


@app.get("/api/health")
def health():
    return {"ok": True, "model": LLM_MODEL, "model_ready": llm.is_up(), "waiting": pipeline.jobs.qsize()}


# ---------- sign-in ----------
class LoginIn(BaseModel):
    username: str = Field(max_length=100)
    password: str = Field(max_length=200)


def user_out(u: User):
    return {"id": u.id, "name": u.name, "username": u.username}


def remember(response: Response, user: User):
    # httponly: page scripts can't read it. samesite=strict: other websites can't use it.
    response.set_cookie(COOKIE, token_for(user), max_age=TOKEN_HOURS * 3600, httponly=True, samesite="strict")


@app.post("/api/login")
def do_login(body: LoginIn, response: Response, s=Depends(db)):
    user = login(s, body.username, body.password)
    remember(response, user)
    audit(s, user.username, "login")
    s.commit()
    return user_out(user)


@app.post("/api/logout")
def do_logout(response: Response):
    response.delete_cookie(COOKIE)
    return {"ok": True}


@app.get("/api/me")
def me(user: User = Depends(current_user)):
    return user_out(user)


class PasswordIn(BaseModel):
    current: str = Field(max_length=200)
    new: str = Field(max_length=200)


@app.post("/api/password")
def set_password(body: PasswordIn, response: Response, user: User = Depends(current_user), s=Depends(db)):
    change_password(s, user, body.current, body.new)
    remember(response, user)                         # other browsers are signed out, this one stays
    return {"ok": True}


# ---------- documents ----------
def get_doc(s, doc_id) -> Document:
    doc = s.get(Document, doc_id)
    if not doc:
        raise HTTPException(404, "Document not found.")
    return doc


def all_docs(s) -> list[Document]:
    # Everything is fetched in a few questions to the database, not a few for each document. Long texts are left out.
    parts = [selectinload(Document.pages).load_only(Page.number), selectinload(Document.clauses).load_only(Clause.risk), selectinload(Document.flags), selectinload(Document.invoice)]
    return s.scalars(select(Document).order_by(Document.id.desc()).options(*parts)).all()


def doc_out(d: Document):
    i = d.invoice
    return {"id": d.id, "name": d.name, "filename": d.filename, "kind": d.kind, "status": d.status, "error": d.error,
            "superseded": d.superseded, "steps": d.steps, "created_at": d.created_at, "pages": len(d.pages),
            "flags": [f.kind for f in d.flags if f.status == "open"], "on_hold": any(f.status == "held" for f in d.flags),
            "risks": {level: sum(c.risk == level for c in d.clauses) for level in ("high", "med", "low")},
            "vendor": i and i.vendor, "invoice_no": i and i.invoice_no, "invoice_date": i and i.invoice_date, "total": i and i.total}


def invoice_out(i):
    return {k: getattr(i, k) for k in ("vendor", "gstin", "invoice_no", "invoice_date", "subtotal", "tax", "total",
                                       "items", "confidence", "boxes", "checks", "account_last4")}


@app.post("/api/documents", status_code=201)
def upload(file: UploadFile, user: User = Depends(current_user), s=Depends(db)):
    data = file.file.read(MAX_UPLOAD_MB * 1024 * 1024 + 1)
    fingerprint = hashlib.sha256(data).hexdigest()
    if old := s.scalar(select(Document).where(Document.sha256 == fingerprint, Document.status != "failed")):
        return {**doc_out(old), "seen_before": True}
    try:
        doc = pipeline.accept(s, file.filename or "document", data, user.id)
    except BadFile as e:
        raise HTTPException(422, str(e))
    audit(s, user.username, "upload", doc.filename)
    s.commit()
    return {**doc_out(doc), "seen_before": False}


@app.get("/api/documents")
def list_documents(user: User = Depends(current_user), s=Depends(db)):
    return [doc_out(d) for d in all_docs(s)]


@app.get("/api/documents/{doc_id}")
def one_document(doc_id: int, user: User = Depends(current_user), s=Depends(db)):
    d = get_doc(s, doc_id)
    return {**doc_out(d), "text": [{"number": p.number, "text": p.text} for p in d.pages],
            "invoice": invoice_out(d.invoice) if d.invoice else None,
            "clauses": [{k: getattr(c, k) for k in ("id", "number", "page", "text", "risk", "title", "why", "fix")} for c in d.clauses]}


@app.get("/api/documents/{doc_id}/pages/{n}")
def page_image(doc_id: int, n: int, user: User = Depends(current_user), s=Depends(db)):
    """The real page, with nothing masked."""
    get_doc(s, doc_id)
    try:
        return Response(storage.load(f"{doc_id}_page{n}"), media_type="image/jpeg", headers={"Cache-Control": "no-store"})
    except FileNotFoundError:
        raise HTTPException(404, "No picture of this page.")


@app.post("/api/documents/{doc_id}/retry")
def retry(doc_id: int, user: User = Depends(current_user), s=Depends(db)):
    d = get_doc(s, doc_id)
    if d.status != "failed":
        raise HTTPException(409, "Only failed documents can be retried.")
    d.status, d.steps, d.error = "queued", [], ""
    s.commit()
    pipeline.jobs.put(d.id)
    return doc_out(d)


class SupersededIn(BaseModel):
    superseded: bool


@app.post("/api/documents/{doc_id}/superseded")
def set_superseded(doc_id: int, body: SupersededIn, user: User = Depends(current_user), s=Depends(db)):
    d = get_doc(s, doc_id)
    d.superseded = body.superseded
    audit(s, user.username, "superseded" if body.superseded else "current", d.name)
    s.commit()
    history.save_document(d.id)
    return doc_out(d)


@app.delete("/api/documents/{doc_id}")
def delete_document(doc_id: int, user: User = Depends(current_user), s=Depends(db)):
    d = get_doc(s, doc_id)
    if d.status in ("queued", "processing"):
        raise HTTPException(409, "Wait until processing has finished.")
    audit(s, user.username, "delete", d.name)
    return {"ok": True, "bin_id": recycle.put(s, d)}


# ---------- checking invoices ----------
class ItemIn(BaseModel):
    description: str = Field(min_length=1, max_length=300)
    qty: float | None = Field(None, ge=0, lt=1e9)
    rate: float | None = Field(None, ge=0, lt=1e12)           # left out when it changed: it follows from the other two
    amount: float = Field(gt=-1e12, lt=1e12)


class ReviewIn(BaseModel):
    vendor: str = Field(min_length=1, max_length=200)
    gstin: str = Field("", max_length=20)
    invoice_no: str = Field(min_length=1, max_length=60)
    invoice_date: str = Field(max_length=30)
    total: str = Field(max_length=30)
    subtotal: float | None = Field(None, ge=0, lt=1e12)
    tax: float | None = Field(None, ge=0, lt=1e12)
    items: list[ItemIn] | None = Field(None, max_length=200)     # left out when nobody looked at them: they stay as they were


def as_text(value) -> str:
    return "; ".join(f"{i['description']}: {i['qty']} x {i['rate']} = {i['amount']}" for i in value) if isinstance(value, list) else str(value or "")


@app.post("/api/documents/{doc_id}/approve")
def approve(doc_id: int, body: ReviewIn, user: User = Depends(current_user), s=Depends(db)):
    d = get_doc(s, doc_id)
    if d.status != "in_review":
        raise HTTPException(409, "This invoice isn't waiting for review.")
    when = extraction.parse_date(body.invoice_date)
    if not when:
        raise HTTPException(422, "Write the date like 04-12-2026.")
    try:
        total = float(body.total.replace(",", "").replace("₹", "").strip())
        if not 0 <= total < 1e12:
            raise ValueError
    except ValueError:
        raise HTTPException(422, "The total must be a number.")
    new = {"vendor": body.vendor.strip(), "gstin": body.gstin.strip().upper() or None,
           "invoice_no": body.invoice_no.strip(), "invoice_date": when, "total": total}
    if body.items is not None:
        rows = [i.model_dump() for i in body.items]
        for i in rows:
            if i["rate"] is None and i["qty"]:
                i["rate"] = round(i["amount"] / i["qty"], 2)
        new |= {"items": rows, "subtotal": body.subtotal, "tax": body.tax}
    inv, fixed = d.invoice, 0
    for field, value in new.items():
        before = getattr(inv, field)
        if before != value:
            fixed += 1
            s.add(Feedback(kind="field", document_id=d.id, field=field, predicted=as_text(before), corrected=as_text(value), user_id=user.id))
            setattr(inv, field, value)
    inv.confidence = {f: 1.0 for f in extraction.FIELDS}
    inv.checks = extraction.run_checks({k: getattr(inv, k) for k in (*extraction.FIELDS, "items", "subtotal", "tax")})
    d.status = "ready"
    pipeline.name_invoice(d)
    pipeline.check_anomalies(s, d)
    pipeline.index_document(s, d)
    audit(s, user.username, "approve", d.name + (f", {plural(fixed, 'correction')}" if fixed else ""))
    s.commit()
    history.save_document(d.id)
    return {"fixed": fixed}


@app.get("/api/flags")
def flags(user: User = Depends(current_user), s=Depends(db)):
    """Unusual things about invoices that nobody has marked as fine."""
    return [{"id": f.id, "doc_id": d.id, "vendor": d.invoice.vendor if d.invoice else d.name, "kind": f.kind,
             "severity": f.severity, "detail": f.detail, "status": f.status}
            for d in all_docs(s) for f in d.flags if f.status != "fine"]


class FlagIn(BaseModel):
    status: Literal["fine", "held"]


@app.post("/api/flags/{flag_id}")
def resolve_flag(flag_id: int, body: FlagIn, user: User = Depends(current_user), s=Depends(db)):
    f = s.get(Flag, flag_id)
    if not f:
        raise HTTPException(404, "Not found.")
    f.status = body.status
    audit(s, user.username, f"flag {body.status}", f"{f.kind}: {f.document.name}")
    s.commit()
    history.save_document(f.document_id)
    return {"ok": True}


# ---------- the bell ----------
@app.get("/api/notices")
def notices(user: User = Depends(current_user), s=Depends(db)):
    rows = s.scalars(select(Notice).order_by(Notice.id.desc()).limit(30))
    return [{"id": n.id, "kind": n.kind, "doc_id": n.document_id, "title": n.title, "text": n.text, "tone": n.tone, "read": n.read, "at": n.created_at} for n in rows]


@app.post("/api/notices/read")
def read_notices(user: User = Depends(current_user), s=Depends(db)):
    s.execute(update(Notice).values(read=True))
    s.commit()
    return {"ok": True}


# ---------- numbers and history ----------
@app.get("/api/spend")
def spend(by: Literal["vendor", "month", "product"], measure: Literal["amount", "tax", "invoices", "average", "quantity"] = "amount",
          vendor: str | None = None, product: str = "", start: date | None = None, end: date | None = None,
          user: User = Depends(current_user), s=Depends(db)):
    """The numbers behind a chart. The page uses this when someone changes a chart's settings."""
    return spending.spend(all_docs(s), by, measure, vendor, start, end, product)


@app.get("/api/overview")
def overview(user: User = Depends(current_user), s=Depends(db)):
    docs, now = all_docs(s), datetime.now()
    month = now.date().replace(day=1)
    before = (month - timedelta(days=1)).replace(day=1)
    counted = [d.invoice for d in docs if d.invoice and d.status == "ready" and d.invoice.invoice_date and d.invoice.total]
    asked = s.execute(select(TraceRow.outcome, TraceRow.total_ms).where(TraceRow.kind == "question", TraceRow.created_at > now - timedelta(days=7))).all()
    times = [ms for outcome, ms in asked if outcome == "ok"]
    return {"documents": len(docs), "this_week": sum(d.created_at > now - timedelta(days=7) for d in docs),
            "kinds": {k: sum(d.kind == k for d in docs) for k in ("invoice", "contract", "policy", "other")},
            "spent_this_month": sum(i.total for i in counted if i.invoice_date >= month),
            "spent_last_month": sum(i.total for i in counted if before <= i.invoice_date < month),
            "questions": len(asked), "answer_seconds": round(sum(times) / len(times) / 1000, 1) if times else None}


@app.get("/api/traces")
def traces(user: User = Depends(current_user), s=Depends(db)):
    return [{k: getattr(t, k) for k in ("id", "kind", "title", "outcome", "total_ms", "spans", "created_at")}
            for t in s.scalars(select(TraceRow).order_by(TraceRow.id.desc()).limit(100))]


@app.get("/api/evaluation")
def evaluation(user: User = Depends(current_user)):
    path = BACKEND / "eval" / "results.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


# ---------- settings ----------
@app.get("/api/settings")
def settings(user: User = Depends(current_user), s=Depends(db)):
    return {"threshold": float(get_setting(s, "review_threshold", DEFAULT_REVIEW_THRESHOLD)), "model": LLM_MODEL, "inbox": str(INBOX),
            "corrections": s.scalar(select(func.count()).select_from(Feedback).where(Feedback.kind == "field")),
            "log": [{"at": a.created_at, "who": a.username, "action": a.action, "detail": a.detail}
                    for a in s.scalars(select(Audit).where(Audit.action != "view").order_by(Audit.id.desc()).limit(60))]}


class ThresholdIn(BaseModel):
    value: float = Field(ge=0.5, le=0.99)


@app.put("/api/settings/threshold")
def set_threshold(body: ThresholdIn, user: User = Depends(current_user), s=Depends(db)):
    s.merge(Setting(key="review_threshold", value=str(body.value)))
    audit(s, user.username, "review threshold", str(body.value))
    s.commit()
    return {"ok": True}
