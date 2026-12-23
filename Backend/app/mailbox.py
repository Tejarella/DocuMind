"""Uploads documents that arrive by email. Reads one mailbox over IMAP every five minutes.

The mailbox is opened read-only: messages are never marked, moved or deleted. Only mail that arrives after connecting is read.
"""
import email
import email.policy
import hashlib
import imaplib
import json
import logging
import re
import ssl
import threading
import time
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select

from . import pipeline, reading, storage
from .auth import current_user, db
from .db import Document, Session, Setting, User, audit, get_setting
from .recycle import Binned

log = logging.getLogger("documind")
router = APIRouter(prefix="/api/mailbox", dependencies=[Depends(current_user)])
EVERY_SECONDS = 300
TYPES = {".pdf", ".docx", ".jpg", ".jpeg", ".png", ".heic", ".heif"}
SMALLEST_PICTURE = 60_000                    # anything smaller is almost always a logo in a signature
LARGEST_MESSAGE = 40_000_000
_lock = threading.Lock()
_problem = {"text": ""}


def _saved(s) -> dict | None:
    return json.loads(get_setting(s, "mailbox", "null"))


def _save(s, box: dict):
    s.merge(Setting(key="mailbox", value=json.dumps(box)))
    s.commit()


def _connect(host, port):
    return imaplib.IMAP4_SSL(host, port, ssl_context=ssl.create_default_context(), timeout=30)


def _open(box: dict, password: str):
    """Signs in and opens the folder. Returns the connection and the folder's identity number."""
    try:
        con = _connect(box["host"], box["port"])
    except (OSError, imaplib.IMAP4.error) as e:
        raise ValueError(f"Can't reach {box['host']}. Check the server name and your internet connection.") from e
    try:
        con.login(box["username"], password)
    except imaplib.IMAP4.error as e:
        _close(con)
        raise ValueError("The mail server refused the sign-in. Gmail and most others need an app password here, not your normal one. Outlook and Microsoft 365 don't allow this kind of sign-in at all.") from e
    name = box["folder"].replace("\\", "\\\\").replace('"', '\\"')
    if con.select(f'"{name}"', readonly=True)[0] != "OK":
        _close(con)
        raise ValueError(f"There is no folder called {box['folder']} in this mailbox.")
    return con, int(con.response("UIDVALIDITY")[1][0] or 0)


def _close(con):
    try:
        con.logout()
    except (OSError, imaplib.IMAP4.error):
        pass


def _newest(con) -> int:
    ids = con.uid("SEARCH", None, "ALL")[1][0] or b""
    return max(map(int, ids.split()), default=0)


def _attachments(message):
    for part in message.walk():
        name = part.get_filename()
        if part.is_multipart() or not name or Path(name).suffix.lower() not in TYPES:
            continue
        data = part.get_payload(decode=True) or b""
        if Path(name).suffix.lower() in (".pdf", ".docx") or len(data) >= SMALLEST_PICTURE:
            yield Path(name.replace("\\", "/")).name, data


def _wanted(box: dict, message) -> bool:
    sender = email.utils.parseaddr(str(message.get("From", "")))[1].lower()
    return not box["only_from"] or any(sender == x or sender.endswith("@" + x.lstrip("@")) for x in box["only_from"])


def _take_in(s, message) -> int:
    taken = 0
    for name, data in _attachments(message):
        mark = hashlib.sha256(data).hexdigest()
        if s.scalar(select(Document.id).where(Document.sha256 == mark)) or s.scalar(select(Binned.id).where(Binned.sha256 == mark)):
            continue                                 # already here, or thrown away on purpose
        try:
            pipeline.accept(s, name, data)
        except reading.BadFile as e:
            log.warning("Email attachment %s was skipped: %s", name, e)
            continue
        audit(s, "email", "upload", name)
        s.commit()
        taken += 1
    return taken


def check() -> int:
    """Reads the new messages. Returns how many documents were added."""
    with _lock, Session() as s:
        box = _saved(s)
        if not box:
            return 0
        con, identity = _open(box, storage.load("mailbox_password").decode())
        try:
            if identity != box["identity"]:          # the server numbered its messages again: start from here
                box |= {"identity": identity, "last": _newest(con)}
            found = con.uid("SEARCH", None, f"UID {box['last'] + 1}:*")[1][0] or b""
            taken = 0
            for uid in sorted(n for n in map(int, found.split()) if n > box["last"]):
                size = re.search(rb"RFC822\.SIZE (\d+)", b" ".join(x if isinstance(x, bytes) else x[0] for x in con.uid("FETCH", str(uid), "(RFC822.SIZE)")[1] if x))
                if size and int(size[1]) <= LARGEST_MESSAGE:
                    parts = con.uid("FETCH", str(uid), "(BODY.PEEK[])")[1]
                    raw = next((x[1] for x in parts if isinstance(x, tuple)), b"")
                    message = email.message_from_bytes(raw, policy=email.policy.default)
                    if _wanted(box, message):
                        taken += _take_in(s, message)
                box["last"] = uid
                _save(s, box)                        # after each message, so a problem never repeats the earlier ones
            box |= {"checked": datetime.now().isoformat(timespec="seconds"), "imported": box["imported"] + taken}
            _save(s, box)
            return taken
        finally:
            _close(con)


def _keep_checking():
    while True:
        time.sleep(EVERY_SECONDS)
        try:
            check()
            _problem["text"] = ""
        except Exception as e:
            _problem["text"] = str(e) if isinstance(e, ValueError) else "The last check failed. DocuMind will try again in a few minutes."
            log.warning("Mailbox check failed: %s", e)


def start():
    threading.Thread(target=_keep_checking, daemon=True).start()


@router.get("")
def status(s=Depends(db)):
    box = _saved(s)
    return {"connected": bool(box), "problem": _problem["text"], **({k: box.get(k) for k in ("host", "port", "username", "folder", "only_from", "checked", "imported")} if box else {})}


class MailboxIn(BaseModel):
    host: str = Field(min_length=3, max_length=200, pattern=r"^[\w.-]+$")
    port: int = Field(993, ge=1, le=65535)
    username: str = Field(min_length=1, max_length=200, pattern=r"^[^\r\n]+$")
    password: str = Field(min_length=1, max_length=200, pattern=r"^[^\r\n]+$")
    folder: str = Field("INBOX", min_length=1, max_length=100, pattern=r"^[ -~]+$")
    only_from: list[str] = Field(default=[], max_length=50)          # addresses or company domains; none: everyone


@router.put("")
def connect(body: MailboxIn, user: User = Depends(current_user), s=Depends(db)):
    box = body.model_dump(exclude={"password"}) | {"only_from": [x.strip().lower() for x in body.only_from if x.strip()], "imported": 0, "checked": None}
    try:
        con, box["identity"] = _open(box, body.password)
    except ValueError as e:
        raise HTTPException(422, str(e))
    try:
        box["last"] = _newest(con)
    finally:
        _close(con)
    with _lock:
        storage.save("mailbox_password", body.password.encode())
        _save(s, box)
    _problem["text"] = ""
    audit(s, user.username, "mailbox connected", body.username)
    s.commit()
    return status(s)


@router.post("/check")
def check_now():
    try:
        return {"added": check()}
    except ValueError as e:
        raise HTTPException(502, str(e))
    except (OSError, imaplib.IMAP4.error):
        raise HTTPException(502, "The mail server stopped answering. Try again in a few minutes.")


@router.delete("")
def disconnect(user: User = Depends(current_user), s=Depends(db)):
    with _lock:
        s.merge(Setting(key="mailbox", value="null"))
        audit(s, user.username, "mailbox disconnected")
        s.commit()
        storage.forget("mailbox_password")
    _problem["text"] = ""
    return {"connected": False}
