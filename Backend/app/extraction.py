"""Pulls the invoice fields out of the text, then checks the model's work.

1. The language model fills a fixed form (a JSON schema).
2. Plain rules check it: does the arithmetic work, is the GSTIN valid?
3. Each field gets a confidence score from evidence, never from the model's own opinion.
"""
import re
from datetime import date, datetime

from rapidfuzz import fuzz

from . import llm
from .reading import PageText
from .wording import rupees

NUM, TEXT = {"type": ["number", "null"]}, {"type": ["string", "null"]}
SCHEMA = {
    "type": "object",
    "properties": {
        "vendor": TEXT, "gstin": TEXT, "invoice_no": TEXT, "invoice_date": TEXT,
        "items": {"type": "array", "items": {
            "type": "object",
            "properties": {"description": {"type": "string"}, "qty": NUM, "rate": NUM, "amount": NUM},
            "required": ["description", "qty", "rate", "amount"]}},
        "subtotal": NUM, "tax": NUM, "total": NUM},
    "required": ["vendor", "gstin", "invoice_no", "invoice_date", "items", "subtotal", "tax", "total"],
}
PROMPT = """You copy fields from an Indian invoice into JSON.
- vendor: the company that SENT the invoice, usually the first line. Not the "Bill to" customer.
- gstin: the vendor's 15-character GSTIN, not the customer's.
- invoice_date: exactly as printed.
- items: one entry per table row. Never include subtotal, tax or total rows as items.
- subtotal: the amount before tax.
- tax: the GST amount in rupees. If CGST and SGST are listed separately, add them.
- Numbers: digits only, no commas. "1,23,456.00" is 123456.
- Copy text exactly as printed, even if it looks misspelt. Use null for anything missing."""

FIELDS = ["vendor", "gstin", "invoice_no", "invoice_date", "total"]
NUMBER = re.compile(r"\d[\d,]*(?:\.\d+)?")
GSTIN = re.compile(r"[0-3]\d[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]")
GST_RATES = [0, 3, 5, 12, 18, 28, 40]
DATE_FORMATS = ["%d-%m-%Y", "%d/%m/%Y", "%d.%m.%Y", "%Y-%m-%d", "%d %b %Y", "%d %B %Y", "%d-%b-%Y",
                "%b %d, %Y", "%B %d, %Y", "%d-%m-%y", "%d/%m/%y", "%d-%b-%y"]


def extract(text: str) -> dict:
    data = llm.chat_json(PROMPT, f"Invoice text:\n{text[:6000]}", SCHEMA)
    for k in ("vendor", "gstin", "invoice_no", "invoice_date"):
        data[k] = (data[k] or "").strip() or None
    if data["gstin"]:
        data["gstin"] = data["gstin"].replace(" ", "").upper()
    return fill_gaps(data, text)


def printed_amount(item: dict, lines: list[str]) -> float | None:
    """The last number on the item's own line, which is where its amount stands."""
    name = item["description"].lower()
    numbers = next((NUMBER.findall(x) for x in lines if name and name in x.lower()), [])
    return float(numbers[-1].replace(",", "")) if numbers else item["amount"]


def fill_gaps(data: dict, text: str = "") -> dict:
    """Work out what arithmetic can prove, instead of asking a person about it."""
    # The model sometimes runs two numbers into one. An amount that stands nowhere on the page can't be right,
    # and if the amounts don't add up, the printed ones are right as long as they do.
    printed, on_page = [printed_amount(i, text.splitlines()) for i in data["items"]], {float(x.replace(",", "")) for x in NUMBER.findall(text)}
    amounts = [p if on_page and i["amount"] is not None and i["amount"] not in on_page else i["amount"] for i, p in zip(data["items"], printed)]
    adds_up = lambda rows: data["subtotal"] is not None and None not in rows and abs(sum(rows) - data["subtotal"]) <= 1
    if not adds_up(amounts) and adds_up(printed):
        amounts = printed
    for i, amount in zip(data["items"], amounts):
        i["amount"] = amount
    if data["subtotal"] is None and amounts and None not in amounts:
        data["subtotal"] = round(sum(amounts), 2)          # still tested below: subtotal + tax must equal the total
    if adds_up(amounts):
        for i in data["items"]:                            # the amounts add up, so a rate that disagrees was misread
            if i["qty"] and (i["rate"] is None or abs(i["qty"] * i["rate"] - i["amount"]) > 1):
                i["rate"] = round(i["amount"] / i["qty"], 2)
    return data


def parse_date(text: str | None) -> date | None:
    text = re.sub(r"\s+", " ", (text or "").strip())
    for fmt in DATE_FORMATS:                       # Indian order: day first
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            pass
    return None


def gstin_ok(gstin: str | None) -> bool:
    """Checks the pattern AND the last character, which is calculated from the first 14."""
    if not gstin or not GSTIN.fullmatch(gstin):
        return False
    chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
    total = 0
    for i, c in enumerate(gstin[:14]):
        v = chars.index(c) * (2 if i % 2 else 1)
        total += v // 36 + v % 36
    return chars[(36 - total % 36) % 36] == gstin[14]


def run_checks(inv: dict) -> list[dict]:
    """Each check names the fields it speaks for."""
    items, sub, tax, total = inv["items"], inv["subtotal"], inv["tax"], inv["total"]
    when = inv["invoice_date"]
    out = []

    def add(name, ok, fields, detail=""):
        out.append({"name": name, "ok": bool(ok), "fields": fields, "detail": "" if ok else detail})

    if items and sub is not None:
        s = sum(i["amount"] or 0 for i in items)
        add("Items add up to the subtotal", abs(s - sub) <= 1, ["total"], f"the items add up to {rupees(s)}, but the subtotal is {rupees(sub)}")
    if None not in (sub, tax, total):
        add("Subtotal + tax = total", abs(sub + tax - total) <= 1, ["total"], f"subtotal and tax come to {rupees(sub + tax)}, but the total is {rupees(total)}")
    else:
        add("Subtotal, tax and total are all present", False, ["total"], "one is missing")
    if sub and tax is not None:
        rate = tax / sub * 100
        add("Tax is a real GST rate", any(abs(rate - r) < 0.3 for r in GST_RATES), ["total"], f"the tax works out to {rate:.1f}%")
    add("GSTIN is valid", gstin_ok(inv["gstin"]), ["gstin"], "wrong pattern or check digit")
    add("Date is real and not in the future", when and when <= date.today(), ["invoice_date"],
        "can't be read as a date" if not when else "is in the future")
    return out


def locate(value: str | None, pages: list[PageText], numeric=False):
    """Find where a value is printed. Returns (match 0..1, OCR confidence, box)."""
    best = (0.0, 0.0, None)
    if not value:
        return best
    for n, page in enumerate(pages, 1):
        for p in page.pieces:
            if numeric:
                found = {float(x.replace(",", "")) for x in NUMBER.findall(p.text)}
                match = 1.0 if float(value) in found else 0.0
            else:
                match = fuzz.partial_ratio(value.lower(), p.text.lower()) / 100 if len(p.text) >= len(value) * 0.8 else 0
            # On a tie prefer the later one for totals (they sit at the bottom), the first otherwise.
            if match > best[0] or (numeric and match and match == best[0]):
                best = (match, p.conf, {"page": n, "box": p.box})
    return best


def score(raw: dict, inv: dict, checks: list[dict], pages: list[PageText]) -> tuple[dict, dict]:
    """Start from how clearly the text was read. A failed rule caps it at 0.6; not being on the page, at 0.5.

    Caps instead of an average: good marks in one area must not hide a problem in another.
    """
    conf, boxes = {}, {}
    for f in FIELDS:
        if inv[f] is None:
            conf[f] = 0.0
            continue
        match, ocr_conf, place = locate(str(raw[f]), pages, numeric=f == "total")
        rules = all(c["ok"] for c in checks if f in c["fields"])
        conf[f] = round(min(ocr_conf, 1.0 if rules else 0.6), 2)
        if match < 0.8:
            conf[f] = min(conf[f], 0.5)            # not printed anywhere: the model may have made it up
        elif place:
            boxes[f] = place
    return conf, boxes
