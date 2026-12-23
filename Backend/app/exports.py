"""Files to take away: spreadsheets (CSV) and a full backup."""
import csv
import io
import shutil
from datetime import datetime

from fastapi import APIRouter, Depends, Response
from fastapi.responses import FileResponse
from sqlalchemy import select
from starlette.background import BackgroundTask

from . import backup
from .auth import current_user, db
from .db import Document, TraceRow, User, audit

router = APIRouter(prefix="/api/export", dependencies=[Depends(current_user)])


def _safe(value):
    """A spreadsheet would run text starting with = as a formula, and this text comes from other people's documents."""
    return f"'{value}" if isinstance(value, str) and value.startswith(tuple("=+-@\t\r")) else value


def _csv(name: str, header: list[str], rows) -> Response:
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(header)
    writer.writerows([_safe(v) for v in row] for row in rows)
    # The first character tells Excel that this is UTF-8, so Hindi names and ₹ come out right.
    return Response("\ufeff" + out.getvalue(), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{name}-{datetime.now():%Y-%m-%d}.csv"', "Cache-Control": "no-store"})


STATUS = {"queued": "Waiting", "processing": "Reading", "in_review": "Needs checking", "ready": "Ready", "failed": "Couldn't be read"}


@router.get("/invoices.csv")
def invoices(s=Depends(db)):
    docs = [d for d in s.scalars(select(Document).order_by(Document.id)) if d.invoice]
    return _csv("invoices", ["Vendor", "GSTIN", "Invoice no.", "Date", "Subtotal", "Tax", "Total", "Status", "Alerts", "File", "Added"],
                ([i.vendor, i.gstin, i.invoice_no, i.invoice_date, i.subtotal, i.tax, i.total, STATUS[d.status],
                  "; ".join(f"{f.kind}{' (payment on hold)' if f.status == 'held' else ''}" for f in d.flags if f.status != "fine"), d.filename, f"{d.created_at:%Y-%m-%d %H:%M}"]
                 for d in docs for i in [d.invoice]))


OUTCOME = {"ok": "Done", "not_found": "Not found", "blocked": "Blocked", "stopped": "Stopped", "error": "Failed"}


@router.get("/history.csv")
def history(s=Depends(db)):
    return _csv("history", ["When", "What", "Title", "Result", "Seconds"],
                ([f"{t.created_at:%Y-%m-%d %H:%M}", "Question" if t.kind == "question" else "Upload", t.title.removeprefix("Process "), OUTCOME.get(t.outcome, t.outcome), round(t.total_ms / 1000, 1)]
                 for t in s.scalars(select(TraceRow).order_by(TraceRow.id.desc()))))


@router.get("/backup.zip")
def full_backup(user: User = Depends(current_user), s=Depends(db)):
    audit(s, user.username, "backup downloaded")
    s.commit()
    path = backup.make()
    return FileResponse(path, media_type="application/zip", filename=f"documind-backup-{datetime.now():%Y-%m-%d}.zip", headers={"Cache-Control": "no-store"},
                        background=BackgroundTask(shutil.rmtree, path.parent, ignore_errors=True))
