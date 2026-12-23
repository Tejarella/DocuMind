"""Finding documents: search inside them, filters, tags and the original file."""
import re
from datetime import date, datetime, time
from typing import Literal
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import ForeignKey, String, func, or_, select
from sqlalchemy.orm import Mapped, mapped_column, selectinload

from . import storage
from .auth import current_user, db
from .db import Base, Clause, Document, Flag, Invoice, Page, User, audit

router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])


class Tag(Base):
    __tablename__ = "tags"
    document_id: Mapped[int] = mapped_column(ForeignKey("documents.id", ondelete="CASCADE"), primary_key=True)
    name: Mapped[str] = mapped_column(String(30), primary_key=True)


def snippets(pages, words: list[str], most=3) -> list[dict]:
    """The lines that contain a searched word, with the page they are on. Lines with more of the words come first."""
    hits = []
    for p in pages:
        for line in p.text.splitlines():
            n = sum(w in line.lower() for w in words)
            if n:
                hits.append((-n, p.number, " ".join(line.split())[:240]))
    return [{"page": page, "text": text} for _, page, text in sorted(hits, key=lambda h: h[:2])[:most]]


ORDERS = {"new": Document.id.desc(), "old": Document.id.asc(), "name": func.lower(Document.name), "total": Invoice.total.desc().nulls_last()}


@router.get("/library")
def library(q: str = Query("", max_length=200), kind: Literal["", "invoice", "contract", "policy", "other"] = "", status: Literal["", "ready", "in_review", "failed", "alert"] = "",
            vendor: str = Query("", max_length=200), tag: str = Query("", max_length=30), start: date | None = None, end: date | None = None,
            sort: Literal["new", "old", "name", "total"] = "new", page: int = Query(1, ge=1), size: int = Query(48, ge=1, le=200), s=Depends(db)):
    """One screenful of documents. Every word has to appear somewhere in the document; dates are the invoice's, or else the upload's."""
    from .main import doc_out                        # here, because main.py loads this file first
    words = [w.lower() for w in re.findall(r"[^\s,;]+", q)]
    has = lambda column, text: column.contains(text, autoescape=True)
    day = func.coalesce(Invoice.invoice_date, func.date(Document.created_at))
    rule = [or_(has(Document.name, w), has(Document.filename, w), has(Invoice.vendor, w), has(Invoice.invoice_no, w), Document.pages.any(has(Page.text, w))) for w in words]
    rule += [Document.flags.any(Flag.status == "open")] if status == "alert" else [Document.status == status] if status else []
    rule += [has(Invoice.vendor, vendor)] if vendor else []
    rule += [Document.id.in_(select(Tag.document_id).where(Tag.name == tag.lower()))] if tag else []
    rule += [day >= start] if start else []
    rule += [day <= end] if end else []
    kinds = {k: n for k, n in s.execute(select(Document.kind, func.count()).outerjoin(Invoice).where(*rule).group_by(Document.kind))}
    rule += [Document.kind == kind] if kind else []
    load = [selectinload(Document.pages), selectinload(Document.clauses).load_only(Clause.risk), selectinload(Document.flags), selectinload(Document.invoice)]
    docs = s.scalars(select(Document).outerjoin(Invoice).where(*rule).order_by(ORDERS[sort], Document.id.desc()).offset((page - 1) * size).limit(size).options(*load)).all()
    tags = {}
    for t in s.scalars(select(Tag).where(Tag.document_id.in_([d.id for d in docs])).order_by(Tag.name)):
        tags.setdefault(t.document_id, []).append(t.name)
    return {"total": kinds.get(kind, 0) if kind else sum(kinds.values()), "page": page, "size": size, "kinds": kinds,
            "documents": [{**doc_out(d), "tags": tags.get(d.id, []), "found": snippets(d.pages, words) if words else []} for d in docs]}


@router.get("/tags")
def all_tags(s=Depends(db)):
    return [{"name": n, "documents": c} for n, c in s.execute(select(Tag.name, func.count()).group_by(Tag.name).order_by(Tag.name))]


class TagsIn(BaseModel):
    tags: list[str] = Field(max_length=20)


@router.get("/documents/{doc_id}/tags")
def tags_of(doc_id: int, s=Depends(db)):
    return s.scalars(select(Tag.name).where(Tag.document_id == doc_id).order_by(Tag.name)).all()


@router.put("/documents/{doc_id}/tags")
def set_tags(doc_id: int, body: TagsIn, user: User = Depends(current_user), s=Depends(db)):
    d = s.get(Document, doc_id)
    if not d:
        raise HTTPException(404, "Document not found.")
    names = sorted({" ".join(t.lower().split()) for t in body.tags} - {""})
    if any(len(n) > 30 for n in names):
        raise HTTPException(422, "A tag can have at most 30 characters.")
    for t in s.scalars(select(Tag).where(Tag.document_id == doc_id)):
        s.delete(t)
    s.flush()
    s.add_all(Tag(document_id=doc_id, name=n) for n in names)
    audit(s, user.username, "tags", f"{d.name}: {', '.join(names) or 'none'}")
    s.commit()
    return names


@router.get("/documents/{doc_id}/original")
def original(doc_id: int, user: User = Depends(current_user), s=Depends(db)):
    """The file as it was uploaded. Always saved, never opened in the page: it comes from outside."""
    d = s.get(Document, doc_id)
    if not d:
        raise HTTPException(404, "Document not found.")
    try:
        data = storage.load(f"{doc_id}_original")
    except FileNotFoundError:
        raise HTTPException(404, "The original file is missing.")
    audit(s, user.username, "download", d.filename)
    s.commit()
    return Response(data, media_type="application/octet-stream",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(d.filename)}", "Cache-Control": "no-store"})
