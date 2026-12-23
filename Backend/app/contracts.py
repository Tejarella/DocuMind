"""Splits a contract into clauses, scores each for risk, and compares two versions."""
import re

from rapidfuzz import fuzz

# A clause starts on a line like "7.2 Payment terms" or "7. Payment".
START = re.compile(r"^\s*(\d{1,2}(?:\.\d{1,2}){1,3}|\d{1,2}\.)\s+(?=[A-Z(\"“])")


def split_clauses(pages: list[str]) -> list[dict]:
    clauses, current = [], {"number": "", "page": 1, "text": ""}
    for n, text in enumerate(pages, 1):
        for line in text.splitlines():
            m = START.match(line)
            if m:
                clauses.append(current)
                current = {"number": m.group(1).rstrip("."), "page": n, "text": line[m.end():].strip()}
            else:
                current["text"] = f"{current['text']} {line.strip()}".strip()
    clauses.append(current)
    return [c for c in clauses if c["text"]]


def _mutual(t):
    return re.search(r"\b(either party|both parties|each party)\b", t)


# (risk, title, test on the lower-case text, why it matters, what to ask for)
RULES = [
    ("high", "Automatic renewal",
     lambda t: re.search(r"(automatic\w*|auto)[\s-]*(be\s+)?renew|renew\w*\s+automatically", t),
     "The contract keeps renewing unless you give notice in time. Miss the date and you're committed again.",
     "Ask for a shorter notice period, or renewal only in writing."),
    ("high", "Unlimited liability",
     lambda t: re.search(r"liab|indemnif", t) and re.search(r"without (any )?limit|unlimited|no (cap|limit)|not be (limited|capped)", t),
     "There is no cap on what one side may have to pay.",
     "Ask for a cap, such as 12 months of fees, on both sides."),
    ("med", "Price increases",
     lambda t: re.search(r"(increase|revise|raise)\w*\s+(the\s+)?(fee|price|charge|rate)", t),
     "The other side can raise prices during the contract.",
     "Limit increases to a fixed percentage or inflation."),
    ("med", "One-sided termination",
     lambda t: re.search(r"terminat\w+", t) and re.search(r"convenience|without (cause|reason)|any reason", t) and not _mutual(t),
     "Only one side can end the contract without giving a reason.",
     "Make this right mutual."),
    ("med", "Penalty or late interest",
     lambda t: re.search(r"penalt|liquidated damages|interest (at|of)", t),
     "Being late costs extra money.",
     "Check that the rate is reasonable and starts only after a reminder."),
    ("med", "Exclusivity or non-compete",
     lambda t: re.search(r"exclusiv(e|ely|ity)\b(?!\s+jurisdiction)|non-compet", t),
     "You may not be free to use other suppliers.",
     "Remove it, or limit its scope and duration."),
    ("low", "Governing law",
     lambda t: re.search(r"governed by|jurisdiction", t),
     "Says which law and which courts apply.",
     "Usually standard. Check that the court's city works for you."),
]


def assess(text: str) -> dict:
    low = " ".join(text.lower().split())
    for risk, title, test, why, fix in RULES:
        if test(low):
            return {"risk": risk, "title": title, "why": why, "fix": fix}
    return {"risk": "", "title": "", "why": "", "fix": ""}


def compare(old: list, new: list) -> list[dict]:
    """Pair up clauses by similar wording and report what changed. Exact: no language model involved."""
    left, changes = list(old), []
    for c in new:
        def closeness(o):
            return fuzz.token_sort_ratio(o.text, c.text) + (15 if o.number and o.number == c.number else 0)
        match = max(left, key=closeness, default=None)
        if match is None or closeness(match) < 60:
            changes.append({"change": "Added", "old": None, "new": c})
            continue
        left.remove(match)
        if " ".join(match.text.split()) != " ".join(c.text.split()):
            changes.append({"change": "Changed", "old": match, "new": c})
    return changes + [{"change": "Removed", "old": o, "new": None} for o in left]
