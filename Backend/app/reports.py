"""The Reports page: sudden rises, GST totals and an Excel file for the accountant. The charts come from spending.py."""
import io
from datetime import date, datetime
from statistics import median

from fastapi import APIRouter, Depends, Response
from openpyxl import Workbook
from openpyxl.styles import Font
from openpyxl.utils import get_column_letter
from sqlalchemy import select
from sqlalchemy.orm import joinedload, selectinload

from . import deadlines, terms
from .auth import current_user, db
from .db import Document

router = APIRouter(prefix="/api/reports", dependencies=[Depends(current_user)])


def _counted(s, start: date | None, end: date | None) -> list[Document]:
    """The invoices that also count in the charts: checked, with a date and a total."""
    docs = s.scalars(select(Document).where(Document.kind == "invoice", Document.status == "ready").order_by(Document.id).options(joinedload(Document.invoice), selectinload(Document.flags)))
    return [d for d in docs if (i := d.invoice) and i.invoice_date and i.total and not (start and i.invoice_date < start) and not (end and i.invoice_date > end)]


def _doubtful(d: Document) -> bool:
    return any(f.kind == "Possible duplicate" and f.status != "fine" for f in d.flags)


def _by_company(docs) -> list[tuple[str, list]]:
    """Acme and ACME Pvt Ltd belong together, and so do two names with the same GSTIN."""
    groups = []
    for d in docs:
        i = d.invoice
        for name, members in groups:
            if (i.gstin and any(i.gstin == m.invoice.gstin for m in members)) or terms.same_company(name, i.vendor):
                members.append(d)
                break
        else:
            groups.append((i.vendor or "Unknown", [d]))
    return groups


def _sum(docs, field="total") -> float:
    return round(sum(getattr(d.invoice, field) or 0 for d in docs), 2)


def _months(docs) -> dict[str, list]:
    out = {}
    for d in sorted(docs, key=lambda d: d.invoice.invoice_date):
        out.setdefault(f"{d.invoice.invoice_date:%Y-%m}", []).append(d)
    return out


def rises(companies) -> list[dict]:
    """A month that costs more than one and a half times the usual one. It needs three earlier months to know what is usual."""
    found = []
    for name, members in companies:
        spent = [(m, _sum(x)) for m, x in _months(members).items()]
        for n in range(3, len(spent)):
            usual = median(v for _, v in spent[:n])
            if spent[n][1] > 1.5 * usual:
                found.append({"vendor": name, "month": spent[n][0], "total": spent[n][1], "usual": round(usual, 2), "times": round(spent[n][1] / usual, 1)})
    return sorted(found, key=lambda r: r["month"], reverse=True)


def gst(companies) -> list[dict]:
    """One line for each month and vendor. `unclear` names the invoices that show no tax, or may be duplicates."""
    lines = [{"month": m, "vendor": name, "gstin": next((d.invoice.gstin for d in x if d.invoice.gstin), None), "invoices": len(x), "before_tax": round(_sum(x) - _sum(x, "tax"), 2),
              "tax": _sum(x, "tax"), "total": _sum(x), "unclear": [d.invoice.invoice_no or "no number" for d in x if d.invoice.tax is None or _doubtful(d)]}
             for name, members in companies for m, x in _months(members).items()]
    return sorted(lines, key=lambda r: (r["month"], r["vendor"]))


@router.get("")
def report(start: date | None = None, end: date | None = None, s=Depends(db)):
    everything, docs = _counted(s, None, end), _counted(s, start, end)
    first = f"{start:%Y-%m}" if start else ""
    twice = [d for d in docs if _doubtful(d)]
    return {"invoices": len(docs), "total": _sum(docs), "tax": _sum(docs, "tax"), "gst": gst(_by_company(docs)),
            "rises": [r for r in rises(_by_company(everything)) if r["month"] >= first],        # compared with all months before, not only the chosen ones
            "possible_duplicates": {"invoices": len(twice), "total": _sum(twice)}}


# ---------- Excel ----------
STATE = {"paid": "Paid", "on_hold": "On hold", "overdue": "Overdue", "due_soon": "Due soon", "later": "Not due yet", "unknown": "No due date"}
FROM = {"invoice": "Invoice", "contract": "Contract", "you": "Entered by hand", "guess": "Estimate"}


def _sheet(book, title: str, columns: list[tuple[str, int]], rows: list[list]):
    sheet = book.create_sheet(title)
    for r, row in enumerate([[name for name, _ in columns], *rows], 1):
        for c, value in enumerate(row, 1):
            cell = sheet.cell(r, c, value)
            if isinstance(value, str):
                cell.data_type = "s"                 # text from a document must never run as a formula
            elif isinstance(value, float):
                cell.number_format = "#,##0.00"
            elif isinstance(value, date):
                cell.number_format = "dd-mm-yyyy"
    for c, (_, width) in enumerate(columns, 1):
        sheet.cell(1, c).font = Font(bold=True)
        sheet.column_dimensions[get_column_letter(c)].width = width
    sheet.freeze_panes, sheet.auto_filter.ref = "A2", sheet.dimensions


@router.get("/invoices.xlsx")
def excel(start: date | None = None, end: date | None = None, s=Depends(db)):
    docs, due = _counted(s, start, end), {p["doc_id"]: p for p in deadlines.payments(s)}
    book = Workbook()
    book.remove(book.active)
    _sheet(book, "Invoices", [("Vendor", 32), ("GSTIN", 18), ("Invoice no.", 18), ("Date", 12), ("Before tax", 14), ("GST", 12), ("Total", 14), ("Due", 12), ("Due date from", 15), ("Status", 13),
                              ("Paid on", 12), ("Alerts", 34), ("File", 34)],
           [[i.vendor, i.gstin, i.invoice_no, i.invoice_date, float(i.total - (i.tax or 0)), i.tax if i.tax is None else float(i.tax), float(i.total), p["due_on"], FROM.get(p["due_from"]), STATE[p["state"]],
             p["paid_on"], ", ".join(f.kind for f in d.flags if f.status != "fine"), d.filename] for d in sorted(docs, key=lambda d: d.invoice.invoice_date) for i, p in [(d.invoice, due[d.id])]])
    _sheet(book, "GST by month", [("Month", 10), ("Vendor", 32), ("GSTIN", 18), ("Invoices", 10), ("Before tax", 14), ("GST", 12), ("Total", 14), ("Check these", 34)],
           [[r["month"], r["vendor"], r["gstin"], r["invoices"], float(r["before_tax"]), float(r["tax"]), float(r["total"]), ", ".join(r["unclear"])] for r in gst(_by_company(docs))])
    out = io.BytesIO()
    book.save(out)
    return Response(out.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="invoices-{datetime.now():%Y-%m-%d}.xlsx"', "Cache-Control": "no-store"})
