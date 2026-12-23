"""Finding old chats, and saving answers as a Word file."""
import io
from datetime import datetime
from urllib.parse import quote

import docx
from docx.shared import Pt, RGBColor
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import select

from . import history
from .auth import current_user, db
from .db import Document, RagSession, RagTurn
from .wording import day, plural, rupees

router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])


# ---------- finding ----------
def _said(t: RagTurn) -> str:
    r = t.result
    return " ".join([t.question, r.get("text") or "", *(line["text"] for line in r.get("lines", [])), *(x["doc"] for x in r.get("sources", []))])


def _around(text: str, word: str, width=70) -> str:
    """The part of the text where the word is."""
    at = max(text.lower().find(word), 0)
    start, end = max(0, at - width), at + len(word) + width
    return ("…" if start else "") + " ".join(text[start:end].split()) + ("…" if end < len(text) else "")


@router.get("/chat-search")
def find_chats(q: str = Query(min_length=2, max_length=200), s=Depends(db)):
    """Chats where one question, or its answer, has every word. Newest first."""
    words, found = q.lower().split(), {}
    for t in s.scalars(select(RagTurn).order_by(RagTurn.id.desc()).execution_options(yield_per=200)):
        text = _said(t)
        if all(w in text.lower() for w in words):
            found.setdefault(t.session_id, {"turn_id": t.id, "text": _around(text, words[0]), "matches": 0})["matches"] += 1
    chats = {c.id: c for c in s.scalars(select(RagSession)) if c.id in found or all(w in c.title.lower() for w in words)}
    rows = [{"id": c.id, "title": history.title_of(c), "last_at": c.last_at, **found.get(c.id, {"turn_id": None, "text": "", "matches": 0})} for c in chats.values()]
    return sorted(rows, key=lambda r: r["last_at"], reverse=True)[:50]


# ---------- saving ----------
def _table(d, header: list[str], rows: list[list]):
    t = d.add_table(rows=1, cols=len(header), style="Light Grid Accent 1")
    for cell, text in zip(t.rows[0].cells, header):
        cell.text = text
    for row in rows:
        for cell, value in zip(t.add_row().cells, row):
            cell.text = str(value if value is not None else "")
    d.add_paragraph()


RISK = {"high": "High", "med": "Medium", "low": "Low"}


def _widget(s, d, w: dict):
    """The part of an answer that isn't text, as a table."""
    kind = w["type"]
    if kind == "chart" and w["points"]:
        write = rupees if w["unit"] == "money" else lambda v: f"{v:g}"
        label = {"vendor": "Vendor", "month": "Month", "product": "Product"}.get(w["by"], "")
        named = lambda x: f"{datetime.strptime(x, '%Y-%m'):%B %Y}" if w["by"] == "month" else x
        _table(d, [label, "Amount" if w["unit"] == "money" else w["unit"].capitalize(), "Invoices"], [[named(p["label"]), write(p["value"]), p["invoices"]] for p in w["points"]])
    elif kind in ("invoices", "documents"):
        docs = [x for x in (s.get(Document, i) for i in w["doc_ids"]) if x]
        if kind == "invoices":
            _table(d, ["Vendor", "Invoice no.", "Date", "Total"], [[i.vendor, i.invoice_no, i.invoice_date and day(i.invoice_date), rupees(i.total) if i.total is not None else ""]
                                                                  for i in (x.invoice for x in docs) if i])
        else:
            _table(d, ["Document", "Type"], [[x.name, x.kind.capitalize()] for x in docs])
    elif kind == "changes":
        side = lambda c: f"{c['number']} {c['text']}".strip() if c else ""
        _table(d, ["Change", w["old"]["name"], w["new"]["name"]], [[c["change"], side(c["old"]), side(c["new"])] for c in w["changes"]])
    elif kind == "risks" and (doc := s.get(Document, w["doc_id"])):
        order = ("high", "med", "low")
        _table(d, ["Risk", "Clause", "Why", "What to ask for"], [[RISK[c.risk], f"{c.number} {c.title}".strip(), c.why, c.fix] for c in sorted((c for c in doc.clauses if c.risk), key=lambda c: order.index(c.risk))])


def word_file(s, title: str, turns: list[RagTurn]) -> bytes:
    d = docx.Document()
    d.styles["Normal"].font.name, d.styles["Normal"].font.size = "Calibri", Pt(11)
    d.add_heading(title, 1)
    for t in turns:
        r = t.result
        d.add_heading(t.question, 2)
        for line in r.get("lines") or [{"text": r.get("text", ""), "cite": []}]:
            d.add_paragraph(line["text"] + "".join(f" [{n}]" for n in line["cite"]), style="List Bullet" if r.get("layout") == "points" else None)
        for w in r.get("widgets", []):
            _widget(s, d, w)
        if r.get("note"):
            d.add_paragraph(r["note"]).runs[0].italic = True
        for n, x in enumerate(r.get("sources", []), 1):
            p = d.add_paragraph(f"[{n}] {x['doc']}, page {x['page']}: “{' '.join(x['text'].split())[:400]}”")
            p.runs[0].font.size, p.runs[0].font.color.rgb = Pt(9), RGBColor(0x55, 0x55, 0x55)
    end = d.add_paragraph(f"Saved from DocuMind on {day(datetime.now())}. {plural(len(turns), 'answer')} made by a computer from the documents named here: check the sources before relying on them.")
    end.runs[0].font.size = Pt(9)
    out = io.BytesIO()
    d.save(out)
    return out.getvalue()


@router.get("/chats/{chat_id}/answers.docx")
def save_answers(chat_id: str, turn: int | None = None, s=Depends(db)):
    """The whole chat, or one answer of it."""
    chat = s.get(RagSession, chat_id)
    turns = [t for t in chat.turns if turn in (None, t.id)] if chat else []
    if not turns:
        raise HTTPException(404, "This chat no longer exists." if not chat else "There is no answer to save yet.")
    title = history.title_of(chat)
    name = "".join(c if c.isalnum() or c in " -_" else " " for c in title).strip()[:60] or "chat"
    return Response(word_file(s, title, turns), media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}.docx", "Cache-Control": "no-store"})
