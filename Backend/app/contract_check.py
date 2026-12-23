"""Checks an invoice against the contract with the same company. Called with the other invoice alerts."""
from rapidfuzz import fuzz
from sqlalchemy import select

from . import deadlines, terms, wording
from .db import Document, Flag, Invoice


def _match(what: str, options: list[tuple[str, float]]) -> tuple[str, float] | None:
    best = max(options, key=lambda o: fuzz.token_sort_ratio(o[0].lower(), what.lower()), default=None)
    return best if best and fuzz.token_sort_ratio(best[0].lower(), what.lower()) >= 85 else None


def find_flags(s, inv: Invoice) -> list[Flag]:
    contract = deadlines.contract_for(inv.vendor, inv.invoice_date, deadlines.contracts(s, inv.invoice_date)) if inv.vendor else None
    if not contract:
        return []
    flags, name = [], contract["name"]

    def flag(kind, severity, detail):
        flags.append(Flag(document_id=inv.document_id, kind=kind, severity=severity, detail=detail, status="open"))

    if inv.invoice_date and contract["state"] == "ended":
        flag("Contract had ended", "warn", f"{inv.invoice_no} is dated {wording.day(inv.invoice_date)}, but {name} ended on {wording.day(contract['end'])}.")

    items = [i for i in inv.items if i.get("rate") and i.get("description")]
    prices = terms.price_list("\n".join(p.text for p in s.get(Document, contract["doc_id"]).pages))
    over = [(i, agreed) for i in items if (agreed := _match(i["description"], prices)) and i["rate"] > agreed[1] * 1.005]
    if over:
        extra = sum((i["rate"] - a[1]) * (i.get("qty") or 1) for i, a in over)
        i, a = over[0]
        flag("Above contract price", "bad", f"{i['description']} is charged at {wording.rupees(i['rate'])}, but {name} says {wording.rupees(a[1])}."
             + (f" {wording.plural(len(over) - 1, 'other item is', 'other items are')} also above the agreed price." if len(over) > 1 else "")
             + f" Total extra before tax: {wording.rupees(extra)}.")

    if contract["max_increase"] is not None and items:
        before = {}
        for o in s.scalars(select(Invoice).join(Document).where(Invoice.document_id < inv.document_id).order_by(Invoice.document_id)):
            if terms.same_company(o.vendor, inv.vendor):
                before |= {i["description"]: i["rate"] for i in o.items if i.get("rate") and i.get("description")}      # the latest price wins
        for i in items:
            old = _match(i["description"], list(before.items()))
            if old and i["rate"] > old[1] * (1 + contract["max_increase"] / 100) * 1.005:
                flag("Price rise above contract limit", "warn", f"{i['description']} went from {wording.rupees(old[1])} to {wording.rupees(i['rate'])}, "
                     f"up {(i['rate'] / old[1] - 1) * 100:.0f}%. {name} allows at most {contract['max_increase']:g}%.")
                break
    return flags
