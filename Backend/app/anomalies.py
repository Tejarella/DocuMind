"""Compares a new invoice with earlier ones from the same vendor."""
from statistics import median

from rapidfuzz import fuzz
from sqlalchemy import select

from .db import Document, Flag, Invoice
from .wording import day, rupees


def _items_text(inv):
    return " ".join(i["description"] for i in inv.items).lower()


def find_flags(s, inv: Invoice) -> list[Flag]:
    if not inv.vendor or inv.total is None:
        return []
    earlier = [o for o in s.scalars(select(Invoice).join(Document).where(Invoice.document_id < inv.document_id))
               if o.vendor and fuzz.token_sort_ratio(o.vendor.lower(), inv.vendor.lower()) >= 88]
    flags = []

    def flag(kind, severity, detail):
        flags.append(Flag(document_id=inv.document_id, kind=kind, severity=severity, detail=detail, status="open"))

    for o in earlier:
        same_no = inv.invoice_no and o.invoice_no == inv.invoice_no
        near = not (inv.invoice_date and o.invoice_date) or abs((inv.invoice_date - o.invoice_date).days) <= 90
        same_goods = o.total == inv.total and near and fuzz.token_set_ratio(_items_text(o), _items_text(inv)) >= 90
        if same_no or same_goods:
            dated = f", dated {day(o.invoice_date)}" if o.invoice_date else ""
            flag("Possible duplicate", "bad", f"There is another invoice with the number {o.invoice_no}{dated}." if same_no
                 else f"{inv.invoice_no or 'This invoice'} has the same items and the same total of {rupees(inv.total)} as {o.invoice_no or 'an earlier one'}{dated}.")
            break

    accounts = [o for o in earlier if o.account_hash]
    if inv.account_hash and accounts and all(o.account_hash != inv.account_hash for o in accounts):
        flag("Bank details changed", "bad",
             f"{inv.invoice_no} asks for payment to an account ending {inv.account_last4}. Earlier invoices used one ending "
             f"{accounts[-1].account_last4}. Call the vendor on a number you already have before paying.")

    totals = [o.total for o in earlier if o.total]
    if len(totals) >= 3 and inv.total > 3 * median(totals):
        flag("Unusually large", "warn", f"{inv.invoice_no} is {inv.total / median(totals):.1f} times this vendor's usual amount.")
    return flags
