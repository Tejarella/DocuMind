"""Run history: a readable JSON file for every processed document and every question session.

    run history/documents/12_sharma_july.pdf.json
    run history/rag sessions/3f2b8c1e-....json          (the session's UUID)

The database is the original. These files are copies written from it, so personal data is already masked in them.
"""
import json
import logging
import re
import threading
import uuid
from datetime import datetime, timedelta
from pathlib import Path

from fastapi.encoders import jsonable_encoder
from sqlalchemy import select

from . import pii
from .config import HISTORY, SESSION_BREAK_MINUTES
from .db import Document, RagSession, RagTurn, Session, User

log = logging.getLogger("documind")
DOCUMENTS = HISTORY / "documents"
SESSIONS = HISTORY / "rag sessions"
_lock = threading.Lock()                # one writer at a time


def _write(path: Path, data: dict):
    """A copy that can't be written (disk full, file open elsewhere) must never break an upload or an answer."""
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        unfinished = path.with_suffix(".tmp")
        unfinished.write_text(json.dumps(jsonable_encoder(data), indent=2, ensure_ascii=False), encoding="utf-8")
        unfinished.replace(path)        # swapped in whole, so nobody reads half a file
    except OSError:
        log.exception("Could not write %s", path)


# ---------- documents ----------
def _document_path(doc: Document) -> Path:
    return DOCUMENTS / f"{doc.id}_{re.sub(r'[^\w.-]+', '_', doc.filename)[:100]}.json"


def save_document(doc_id: int):
    """Write (or rewrite) the file for one document."""
    with _lock, Session() as s:
        d = s.get(Document, doc_id)
        if not d:
            return
        uploader = s.get(User, d.uploaded_by) if d.uploaded_by else None
        inv = d.invoice
        _write(_document_path(d), {
            "document_id": d.id, "filename": d.filename, "name": d.name, "kind": d.kind, "status": d.status, "error": d.error,
            "uploaded_by": uploader.username if uploader else None, "uploaded_at": d.created_at, "saved_at": datetime.now(),
            "departments": d.departments, "restricted": d.restricted, "superseded": d.superseded, "sha256": d.sha256,
            "invoice": {k: getattr(inv, k) for k in ("vendor", "gstin", "invoice_no", "invoice_date", "subtotal", "tax", "total",
                                                     "items", "confidence", "checks", "account_last4")} if inv else None,
            "clauses": [{k: getattr(c, k) for k in ("number", "page", "text", "risk", "title", "why", "fix")} for c in d.clauses],
            "flags": [{k: getattr(f, k) for k in ("kind", "severity", "detail", "status")} for f in d.flags],
            "steps": d.steps,
            "pages": [{"number": p.number, "text": p.text} for p in d.pages]})


def delete_document(doc_id: int):
    for path in DOCUMENTS.glob(f"{doc_id}_*.json"):
        try:
            path.unlink()
        except OSError:
            log.exception("Could not delete %s", path)


def catch_up():
    """At startup: write the files that are missing, such as documents from before this feature."""
    with Session() as s:
        docs = s.scalars(select(Document).where(Document.status.in_(["in_review", "ready", "failed"]))).all()
        missing = [d.id for d in docs if not _document_path(d).exists()]
    for doc_id in missing:
        save_document(doc_id)


# ---------- question sessions ----------
def record_question(user: User, question: str, result: dict, new_session=False) -> str:
    """Add one question and its result to the person's session. Returns the session's UUID.

    Questions belong together until there is a long enough break, or until new_session asks for a fresh start."""
    now = datetime.now()
    with _lock, Session() as s:
        session = None if new_session else s.scalar(
            select(RagSession).where(RagSession.user_id == user.id, RagSession.username == user.username,
                                     RagSession.last_at > now - timedelta(minutes=SESSION_BREAK_MINUTES))
            .order_by(RagSession.last_at.desc()).limit(1))
        if not session:
            session = RagSession(id=str(uuid.uuid4()), user_id=user.id, username=user.username, started_at=now)
            s.add(session)
        session.last_at = now
        session.turns.append(RagTurn(question=pii.mask(question)[0], result=jsonable_encoder(result), created_at=now))
        s.commit()
        _write(SESSIONS / f"{session.id}.json", {
            "session_id": session.id, "user": session.username, "started_at": session.started_at, "last_question_at": session.last_at,
            "questions": [{"number": n, "asked_at": t.created_at, "question": t.question, "result": t.result}
                          for n, t in enumerate(session.turns, 1)]})
        return session.id
