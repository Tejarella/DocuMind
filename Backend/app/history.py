"""Chats, and "run history": a readable JSON file for every processed document and every chat.

    run history/documents/12_sharma_july.pdf.json
    run history/rag sessions/3f2b8c1e-....json          (the chat's UUID)

The database is the original. These files are copies written from it, so personal data is already masked in them.
"""
import json
import logging
import re
import threading
import uuid
from datetime import datetime
from pathlib import Path

from fastapi.encoders import jsonable_encoder
from sqlalchemy import select

from . import pii
from .config import HISTORY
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


def _delete(paths):
    for path in paths:
        try:
            path.unlink()
        except OSError:
            log.exception("Could not delete %s", path)


# ---------- documents ----------
def _document_path(doc: Document) -> Path:
    safe = re.sub(r"[^\w.-]+", "_", doc.filename)[:100]
    return DOCUMENTS / f"{doc.id}_{safe}.json"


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
            "superseded": d.superseded, "sha256": d.sha256,
            "invoice": {k: getattr(inv, k) for k in ("vendor", "gstin", "invoice_no", "invoice_date", "subtotal", "tax", "total",
                                                     "items", "confidence", "checks", "account_last4")} if inv else None,
            "clauses": [{k: getattr(c, k) for k in ("number", "page", "text", "risk", "title", "why", "fix")} for c in d.clauses],
            "flags": [{k: getattr(f, k) for k in ("kind", "severity", "detail", "status")} for f in d.flags],
            "steps": d.steps,
            "pages": [{"number": p.number, "text": p.text} for p in d.pages]})


def delete_document(doc_id: int):
    _delete(DOCUMENTS.glob(f"{doc_id}_*.json"))


def catch_up():
    """At startup: write the files that are missing, such as documents from before this feature."""
    with Session() as s:
        docs = s.scalars(select(Document).where(Document.status.in_(["in_review", "ready", "failed"]))).all()
        missing = [d.id for d in docs if not _document_path(d).exists()]
    for doc_id in missing:
        save_document(doc_id)


# ---------- chats ----------
def title_of(chat: RagSession) -> str:
    return chat.title or (chat.turns[0].question if chat.turns else "New chat")


def open_chat(user: User, chat_id: str | None, question: str) -> tuple[str, str, dict | None]:
    """The chat to add to, a new one if none is given. Returns its id, its title and the last answered question."""
    now = datetime.now()
    with _lock, Session() as s:
        chat = s.get(RagSession, chat_id) if chat_id else None
        if not chat:
            chat = RagSession(id=str(uuid.uuid4()), user_id=user.id, username=user.username, started_at=now, title=pii.mask(" ".join(question.split()))[0][:80])
            s.add(chat)
        chat.last_at = now
        answered = next((t for t in reversed(chat.turns) if t.result.get("kind") == "answer"), None)
        s.commit()
        return chat.id, title_of(chat), answered and {"question": answered.question, **answered.result}


def add_turn(chat_id: str, question: str, result: dict) -> dict | None:
    """Saves one question with its answer. Returns it as the page shows it; None if the chat was deleted meanwhile."""
    with _lock, Session() as s:
        chat = s.get(RagSession, chat_id)
        if not chat:
            return None
        chat.last_at = datetime.now()
        turn = RagTurn(question=pii.mask(question)[0], result=jsonable_encoder(result), created_at=chat.last_at)
        chat.turns.append(turn)
        s.commit()
        _save_chat(chat)
        return turn_out(turn)


def turn_out(t: RagTurn) -> dict:
    return {"id": t.id, "question": t.question, "result": t.result, "at": t.created_at}


def rename_chat(chat_id: str, title: str) -> bool:
    with _lock, Session() as s:
        chat = s.get(RagSession, chat_id)
        if not chat:
            return False
        chat.title = title
        s.commit()
        _save_chat(chat)
        return True


def delete_chat(chat_id: str) -> bool:
    with _lock, Session() as s:
        chat = s.get(RagSession, chat_id)
        if not chat:
            return False
        s.delete(chat)
        s.commit()
        _delete(SESSIONS.glob(f"{chat_id}.json"))
        return True


def _save_chat(chat: RagSession):
    _write(SESSIONS / f"{chat.id}.json", {
        "session_id": chat.id, "title": title_of(chat), "user": chat.username, "started_at": chat.started_at, "last_question_at": chat.last_at,
        "questions": [{"number": n, "asked_at": t.created_at, "question": t.question, "result": t.result} for n, t in enumerate(chat.turns, 1)]})
