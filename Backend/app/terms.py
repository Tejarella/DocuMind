"""Reads dates and terms out of contracts and invoices with plain rules: no language model, same answer every time.

What a rule gets wrong, a person can correct on the page. Corrections are kept in deadlines.py.
"""
import re
import unicodedata
from calendar import monthrange
from datetime import date, datetime, timedelta
from functools import lru_cache

from rapidfuzz import fuzz

_DATE = r"(\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]{3,9},?\s+\d{4}|[A-Za-z]{3,9}\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}-\d{2}-\d{2})"
_FORMATS = ["%d %B %Y", "%d %b %Y", "%B %d %Y", "%b %d %Y", "%d-%m-%Y", "%Y-%m-%d"]       # Indian order: day first
_WORDS = {w: n for n, w in enumerate("one two three four five six seven eight nine ten eleven twelve".split(), 1)}
_WORDS |= {"fifteen": 15, "eighteen": 18, "twenty": 20, "twenty-four": 24, "thirty": 30, "thirty-six": 36, "forty-five": 45, "sixty": 60, "ninety": 90}
_COUNT = r"((?:[a-z]+(?:-[a-z]+)?\s*)?\(\d{1,3}\)|\d{1,3}|" + "|".join(sorted(_WORDS, key=len, reverse=True)) + r")"      # ninety (90), 90 or ninety


def read_date(text: str | None) -> date | None:
    text = re.sub(r"(?<=\d)(st|nd|rd|th)\b|,", "", text or "", flags=re.I)
    text = re.sub(r"(?<=\d)[/.](?=\d)", "-", " ".join(text.split()))
    for f in _FORMATS:
        try:
            return datetime.strptime(text, f).date()
        except ValueError:
            pass
    return None


def _count(text: str) -> int:
    digits = re.search(r"\d+", text)
    return int(digits.group()) if digits else _WORDS[text.strip().lower()]


def _one_line(text: str) -> str:
    """One line of plain letters. PDFs often store the "fi" in "five" as a single character, which no rule would match."""
    return " ".join(unicodedata.normalize("NFKC", text).split())


def _find(pattern: str, text: str):
    return re.search(pattern, text, re.I)


def _date_after(words: str, text: str) -> date | None:
    m = _find(rf"\b(?:{words})\b\s*(?:date)?\s*(?:is|on|from|as of|by|of)?\s*[:\-]?\s*(?:the\s+)?{_DATE}", text)
    return read_date(m.group(1)) if m else None


def add_months(d: date, n: int) -> date:
    y, m = divmod(d.year * 12 + d.month - 1 + n, 12)
    return date(y, m + 1, min(d.day, monthrange(y, m + 1)[1]))


# ---------- contracts ----------
SELLER = r"vendor|supplier|service provider|provider|seller|licensor|landlord|lessor|consultant|contractor"


@lru_cache(2000)                 # the same text always gives the same terms. Callers must not change the result.
def contract_terms(text: str) -> dict:
    """Everything the rules can find in a contract. A term that isn't there is None."""
    t = _one_line(text)
    out = dict.fromkeys(("vendor", "start", "end", "notice_days", "renews_months", "payment_days", "max_increase"))
    m = _find(rf"(?:\bbetween|\band)\s+((?:(?!\b(?:between|and)\b).){{3,90}}?)\s*\((?:the\s+|hereinafter\s+)*[\"“']?(?:{SELLER})\b", t)
    out["vendor"] = m.group(1).strip(" ,") if m else None
    out["start"] = _date_after("starts?|commences?|commencing|begins?|effective|dated", t)
    out["end"] = _date_after("ends?|ending|expires?|expiring|valid until|valid till|until|through", t)
    m = _find(rf"\b(?:continues?|remains?|valid|in force|term|period)\b[^.]{{0,60}}?\b(?:for|of)\s+(?:an?\s+)?(?:initial\s+)?(?:(?:period|term)\s+of\s+)?{_COUNT}\s*[- ]?(year|month)s?\b", t)
    if m and out["start"] and not out["end"]:
        out["end"] = add_months(out["start"], _count(m.group(1)) * (12 if m.group(2).lower() == "year" else 1)) - timedelta(days=1)
    for sentence in re.split(r"(?<=[.;])\s+", t):
        if _find(r"\bauto(?:matic\w*)?[\s-]*(?:be\s+)?renew|\brenew\w*\s+automatically|\bautomatically\b[^.]{0,30}\brenew", sentence):
            m = _find(rf"(?:successive|further|additional)\s+(?:periods?\s+of\s+)?{_COUNT}\s*[- ]?(year|month)", sentence)
            out["renews_months"] = _count(m.group(1)) * (12 if m.group(2).lower() == "year" else 1) if m else 12
            m = _find(rf"{_COUNT}\s*days?['’]?\s*(?:prior\s+|advance\s+)*(?:written\s+)?notice", sentence)
            out["notice_days"] = _count(m.group(1)) if m else None
            break
    m = _find(rf"\b(?:pay|paid|payment|payable)\b[^.]{{0,140}}?\bwithin\s+{_COUNT}\s*(?:calendar\s+|business\s+|working\s+)?days", t)
    out["payment_days"] = _count(m.group(1)) if m else None
    m = _find(r"\bincrease\b[^.]{0,80}?\b(?:up to|not exceed(?:ing)?|more than|maximum of|by)\b[^.%]{0,30}?(\d{1,3}(?:\.\d+)?)\s*(?:%|per\s?cent)", t)
    out["max_increase"] = float(m.group(1)) if m else None
    return out


def current_end(end: date | None, renews_months: int | None, today: date) -> date | None:
    """A contract that renews by itself has a new end date each time the old one passes."""
    if not end or not renews_months:
        return end
    n = 0
    while add_months(end, n * renews_months) < today:
        n += 1
    return add_months(end, n * renews_months)


PRICE = re.compile(r"(?P<what>[A-Za-z][^:₹\n]{2,90}?)\s*(?:[:\-–|]|\bat\b|\bis\b|\s)\s*(?:₹|\bRs\.?|\bINR)\s*(?P<price>\d[\d,]*(?:\.\d{1,2})?)", re.I)


def price_list(text: str) -> list[tuple[str, float]]:
    """Lines such as 'A4 paper, box of 5 reams: Rs 285'."""
    return [(m["what"].strip(), float(m["price"].replace(",", ""))) for line in unicodedata.normalize("NFKC", text).splitlines() for m in PRICE.finditer(line)]


# ---------- companies ----------
LEGAL = re.compile(r"\b(pvt|private|ltd|limited|llp|inc|co|company|corp|corporation|the|m/s)\b\.?", re.I)


@lru_cache(100_000)
def same_company(a: str | None, b: str | None) -> bool:
    """Kaveri Logistics and Kaveri Logistics Pvt. Ltd. are the same company."""
    a, b = (" ".join(re.sub(r"[^\w\s]", " ", LEGAL.sub(" ", x or "")).lower().split()) for x in (a, b))
    return bool(a and b) and fuzz.token_sort_ratio(a, b) >= 88


# ---------- invoices ----------
@lru_cache(5000)
def printed_due(text: str, invoice_date: date | None) -> date | None:
    """The due date the invoice itself gives, as a date or as a number of days."""
    t = _one_line(text)
    due = _date_after(r"due date|payment due|due on|due by|pay by|payable by|pay before|due", t)
    if due or not invoice_date:
        return due
    if _find(r"\b(?:due|payable|payment)\s+(?:up)?on\s+receipt\b", t):
        return invoice_date
    m = _find(rf"\bnet\s+(\d{{1,3}})\b", t) or _find(rf"\b(?:pay\w*|due|terms?)\b[^.]{{0,40}}?\b{_COUNT}\s*days\b", t)
    return invoice_date + timedelta(days=_count(m.group(1))) if m else None
