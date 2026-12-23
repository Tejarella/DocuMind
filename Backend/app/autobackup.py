"""A backup every day without anyone thinking of it. The newest seven are kept."""
import logging
import os
import shutil
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select

from . import backup
from .auth import current_user, db
from .config import DATA, PROJECT, setting
from .db import Document, Session, Setting, User, audit, get_setting

log = logging.getLogger("documind")
router = APIRouter(prefix="/api/backups", dependencies=[Depends(current_user)])
KEEP = 7
NAME = "documind-%Y%m%d-%H%M%S.zip"
DEFAULT = Path(setting("BACKUP_FOLDER", str(PROJECT / "backups" if DATA.parent == PROJECT / "Backend" else DATA / "daily backups")))
_lock = threading.Lock()
_problem = {"text": ""}                      # what went wrong last time, shown in Settings


def folder(s) -> Path:
    return Path(get_setting(s, "backup_folder", str(DEFAULT)))


def found(where: Path) -> list[Path]:
    """This app's backups, newest first. Other files in the folder are never touched."""
    return sorted(where.glob("documind-????????-??????.zip"), reverse=True) if where.is_dir() else []


def make(where: Path) -> Path:
    with _lock:
        where.mkdir(parents=True, exist_ok=True)
        ready = backup.make()
        try:
            target = where / datetime.now().strftime(NAME)
            unfinished = target.with_suffix(".part")
            shutil.copyfile(ready, unfinished)
            unfinished.replace(target)       # it only gets its real name when it is complete
        finally:
            shutil.rmtree(ready.parent, ignore_errors=True)
        for old in found(where)[KEEP:]:
            old.unlink()
        return target


def made_at(path: Path) -> datetime:
    return datetime.strptime(path.name, NAME)


def make_if_due() -> bool:
    with Session() as s:
        where, anything = folder(s), s.scalar(select(Document.id).limit(1))
    newest = found(where)[:1]
    if not anything or (newest and datetime.now() - made_at(newest[0]) < timedelta(hours=24)):
        return False
    make(where)
    return True


def _keep_backing_up():
    time.sleep(60)                           # let the app finish starting first
    while True:
        try:
            make_if_due()
            _problem["text"] = ""
        except Exception as e:
            _problem["text"] = f"The last automatic backup failed: {e}"
            log.exception("Automatic backup failed")
        time.sleep(1800)


def start():
    threading.Thread(target=_keep_backing_up, daemon=True).start()


@router.get("")
def overview(s=Depends(db)):
    where = folder(s)
    return {"folder": str(where), "keep": KEEP, "problem": _problem["text"],
            "same_drive": where.resolve().drive == DATA.resolve().drive,     # a broken disk would take the backups with it
            "backups": [{"name": f.name, "bytes": f.stat().st_size, "at": made_at(f)} for f in found(where)]}


@router.post("", status_code=201)
def make_now(user: User = Depends(current_user), s=Depends(db)):
    try:
        path = make(folder(s))
    except OSError as e:
        raise HTTPException(507, f"The backup could not be saved: {e}")
    audit(s, user.username, "backup made", path.name)
    s.commit()
    return {"name": path.name}


class FolderIn(BaseModel):
    folder: str = Field(min_length=3, max_length=300)


@router.put("")
def choose_folder(body: FolderIn, user: User = Depends(current_user), s=Depends(db)):
    where = Path(body.folder.strip().strip('"'))
    if not where.is_absolute():
        raise HTTPException(422, "Write the whole path, such as E:\\DocuMind backups.")
    try:
        where.mkdir(parents=True, exist_ok=True)
        test = where / "documind-write-test.tmp"
        test.write_bytes(b"")
        test.unlink()
    except OSError:
        raise HTTPException(422, "DocuMind can't write to that folder. Is the drive connected?")
    s.merge(Setting(key="backup_folder", value=str(where)))
    audit(s, user.username, "backup folder", str(where))
    s.commit()
    return overview(s)


@router.post("/{name}/restore", status_code=202)
def put_back(name: str, user: User = Depends(current_user), s=Depends(db)):
    """DocuMind.pyw sees the note, stops the backend, puts the backup back and starts it again. What was there before is kept."""
    path = next((f for f in found(folder(s)) if f.name == name), None)
    if not path:
        raise HTTPException(404, "This backup no longer exists.")
    if not os.getenv("DOCUMIND_BACKGROUND"):
        raise HTTPException(409, f'DocuMind runs in a terminal, so stop it there with Ctrl+C and run: python manage.py restore "{path}"')
    audit(s, user.username, "backup put back", name)
    s.commit()
    (DATA / "restore.txt").write_text(str(path), encoding="utf-8")
    return {"ok": True}
