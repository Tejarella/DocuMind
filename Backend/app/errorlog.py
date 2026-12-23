"""Keeps problems in a file, so there is something to look at after the terminal window is closed."""
import logging
import re
from logging.handlers import RotatingFileHandler

from fastapi import APIRouter, Depends

from .auth import current_user
from .config import DATA

router = APIRouter(prefix="/api/errors", dependencies=[Depends(current_user)])
FILE = DATA / "logs" / "problems.log"
START = re.compile(r"^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) (WARNING|ERROR|CRITICAL) ", re.M)


def start():
    """Warnings and errors from every part of the app. At most four files of 1 MB."""
    root = logging.getLogger()
    if any(isinstance(h, RotatingFileHandler) for h in root.handlers):
        return
    FILE.parent.mkdir(parents=True, exist_ok=True)
    handler = RotatingFileHandler(FILE, maxBytes=1_000_000, backupCount=3, encoding="utf-8", delay=True)
    handler.setLevel(logging.WARNING)
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s", "%Y-%m-%d %H:%M:%S"))
    root.addHandler(handler)
    logging.getLogger("uvicorn.error").addHandler(handler)       # uvicorn doesn't pass its messages on to the others


@router.get("")
def recent(limit: int = 50):
    text = FILE.read_text(encoding="utf-8", errors="replace") if FILE.exists() else ""
    parts = START.split(text)[1:]                                # time, level, message, time, level, message...
    rows = [{"at": at, "level": level.lower(), "text": message.strip().split("\n", 1)[0], "details": message.strip()} for at, level, message in zip(parts[::3], parts[1::3], parts[2::3])]
    return {"file": str(FILE), "problems": rows[::-1][:max(1, min(limit, 200))]}
