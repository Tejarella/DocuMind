"""Finds personal data and replaces it with a label before anything is stored or searched."""
import re

PATTERNS = [
    # A long number only counts as a bank account when words like "A/C" come before it.
    ("BANK_ACCOUNT", re.compile(r"((?:a/c|acct|account)\s*(?:no|number|num)?\.?\s*[:\-]?\s*)(\d[\d ]{7,20}\d)", re.I)),
    ("AADHAAR", re.compile(r"()(?<!\d)([2-9]\d{3}[ -]?\d{4}[ -]?\d{4})(?!\d)")),
    ("PAN", re.compile(r"()\b([A-Z]{5}\d{4}[A-Z])\b")),
    ("PHONE", re.compile(r"()(?<![\d/-])((?:\+91[ -]?|0)?[6-9]\d{4}[ -]?\d{5})(?!\d)")),
    ("EMAIL", re.compile(r"()\b([\w.+-]+@[\w-]+\.[\w.-]+\w)\b")),
]


def mask(text: str) -> tuple[str, dict[str, int]]:
    """Returns the safe text and how many of each kind were hidden."""
    counts = {}
    for label, pattern in PATTERNS:
        text, n = pattern.subn(lambda m: f"{m.group(1)}<{label}>", text)
        if n:
            counts[label] = n
    return text, counts


def bank_account(text: str) -> str | None:
    m = PATTERNS[0][1].search(text)
    return re.sub(r"\D", "", m.group(2)) if m else None


def leaks(text: str) -> bool:
    return bool(mask(text)[1])
