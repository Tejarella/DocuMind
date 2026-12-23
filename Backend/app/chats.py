"""The web addresses of the Ask page: asking, saved chats and ratings."""
import asyncio
import json
import logging
import threading

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from fastapi.encoders import jsonable_encoder
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from . import ask as asking
from . import history, llm
from .auth import current_user, db
from .db import Feedback, RagSession, RagTurn, Session, TraceRow, User, audit

log = logging.getLogger("documind")
router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])


class AskIn(BaseModel):
    question: str = Field(min_length=2, max_length=500)
    chat_id: str | None = None                                  # none: start a new chat
    doc_ids: list[int] = Field(default=[], max_length=20)       # none: use every document


@router.post("/ask")
async def ask(body: AskIn, user: User = Depends(current_user)):
    """Replies with one JSON object per line, as things happen:

        chat    the chat this belongs to
        step    a step has started or finished
        line    a sentence of the answer that has passed its check
        done    the saved question with the whole answer
        error   why there is no answer

    Closing the connection stops the answer.
    """
    loop, events, stop = asyncio.get_running_loop(), asyncio.Queue(), threading.Event()

    def tell(event):
        try:
            loop.call_soon_threadsafe(events.put_nowait, event)
        except RuntimeError:                                    # the server is shutting down
            stop.set()

    def work():
        try:
            _answer(user, body, tell, stop.is_set)
        except llm.LLMUnavailable as e:
            tell({"type": "error", "text": str(e)})
        except Exception:
            log.exception("Could not answer a question")
            tell({"type": "error", "text": "Something went wrong while answering. See the backend window for details."})
        finally:
            tell(None)

    async def lines():
        try:
            while (event := await events.get()) is not None:
                yield json.dumps(jsonable_encoder(event), ensure_ascii=False) + "\n"
        finally:
            stop.set()
    threading.Thread(target=work, daemon=True).start()
    return StreamingResponse(lines(), media_type="application/x-ndjson", headers={"Cache-Control": "no-store"})


@router.post("/ask/ready", status_code=202)
def get_ready(tasks: BackgroundTasks):
    """The page calls this when the Ask page opens."""
    tasks.add_task(llm.load)
    return {"ok": True}


def _answer(user: User, body: AskIn, tell, stopped):
    chat_id, title, before = history.open_chat(user, body.chat_id, body.question)
    tell({"type": "chat", "id": chat_id, "title": title})
    with Session() as s:
        try:
            result = asking.answer(s, user, body.question, body.doc_ids, before, tell, stopped)
        except llm.LLMUnavailable as e:
            history.add_turn(chat_id, body.question, {"kind": "error", "text": str(e), "asked_about": body.doc_ids})
            raise
        if result["kind"] == "blocked":
            audit(s, user.username, "blocked question", f"trace {result['trace_id']}")
            s.commit()
    tell({"type": "done", "turn": history.add_turn(chat_id, body.question, {**result, "asked_about": body.doc_ids})})


# ---------- saved chats ----------
@router.get("/chats")
def chats(s=Depends(db)):
    counts = dict(s.execute(select(RagTurn.session_id, func.count()).group_by(RagTurn.session_id)).all())
    newest = s.scalars(select(RagSession).order_by(RagSession.last_at.desc()).limit(200))
    return [{"id": c.id, "title": history.title_of(c), "last_at": c.last_at, "questions": counts.get(c.id, 0)} for c in newest]


@router.get("/chats/{chat_id}")
def one_chat(chat_id: str, s=Depends(db)):
    chat = s.get(RagSession, chat_id)
    if not chat:
        raise HTTPException(404, "This chat no longer exists.")
    return {"id": chat.id, "title": history.title_of(chat), "turns": [history.turn_out(t) for t in chat.turns]}


class ChatIn(BaseModel):
    title: str = Field(min_length=1, max_length=80)


@router.patch("/chats/{chat_id}")
def rename_chat(chat_id: str, body: ChatIn):
    if not history.rename_chat(chat_id, body.title.strip() or "Chat"):
        raise HTTPException(404, "This chat no longer exists.")
    return {"ok": True}


@router.delete("/chats/{chat_id}")
def delete_chat(chat_id: str):
    if not history.delete_chat(chat_id):
        raise HTTPException(404, "This chat no longer exists.")
    return {"ok": True}


class RateIn(BaseModel):
    turn_id: int
    helpful: bool


@router.post("/rate")
def rate(body: RateIn, user: User = Depends(current_user), s=Depends(db)):
    turn = s.get(RagTurn, body.turn_id)
    if not turn:
        raise HTTPException(404, "Not found.")
    word = "helpful" if body.helpful else "not helpful"
    turn.result = {**turn.result, "rated": word}
    trace = s.get(TraceRow, turn.result.get("trace_id") or 0)
    s.add(Feedback(kind="answer", trace_id=trace and trace.id, field=turn.question[:300], corrected=word, user_id=user.id))
    s.commit()
    return {"ok": True}
