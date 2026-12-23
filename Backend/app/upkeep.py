"""For the Settings page: the space used, and how the run history files are kept."""
import io
import shutil
import zipfile
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel

from . import autobackup, history
from .auth import current_user, db
from .config import DATA, FILES, HISTORY, MODELS, PROJECT
from .db import User, audit

router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])


def _size(*places: Path) -> int:
    total = 0
    for place in places:
        for f in [place] if place.is_file() else place.rglob("*"):
            try:
                total += f.stat().st_size if f.is_file() else 0
            except OSError:                              # deleted while we were counting
                pass
    return total


@router.get("/storage")
def space(s=Depends(db)):
    used = {"documents": _size(FILES), "database": _size(*DATA.glob("documind.db*")), "search": _size(DATA / "qdrant"), "history": _size(HISTORY),
            "backups": _size(*autobackup.found(autobackup.folder(s))), "models": _size(MODELS, PROJECT / "ollama-models")}
    disk = shutil.disk_usage(DATA)
    return {"used": used, "total": sum(used.values()), "free": disk.free, "disk": disk.total}


@router.get("/run-history")
def run_history(s=Depends(db)):
    return {"folder": str(HISTORY), "encrypted": history.is_encrypted(s)}


class RunHistoryIn(BaseModel):
    encrypted: bool


@router.put("/run-history")
def set_run_history(body: RunHistoryIn, user: User = Depends(current_user), s=Depends(db)):
    audit(s, user.username, "run history", "encrypted" if body.encrypted else "readable")
    s.commit()
    history.set_encrypted(body.encrypted)
    return run_history(s)


@router.get("/export/run-history.zip")
def readable_copy():
    """All of it as readable JSON, whichever way it is kept."""
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for f in sorted(HISTORY.rglob("*.json*")):
            z.writestr(str(f.relative_to(HISTORY)).removesuffix(history.ENCRYPTED), history.read(f))
    return Response(out.getvalue(), media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="run-history-{datetime.now():%Y-%m-%d}.zip"', "Cache-Control": "no-store"})
