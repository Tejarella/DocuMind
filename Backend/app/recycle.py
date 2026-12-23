"""The bin: a deleted document waits here for 30 days and can be put back exactly as it was.

Its rows are packed into one encrypted file, and its files are renamed. So nothing else in the app has to know about the bin:
a document in it is really gone from lists, answers and totals.
"""
import json
import logging
import shutil
import threading
import time
from datetime import date, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import Date, DateTime, func, select
from sqlalchemy.orm import Mapped, mapped_column

from . import history, pipeline, search, storage
from .auth import current_user, db
from .config import FILES
from .db import Base, Document, Session, User, audit

log = logging.getLogger("documind")
router = APIRouter(prefix="/api/bin", dependencies=[Depends(current_user)])
KEEP_DAYS = 30


class Binned(Base):
    __tablename__ = "bin"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]
    filename: Mapped[str]
    kind: Mapped[str]
    sha256: Mapped[str]
    deleted_at: Mapped[datetime] = mapped_column(default=datetime.now)


def _belonging():
    """Every table with rows that belong to a document. The search passages are left out: they are made again."""
    for table in Base.metadata.sorted_tables:
        column = next((c for c in table.columns for k in c.foreign_keys if k.column.table.name == "documents"), None)
        if column is not None and table.name != "chunks":
            yield table, column


def _read_back(table, row: dict) -> dict:
    kinds = {Date: date, DateTime: datetime}
    out = {}
    for c in table.columns:
        if c.name in row:
            kind = next((k for t, k in kinds.items() if isinstance(c.type, t)), None)
            out[c.name] = kind.fromisoformat(row[c.name]) if kind and row[c.name] else row[c.name]
    return out


def put(s, d: Document) -> int:
    """Moves a document into the bin."""
    doc_id, documents = d.id, Document.__table__
    rows = {t.name: [dict(r) for r in s.execute(select(t).where(c == doc_id)).mappings()] for t, c in _belonging()}
    packed = {"document": dict(s.execute(select(documents).where(documents.c.id == doc_id)).mappings().one()), "rows": rows}
    b = Binned(name=d.name, filename=d.filename, kind=d.kind, sha256=d.sha256)
    s.add(b)
    s.flush()
    storage.save(f"bin{b.id}_rows", json.dumps(packed, default=lambda v: v.isoformat()).encode())
    for f in FILES.glob(f"{doc_id}_*.enc"):                  # copied first, so stopping halfway never loses a file
        shutil.copyfile(f, FILES / f"bin{b.id}_{f.name.split('_', 1)[1]}")
    search.remove(doc_id)
    s.delete(d)
    s.commit()
    storage.delete_document(doc_id)
    history.delete_document(doc_id)
    return b.id


def restore(s, b: Binned) -> int:
    """Puts a document back, under its old number if that is still free. Returns the number."""
    packed, documents = json.loads(storage.load(f"bin{b.id}_rows")), Document.__table__
    old = packed["document"]["id"]
    doc_id = old if not s.get(Document, old) else s.scalar(select(func.max(Document.id))) + 1
    s.execute(documents.insert().values(**_read_back(documents, packed["document"]) | {"id": doc_id}))
    for table, column in _belonging():
        for row in packed["rows"].get(table.name, []):
            values = _read_back(table, row) | {column.name: doc_id}
            if "id" in table.c:
                values.pop("id", None)                       # numbered again
            s.execute(table.insert().values(**values))
    for f in FILES.glob(f"bin{b.id}_*.enc"):
        if f.name != f"bin{b.id}_rows.enc":
            shutil.copyfile(f, FILES / f"{doc_id}_{f.name.split('_', 1)[1]}")
    pipeline.index_document(s, s.get(Document, doc_id))
    erase(s, b)
    history.save_document(doc_id)
    return doc_id


def erase(s, b: Binned):
    number = b.id
    s.delete(b)
    s.commit()
    for f in FILES.glob(f"bin{number}_*.enc"):
        f.unlink()


def empty_old(s) -> int:
    old = s.scalars(select(Binned).where(Binned.deleted_at < datetime.now() - timedelta(days=KEEP_DAYS))).all()
    for b in old:
        erase(s, b)
    return len(old)


def _keep_emptying():
    while True:
        try:
            with Session() as s:
                empty_old(s)
        except Exception:
            log.exception("Could not empty the bin")
        time.sleep(6 * 3600)


def start():
    threading.Thread(target=_keep_emptying, daemon=True).start()


def _binned(s, number: int) -> Binned:
    b = s.get(Binned, number)
    if not b:
        raise HTTPException(404, "This isn't in the bin.")
    return b


@router.get("")
def contents(s=Depends(db)):
    return [{"id": b.id, "name": b.name, "filename": b.filename, "kind": b.kind, "deleted_at": b.deleted_at,
             "erased_on": (b.deleted_at + timedelta(days=KEEP_DAYS)).date()} for b in s.scalars(select(Binned).order_by(Binned.id.desc()))]


@router.post("/{number}/restore")
def put_back(number: int, user: User = Depends(current_user), s=Depends(db)):
    b = _binned(s, number)
    if s.scalar(select(Document.id).where(Document.sha256 == b.sha256, Document.sha256 != "")):
        raise HTTPException(409, "The same file has been uploaded again since. Delete that one first.")
    audit(s, user.username, "restore", b.name)
    return {"doc_id": restore(s, b)}


@router.delete("/{number}")
def erase_now(number: int, user: User = Depends(current_user), s=Depends(db)):
    b = _binned(s, number)
    audit(s, user.username, "delete for good", b.name)
    erase(s, b)
    return {"ok": True}
