"""Questions about numbers: "total spend with Sharma in Q3?"

A small model writing its own SQL makes confident mistakes, so it never does. A question becomes a Query: a short form
that says what is being asked. Fixed rules fill it in when the wording is clear, which is instant. Only unusual wording
goes to the language model, which fills in the same form. Plain code then writes the SQL.
"""
import re
import sqlite3
from calendar import monthrange
from collections.abc import Callable
from dataclasses import asdict, dataclass, replace
from datetime import date, timedelta

from . import llm
from .lookup import close, shared
from .search import words
from .wording import day, join, number, period, plural, rupees


@dataclass
class Query:
    action: str = "total"               # total, count, average, largest, smallest, list
    about: str = "invoice amount"       # or tax, or product quantity
    each: str = ""                      # vendor, month or product: one result for each
    product: str = ""
    vendor: str | None = None
    start: date | None = None
    end: date | None = None
    over: float | None = None           # only invoices above this total
    under: float | None = None
    newest: int = 0                     # only the latest few

    def saved(self) -> dict:
        """As kept with the answer, so the next question can follow on from it."""
        return {**asdict(self), "start": self.start and self.start.isoformat(), "end": self.end and self.end.isoformat()}

    @classmethod
    def load(cls, saved: dict) -> "Query":
        return cls(**{**saved, "start": saved["start"] and date.fromisoformat(saved["start"]), "end": saved["end"] and date.fromisoformat(saved["end"])})

    @property
    def by_item(self) -> bool:
        return bool(self.product) or self.each == "product" or self.about == "product quantity"


# ---------- reading the question with fixed rules ----------
MONTHS = "january february march april may june july august september october november december".split()


def _months_back(d: date, n: int) -> date:
    y, m = divmod(d.year * 12 + d.month - 1 - n, 12)
    return date(y, m + 1, min(d.day, monthrange(y, m + 1)[1]))


def find_period(question: str, today: date) -> tuple[date, date] | None:
    q = question.lower()
    y = re.search(r"\b(20\d\d)\b", q)
    year = int(y.group(1)) if y else today.year

    def months(y, first, last):
        return date(y, first, 1), date(y, last, monthrange(y, last)[1])
    if m := re.search(r"\b(?:fy|financial year|fiscal year) ?(20)?(\d\d)(?: ?[-/] ?(?:20)?(\d\d))?\b", q):       # FY 2025-26, or FY26 for the year ending in 2026
        first = 2000 + int(m.group(2)) - (0 if m.group(3) else 1)
        return date(first, 4, 1), date(first + 1, 3, 31)
    if m := re.search(r"\b(this|current|last|previous) (?:financial|fiscal) year\b", q):
        first = today.year - (today.month < 4) - (m.group(1) in ("last", "previous"))
        return date(first, 4, 1), date(first + 1, 3, 31)
    if quarters := [int(n) for n in re.findall(r"\bq([1-4])\b", q)]:
        return months(year, min(quarters) * 3 - 2, max(quarters) * 3)
    named = [i for i, name in enumerate(MONTHS, 1) if re.search(rf"\b({name}|{name[:3]})\b", q)
             and (i != 5 or re.search(r"\b(in|of|for|during|since|to|and|by|from) may\b|^may\b", q))]
    if named:
        start, end = months(year, min(named), max(named))
        return (start, max(today, end)) if re.search(r"\bsince\b", q) else (start, end)
    if m := re.search(r"\b(?:last|past|previous) (\d{1,3}) (day|week|month)s?\b", q):
        n, unit = int(m.group(1)), m.group(2)
        return (_months_back(today, n) if unit == "month" else today - timedelta(days=n * (7 if unit == "week" else 1))), today
    if m := re.search(r"\b(this|current|last|previous) (week|month|quarter|year)\b", q):
        back, unit = m.group(1) in ("last", "previous"), m.group(2)
        if unit == "week":
            monday = today - timedelta(days=today.weekday() + 7 * back)
            return monday, monday + timedelta(days=6)
        if unit == "year":
            return months(today.year - back, 1, 12)
        size = 1 if unit == "month" else 3
        first = (today.month - 1) // size * size + 1 - back * size
        return months(today.year - (first < 1), (first - 1) % 12 + 1, (first - 1) % 12 + size)
    if re.search(r"\btoday\b", q):
        return today, today
    return months(year, 1, 12) if y else None


COMMON = {"pvt", "ltd", "limited", "private", "company", "co", "llp", "and", "india"}


def find_vendor(question: str, vendors: list[str]) -> str | None:
    """The vendor sharing the most name words with the question."""
    asked = set(words(question))
    score = {v: shared(asked, set(words(v)) - COMMON) for v in vendors}
    best = max(score, key=score.get, default=None)
    return best if best and score[best] and list(score.values()).count(score[best]) == 1 else None


UNITS = {"k": 1e3, "thousand": 1e3, "l": 1e5, "lakh": 1e5, "cr": 1e7, "crore": 1e7}


def find_amount(question: str) -> tuple[float | None, float | None]:
    """("above 40,000") -> (40000, None). ("under 2 lakh") -> (None, 200000)."""
    over = under = None
    for word, n, unit in re.findall(r"\b(over|above|more than|greater than|exceeding|under|below|less than) (?:rs\.? ?|inr ?|₹ ?)?(\d[\d,]*(?:\.\d+)?)(?!\d)"
                                    r"(?! ?(?:invoices|bills|items|units|vendors|days|weeks|months|years|times)\b)(?: ?(k|thousand|lakh|l|crore|cr)s?\b)?", question.lower()):
        value = float(n.replace(",", "")) * UNITS.get(unit, 1)
        if word in ("under", "below", "less than"):
            under = value
        else:
            over = value
    return over, under


EACH = [("month", r"\b(by|per|each|every|which|what|for each) months?\b|\bmonth(ly|[- ]?wise|[- ](by|on|over)[- ]month)\b|\bover time\b|\btrends?\b"),
        ("vendor", r"\b(by|per|each|every|which|what|for each|top( \d+)?|across) (the )?(vendors?|suppliers?|compan(y|ies))\b|\bvendor[- ]?wise\b|\bwho (did|do|have) we (spend|pay)|\b(vendors|suppliers)\b"),
        ("product", r"\b(by|per|each|every|which|what|for each|top( \d+)?) (the )?(products?|items?)\b|\bproduct[- ]?wise\b|\b(products|items)\b")]
ACTIONS = [("count", r"\bhow many (\w+ )?(invoices?|bills?|vendors|suppliers)\b|\bnumber of (invoices?|bills?)\b|\bcount\b"), ("average", r"\b(average|mean)\b"),
           ("largest", r"\b(largest|biggest|highest|most|maximum|top)\b"), ("smallest", r"\b(smallest|lowest|least|minimum|cheapest)\b"),
           ("total", r"\b(total|sum|how much|spend|spent|spending|cost|costs)\b"),
           ("list", r"\b(list|show|find|see|view|open|give|which|what|all|any|latest|newest|recent)\b.*\b(invoices?|bills?)\b")]
# Words the rules above understand. If a question has any other word, such as a product, the rules may have missed something.
KNOWN = set("""total sum number count average mean largest biggest highest most maximum top smallest lowest least minimum cheapest list show find see view open all any
every each per spend spent spending cost costs paid pay payment payments billed bill bills invoice invoices invoiced invoicing vendor vendors supplier suppliers company
companies month months monthly year years quarter quarters quarterly week weeks weekly days day product products item items wise gst tax taxes amount amounts value figure
money rupees rs inr overall altogether together far so between during since until time trend trends purchase purchases purchased buy bought order ordered please give
break down breakdown split chart graph compare compared come came sent send received receive got go went latest newest recent last this current previous past today above
below under over more less than greater exceeding vs versus and lakh lakhs crore crores thousand financial fiscal ok okay now only just also then same but instead them they those
these it its one ones up add adds across single ever us show unit units quantity piece pieces""".split()) | {m for name in MONTHS for m in (name, name[:3])}


def find_product(asked: list[str], products: list[str]) -> str:
    """The product on our invoices that has all these words, written the way the invoice does: "tonner cartridges" is "toner cartridge"."""
    for p in products:
        found = [next((w for w in words(p) if close(a.rstrip("s"), w.rstrip("s"))), None) for a in asked]
        if all(found):
            return " ".join(found)
    return ""


def parse(question: str, vendors: list[str], today: date, products: list[str] = ()) -> tuple[dict, list[str]]:
    """What the rules can read in a question, and the words they can't."""
    q = question.lower()
    found = {}
    if each := next((name for name, pattern in EACH if re.search(pattern, q)), None):
        found["each"] = each
    if action := next((name for name, pattern in ACTIONS if re.search(pattern, q)), None):
        found["action"] = action
    if re.search(r"\b(gst|tax|taxes)\b", q) and not re.search(r"\b(including|with|incl) (gst|tax)\b", q):
        found["about"] = "tax"
    asked = set(words(question))
    named = [v for v in vendors if shared(asked, set(words(v)) - COMMON)]
    if vendor := find_vendor(question, vendors):
        found["vendor"] = vendor
    elif named:                                       # two vendors, or a name that fits several: show them side by side
        found["each"] = "vendor"
    if when := find_period(question, today):
        found["start"], found["end"] = when
        if re.search(r"\b(compare|vs|versus)\b", q) and "each" not in found:       # "compare Q2 and Q3"
            found["each"] = "month"
    found |= {k: v for k, v in zip(("over", "under"), find_amount(question)) if v is not None}
    if m := re.search(r"\b(?:latest|newest|most recent|last) (?:(\d{1,2}) )?(invoice|bill)(s?)\b", q):
        found["action"], found["newest"] = "list", int(m.group(1) or (5 if m.group(3) else 1))
    if re.search(r"\b(largest|biggest|highest|smallest|lowest)( single)? (invoice|bill)\b", q):
        found.pop("each", None)                      # one invoice is meant, not a vendor's total
    if not {"action", "each"} & found.keys() and re.search(r"\b(invoices|bills)\b", q):
        found["action"] = "list"                     # "invoices above 40,000"
    numbers = {"start", "over", "under", "newest"} & found.keys() or "top" in q
    name = {w for v in named for w in words(v)}
    unread = [w for w in words(question) if w not in KNOWN and not any(close(w, n) for n in name)
              and not (numbers and re.fullmatch(r"\d+(st|nd|rd|th)?|q[1-4]|fy\d*|k|l|cr", w))]
    if unread and found.get("action") in (None, "total") and (product := find_product(unread, products)):
        found, unread = {**found, "product": product, "action": "total"}, []
        if re.search(r"\bhow many\b|\bquantity\b|\bunits\b", q):
            found["about"] = "product quantity"
    return found, unread


def is_question_about_money(question: str) -> bool:
    q = question.lower()
    if re.search(r"\b(how many days|within how|deadlines?|due dates?|terms?|interest|late fees?|penalt(y|ies)|clauses?|contracts?|agreements?|polic(y|ies))\b", q):
        return False                                 # that is in the text of a contract or policy, not in the invoices
    maths = re.search(r"\b(total|sum|how much|how many|average|count|highest|largest|biggest|lowest|smallest|most|least|top \d+|list|show|find|see|view|open|all|any|which"
                      r"|latest|newest|last|recent|compare|by|per|over|above|under|below|trend|monthly)\b", q)
    records = re.search(r"\b(spend|spent|spending|invoices?|invoiced|vendors?|suppliers?|billed|bills?|purchases?|purchased|buy|bought|ordered|gst)\b", q)
    either = re.search(r"\b(how much|total|sum)\b.*\b(paid|pay|tax)\b|\bwho (did|do|have) we pay\b", q)
    return bool(maths and records or either)


# ---------- unusual wording: the language model fills in the form ----------
SCHEMA = {
    "type": "object",
    "properties": {
        "action": {"type": "string", "enum": ["total", "count", "average", "largest", "smallest", "list"]},
        "about": {"type": "string", "enum": ["invoice amount", "tax", "product quantity"]},
        "for_each": {"type": "string", "enum": ["nothing", "vendor", "month", "product"]},
        "product": {"type": "string"},
    },
    "required": ["action", "about", "for_each", "product"],
}
PROMPT = """You sort questions about a company's invoices by filling in a form.
- action: total (sum), count (how many invoices), average, largest, smallest, or list.
- about: "invoice amount" for spending or invoices, "tax" for GST, "product quantity" for how many units of a product were bought.
- for_each: vendor, month or product if the question compares them ("which vendor", "per month"). Otherwise nothing.
- product: the product name if one is mentioned, otherwise empty. A company name is not a product.

Examples:
Total spend with ABC Traders in Q2? {"action":"total","about":"invoice amount","for_each":"nothing","product":""}
How many invoices came from ABC Traders? {"action":"count","about":"invoice amount","for_each":"nothing","product":""}
Which vendor did we spend the most with? {"action":"largest","about":"invoice amount","for_each":"vendor","product":""}
What was our biggest invoice in May? {"action":"largest","about":"invoice amount","for_each":"nothing","product":""}
Who sent the smallest invoice? {"action":"smallest","about":"invoice amount","for_each":"nothing","product":""}
How many printers did we buy? {"action":"total","about":"product quantity","for_each":"nothing","product":"printer"}
Spending per month this year? {"action":"total","about":"invoice amount","for_each":"month","product":""}"""


def ask_model(question: str, found: dict, unread: list[str]) -> dict:
    """The model decides what is asked. Dates, vendor and limits still come from the rules."""
    form = llm.chat_json(PROMPT, f"Question: {question}", SCHEMA, 80)
    each = "" if form["for_each"] == "nothing" else form["for_each"]
    if re.search(r"\b(largest|biggest|highest|smallest|lowest)( single)? (invoice|bill)\b", question, re.I):
        each = ""
    product, asked = form["product"].strip(), set(words(question))
    vendor = set(words(found.get("vendor") or ""))
    # The product must be in the question, and must not really be the vendor's name.
    if not set(words(product)) <= asked | {w.rstrip("s") for w in asked} or set(words(product)) & vendor:
        product = " ".join(unread) if form["about"] == "product quantity" else ""        # better "no invoices for that" than an answer about everything
    keep = {k: v for k, v in found.items() if k not in ("action", "each", "about")}
    return {"action": form["action"], "about": form["about"], "each": each, "product": product, **keep}


# ---------- the database question ----------
def private_copy(docs) -> sqlite3.Connection:
    """A throwaway in-memory database, so a question can never touch the real one."""
    con = sqlite3.connect(":memory:")
    con.execute("CREATE TABLE invoices(id, doc_id, vendor, invoice_no, invoice_date, tax, total)")
    con.execute("CREATE TABLE items(invoice_id, product, quantity, amount)")
    for d in docs:
        i = d.invoice
        if i and d.status == "ready":            # unreviewed numbers don't count yet
            con.execute("INSERT INTO invoices VALUES (?,?,?,?,?,?,?)",
                        (i.id, d.id, i.vendor, i.invoice_no, i.invoice_date and i.invoice_date.isoformat(), i.tax, i.total))
            con.executemany("INSERT INTO items VALUES (?,?,?,?)", [(i.id, x["description"], x["qty"], x["amount"]) for x in i.items])
    return con


def _filters(q: Query) -> tuple[str, list, str]:
    """(the FROM and WHERE part, its values, the same in words)"""
    where, values, said = [], [], []
    if q.vendor:
        where.append("vendor = ?"), values.append(q.vendor), said.append(f"from {q.vendor}")
    if q.product:
        for w in words(q.product):
            where.append("product LIKE ?"), values.append(f"%{w.rstrip('s')}%")
        said.append(f"product containing “{q.product}”")
    if q.start and q.end:
        where.append("invoice_date BETWEEN ? AND ?"), values.extend([q.start.isoformat(), q.end.isoformat()])
        said.append(f"dated {day(q.start)} to {day(q.end)}")
    if q.over is not None:
        where.append("total > ?"), values.append(q.over), said.append(f"above {rupees(q.over)}")
    if q.under is not None:
        where.append("total < ?"), values.append(q.under), said.append(f"below {rupees(q.under)}")
    source = "invoices JOIN items ON items.invoice_id = invoices.id" if q.by_item else "invoices"
    return source + (f" WHERE {' AND '.join(where)}" if where else ""), values, ", ".join(said) or "all invoices"


def build(q: Query) -> tuple[str, list, str]:
    """Query -> (SQL, values, the same thing in words)."""
    source, values, scope = _filters(q)
    if q.by_item:
        value, label, name = ("quantity", "quantity", "quantity") if q.about == "product quantity" else ("amount", "amount_before_tax", "amount before tax")
    else:
        value, label, name = ("tax", "total_tax", "GST") if q.about == "tax" else ("total", "total_amount", "invoice total, including tax")
    order = "ASC" if q.action == "smallest" else "DESC"

    if q.action in ("largest", "smallest", "list") and not q.each:
        columns = "doc_id, vendor, invoice_no, invoice_date, " + (f"product, quantity, amount AS {label}" if q.by_item and value == "amount" else "product, quantity" if q.by_item else f"{value} AS {label}")
        limit = (q.newest or 100) if q.action == "list" else 1
        sql = f"SELECT {columns} FROM {source} ORDER BY {'invoice_date' if q.action == 'list' else value} {order} LIMIT {limit}"
        what = (f"Latest {plural(q.newest, 'invoice')}" if q.newest else "Invoices") if q.action == "list" else f"{q.action.capitalize()} by {name}"
        return sql, values, f"{what}; {scope}"

    key = {"vendor": "vendor", "month": "substr(invoice_date, 1, 7) AS month", "product": "product"}.get(q.each)
    maths = "AVG" if q.action == "average" else "SUM"
    count = "COUNT(DISTINCT invoices.id) AS invoices"
    shown = count if q.action == "count" and not q.by_item else f"{maths}({value}) AS {'average' if maths == 'AVG' else label}, {count}"
    sql = f"SELECT {key + ', ' if key else ''}{shown} FROM {source}"
    if key:
        group = key.split(" AS ")[-1]
        sql += f" GROUP BY {group} ORDER BY {group if q.each == 'month' else f'2 {order}'} LIMIT 100"
    what = {"count": "Number of invoices", "average": f"Average {name}"}.get(q.action, f"Sum of {name}")
    return sql, values, f"{what}{f' for each {q.each}' if key else ''}; {scope}"


def _with_values(sql: str, values: list) -> str:
    for v in values:
        sql = sql.replace("?", str(v) if isinstance(v, float) else "'" + str(v).replace("'", "''") + "'", 1)
    return sql


# ---------- what the page shows ----------
def unit(q: Query) -> str:
    """money, invoices or units: how to write the values."""
    return "invoices" if q.action == "count" and not q.by_item else "units" if q.about == "product quantity" else "money"


def write(value: float, u: str) -> str:
    return rupees(value) if u == "money" else plural(value, "invoice") if u == "invoices" else plural(value, "unit")


def chart(con: sqlite3.Connection, q: Query) -> dict:
    """One bar for each vendor, month or product. The page can ask again with other settings, without the assistant."""
    sql, values, _ = build(q)
    rows = con.execute(sql, values).fetchall()
    points = [{"label": r[0] or "Unknown", "value": round(r[1] or 0, 2), "invoices": r[-1]} for r in rows if r[0] or q.each != "month"]
    if q.each == "month" and points:                 # months without invoices belong on the axis too
        by_label, (y, m) = {p["label"]: p for p in points}, map(int, points[0]["label"].split("-"))
        points, last = [], points[-1]["label"]
        while (label := f"{y}-{m:02}") <= last:
            points.append(by_label.get(label) or {"label": label, "value": 0, "invoices": 0})
            y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return {"type": "chart", "by": q.each, "unit": unit(q), "about": q.about, "action": q.action, "vendor": q.vendor, "product": q.product,
            "start": q.start and q.start.isoformat(), "end": q.end and q.end.isoformat(), "points": points}


def _month(label: str) -> str:
    return f"{date.fromisoformat(label + '-01'):%B %Y}"


def _describe_chart(q: Query, points: list[dict], tail: str) -> str:
    u = unit(q)
    total, best = sum(p["value"] for p in points), (min if q.action == "smallest" else max)(points, key=lambda p: p["value"])
    name, amount = _month(best["label"]) if q.each == "month" else best["label"], write(best["value"], u)
    if len(points) == 1:
        return f"All of it is {'in' if q.each == 'month' else 'from' if q.each == 'vendor' else 'for'} {name}: {amount}{tail}."
    if q.action == "average":
        return f"{name} has the highest average invoice{tail}: {amount}."
    if q.each == "month":
        return f"The {'lowest' if q.action == 'smallest' else 'highest'} month is {name}, with {amount}. All {len(points)} months together come to {write(total, u)}{tail}."
    return f"{name} comes {'last' if q.action == 'smallest' else 'first'} with {amount}, out of {write(total, u)} across {len(points)} {q.each}s{tail}."


def _tail(q: Query, who="with") -> str:
    """Repeats the limits of the question, such as " with Sharma in Q3 2026"."""
    return "".join([f" {who} {q.vendor}" if q.vendor and who else "", f" on invoices above {rupees(q.over)}" if q.over is not None else "",
                    f" on invoices below {rupees(q.under)}" if q.under is not None else "", f" {period(q.start, q.end)}" if q.start and q.end else ""])


def _describe_figure(q: Query, value: float, n: int) -> str:
    on = f"across {plural(n, 'invoice')}"
    what = f" on {q.product}" if q.product else ""
    if q.about == "product quantity":
        of = f" of {q.product}" if q.product else ""
        return f"You bought {write(value, 'units')}{of}{_tail(q, 'from')}, {on}."
    if q.action == "average":
        return f"The average invoice{what}{_tail(q, 'from')} is {rupees(value)}, {on}."
    if q.by_item:
        return f"You spent {rupees(value)} before tax{what}{_tail(q)}, {on}."
    if q.about == "tax":
        return f"The GST{_tail(q)} comes to {rupees(value)}, {on}."
    return f"You spent {rupees(value)}{_tail(q)}, {on}."


def _next(q: Query) -> list[str]:
    """Follow-up questions that make sense after this answer."""
    who = f" from {q.vendor}" if q.vendor else ""
    options = [(q.each != "month", "Show it by month"), (q.each != "vendor" and not q.vendor, "Show it by vendor"),
               (q.action != "list", f"List the invoices{who}"), (q.action != "largest", f"What is the largest invoice{who}?")]
    return [text for fits, text in options if fits][:3]


def from_rules(question: str, vendors: list[str], before: dict | None, today: date, products: list[str] = ()) -> Query | None:
    """The Query, if fixed rules can read all of the question. `before` is the Query of the previous answer."""
    found, unread = parse(question, vendors, today, products)
    follows = before and (re.match(r"\s*(and|also|now|only|just|then|same|what about|how about|ok|okay|but|show (it|them|this|that))\b", question, re.I) or not is_question_about_money(question))
    if unread or not found or not (follows or "action" in found or "each" in found):
        return None
    if not follows:
        return Query(**found)
    if "each" in found and "action" not in found and before["action"] in ("list", "largest", "smallest"):
        found["action"] = "total"
    if found.get("action") in ("list", "largest", "smallest") and "each" not in found:
        found["each"] = ""
    if "action" in found and found["action"] != "list":
        found.setdefault("newest", 0)
    return replace(Query.load(before), **found)


def answer(question: str, docs, trace, before: dict | None = None) -> dict:
    con = private_copy(docs)
    vendors = [r[0] for r in con.execute("SELECT DISTINCT vendor FROM invoices WHERE vendor IS NOT NULL")]
    if not vendors:
        waiting = any(d.kind == "invoice" for d in docs)
        text = "Your invoices still need checking, so there is nothing to add up yet." if waiting else "There are no invoices yet. Add one and I can answer this."
        return {"lines": [{"text": text, "cite": []}], "widgets": [{"type": "attention"} if waiting else {"type": "upload"}]}
    with trace.span("Understand the question") as info:
        products = [r[0] for r in con.execute("SELECT DISTINCT product FROM items")]
        q = from_rules(question, vendors, before, date.today(), products)
        info["read_by"] = "fixed rules" if q else "language model"
    if not q:
        with trace.span("Ask the language model what is meant", "llm") as info:
            q = Query(**ask_model(question, *parse(question, vendors, date.today())))
            info["form"] = {k: v for k, v in q.saved().items() if v}
    with trace.span("Look up the numbers") as info:
        sql, values, meaning = build(q)
        cur = con.execute(sql, values)
        columns, rows = [c[0] for c in cur.description], cur.fetchall()
        source, limits, _ = _filters(q)
        used = [r[0] for r in con.execute(f"SELECT DISTINCT doc_id FROM {source} ORDER BY invoice_date DESC", limits)]
        info["understood_as"], info["invoices"] = meaning, len(used)
    return {**_present(con, q, columns, rows, used), "understood": meaning, "sql": _with_values(sql, values), "query": q.saved(),
            **_not_counted(q, docs)}


def _not_counted(q: Query, docs) -> dict:
    """Says so when an invoice that would belong here is still waiting for someone to check it."""
    n = sum(1 for d in docs if d.invoice and d.status == "in_review" and (not q.vendor or d.invoice.vendor == q.vendor)
            and not (q.start and d.invoice.invoice_date and not q.start <= d.invoice.invoice_date <= q.end))
    if not n:
        return {}
    return {"note": "1 invoice still needs checking, so it isn't counted." if n == 1 else f"{n} invoices still need checking, so they aren't counted."}


def _present(con, q: Query, columns: list[str], rows: list[tuple], used: list[int]) -> dict:
    """The answer in a sentence, with the widget that fits it."""
    def say(text, *widgets):
        return {"lines": [{"text": text, "cite": []}], "widgets": list(widgets), "next": _next(q)}
    if not used:
        limits = join([x for x in (q.vendor and f"from {q.vendor}", q.product and f"for “{q.product}”", q.start and period(q.start, q.end),
                                   q.over is not None and f"above {rupees(q.over)}", q.under is not None and f"below {rupees(q.under)}") if x])
        return {**say(f"I found no saved invoices{' ' + limits if limits else ''}."), "next": ["Show spend by vendor", "Show spend by month"]}
    if q.each:
        widget = chart(con, q)
        if not widget["points"]:
            return say("These invoices have no dates, so I can't split them by month.", {"type": "invoices", "doc_ids": used[:50]})
        return say(_describe_chart(q, widget["points"], _tail(q)), widget)

    first = dict(zip(columns, rows[0]))
    which = (first.get("invoice_no") or "one without a number") + (f" from {first['vendor']}" if "vendor" in first and not q.vendor else "")
    if q.action == "list":
        listed = list(dict.fromkeys(r[0] for r in rows))
        total = con.execute(f"SELECT SUM(total) FROM invoices WHERE doc_id IN ({','.join('?' * len(listed))})", listed).fetchone()[0] or 0
        many, tail = plural(len(listed), "invoice"), _tail(q, "from")
        if len(listed) == 1:
            text = f"The latest invoice{tail} is {which}." if q.newest else f"There is one invoice{tail}: {which}."
        else:
            text = f"The latest {many}{tail} come to {rupees(total)} together." if q.newest else f"There are {many}{tail}. Together they come to {rupees(total)}."
        return say(text, {"type": "invoices", "doc_ids": listed})
    if q.action in ("largest", "smallest"):
        amount = write(rows[0][-1] or 0, unit(q))
        return say(f"The {q.action} invoice{_tail(q, 'from')} is {which}, for {amount}.", {"type": "invoices", "doc_ids": [first["doc_id"]]})
    if q.action == "count" and not q.by_item:
        n = rows[0][0]
        return say(f"There {'is' if n == 1 else 'are'} {plural(n, 'invoice')}{_tail(q, 'from')}.",
                   {"type": "figure", "label": "Invoices", "value": n, "unit": "invoices", "doc_ids": used[:100]})
    value, n = rows[0][0] or 0, rows[0][-1]
    label = "Average invoice" if q.action == "average" else "GST" if q.about == "tax" else "Units bought" if q.about == "product quantity" \
        else "Spent before tax" if q.by_item else "Total spend"
    return say(_describe_figure(q, value, n), {"type": "figure", "label": label, "value": round(value, 2), "unit": unit(q), "doc_ids": used[:100]})


MEASURES = {                                         # what a chart can show -> (action, about)
    "amount": ("total", "invoice amount"), "tax": ("total", "tax"), "invoices": ("count", "invoice amount"),
    "average": ("average", "invoice amount"), "quantity": ("total", "product quantity"),
}


def spend(docs, by: str, measure: str = "amount", vendor: str | None = None, start: date | None = None, end: date | None = None, product: str = "") -> dict:
    """The chart behind the page's own controls and the Home page. No question, no language model."""
    action, about = MEASURES[measure]
    return chart(private_copy(docs), Query(action=action, about=about, each=by, vendor=vendor, start=start, end=end, product=product))
