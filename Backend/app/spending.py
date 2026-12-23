"""Questions about numbers: "total spend with Sharma in Q3?"

A small model writing its own SQL makes confident mistakes. So it only fills in a short form (what is being asked).
Plain code finds the dates and the vendor, and writes the query. The screen shows how the question was understood.
"""
import re
import sqlite3
from calendar import monthrange
from datetime import date

from . import llm
from .search import words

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

MONTHS = "january february march april may june july august september october november december".split()


def find_period(question: str, today: date) -> tuple[date, date] | None:
    q = question.lower()
    y = re.search(r"\b(20\d\d)\b", q)
    year = int(y.group(1)) if y else today.year

    def months(y, first, last):
        return date(y, first, 1), date(y, last, monthrange(y, last)[1])
    if m := re.search(r"\bq([1-4])\b", q):
        n = int(m.group(1))
        return months(year, n * 3 - 2, n * 3)
    named = [i for i, name in enumerate(MONTHS, 1) if re.search(rf"\b({name}|{name[:3]})\b", q) and (i != 5 or re.search(r"\b(in|of|for|during|since|to|and) may\b", q))]
    if named:
        return months(year, min(named), max(named))
    if m := re.search(r"\b(this|last|previous) (month|quarter|year)\b", q):
        back, unit = m.group(1) != "this", m.group(2)
        if unit == "year":
            return months(today.year - back, 1, 12)
        size = 1 if unit == "month" else 3
        first = (today.month - 1) // size * size + 1 - back * size
        return months(today.year - (first < 1), (first - 1) % 12 + 1, (first - 1) % 12 + size)
    return months(year, 1, 12) if y else None


COMMON = {"pvt", "ltd", "limited", "private", "company", "co", "llp", "and", "india"}


def find_vendor(question: str, vendors: list[str]) -> str | None:
    """The vendor sharing the most name words with the question."""
    asked = set(words(question))
    score = {v: len(asked & (set(words(v)) - COMMON)) for v in vendors}
    best = max(score, key=score.get, default=None)
    return best if best and score[best] and list(score.values()).count(score[best]) == 1 else None


def private_copy(docs) -> sqlite3.Connection:
    """A throwaway in-memory database holding only the invoices this person may see."""
    con = sqlite3.connect(":memory:")
    con.execute("CREATE TABLE invoices(id, vendor, invoice_no, invoice_date, tax, total)")
    con.execute("CREATE TABLE items(invoice_id, product, quantity, amount)")
    for d in docs:
        i = d.invoice
        if i and d.status == "ready":            # unreviewed numbers don't count yet
            con.execute("INSERT INTO invoices VALUES (?,?,?,?,?,?)",
                        (i.id, i.vendor, i.invoice_no, i.invoice_date and i.invoice_date.isoformat(), i.tax, i.total))
            con.executemany("INSERT INTO items VALUES (?,?,?,?)", [(i.id, x["description"], x["qty"], x["amount"]) for x in i.items])
    return con


def build(form: dict, vendor, period) -> tuple[str, list, str]:
    """Form -> (SQL, values, the same thing in words)."""
    action, each = form["action"], form["for_each"]
    product = form["product"].strip()
    by_item = bool(product) or each == "product" or form["about"] == "product quantity"
    where, values, said = [], [], []
    if vendor:
        where.append("vendor = ?"), values.append(vendor), said.append(f"from {vendor}")
    if product:
        for w in words(product):
            where.append("product LIKE ?"), values.append(f"%{w.rstrip('s')}%")
        said.append(f"product containing “{product}”")
    if period:
        where.append("invoice_date BETWEEN ? AND ?"), values.extend(d.isoformat() for d in period)
        said.append(f"dated {period[0]:%d %b %Y} to {period[1]:%d %b %Y}")
    source = "invoices JOIN items ON items.invoice_id = invoices.id" if by_item else "invoices"
    cond = f" WHERE {' AND '.join(where)}" if where else ""
    if by_item:
        value, label, name = ("quantity", "quantity", "quantity") if form["about"] == "product quantity" else ("amount", "amount_before_tax", "amount before tax")
    else:
        value, label, name = ("tax", "total_tax", "GST") if form["about"] == "tax" else ("total", "total_amount", "invoice total, including tax")
    scope = ", ".join(said) or "all invoices"
    order = "ASC" if action == "smallest" else "DESC"

    if action in ("largest", "smallest", "list") and each == "nothing":
        columns = "vendor, invoice_no, invoice_date, " + (f"product, quantity, amount AS {label}" if by_item and value == "amount" else "product, quantity" if by_item else f"{value} AS {label}")
        limit = 100 if action == "list" else 1
        sql = f"SELECT {columns} FROM {source}{cond} ORDER BY {'invoice_date' if action == 'list' else value} {order} LIMIT {limit}"
        return sql, values, f"{'Invoices' if action == 'list' else action.capitalize() + ' by ' + name}; {scope}"

    key = {"vendor": "vendor", "month": "substr(invoice_date, 1, 7) AS month", "product": "product"}.get(each)
    maths = "AVG" if action == "average" else "SUM"
    count = "COUNT(DISTINCT invoices.id) AS invoices"
    shown = count if action == "count" and not by_item else f"{maths}({value}) AS {'average' if maths == 'AVG' else label}, {count}"
    sql = f"SELECT {key + ', ' if key else ''}{shown} FROM {source}{cond}"
    if key:
        group = key.split(" AS ")[-1]
        sort = group if each == "month" and action not in ("largest", "smallest") else f"{2} {order}"
        sql += f" GROUP BY {group} ORDER BY {sort} LIMIT {1 if action in ('largest', 'smallest') else 100}"
    what = {"count": "Number of invoices", "average": f"Average {name}"}.get(action, f"Sum of {name}")
    if key:
        what += f" for each {each}" + (f", {action} only" if action in ("largest", "smallest") else "")
    return sql, values, f"{what}; {scope}"


def answer(question, docs, trace) -> dict | None:
    con = private_copy(docs)
    vendors = [r[0] for r in con.execute("SELECT DISTINCT vendor FROM invoices WHERE vendor IS NOT NULL")]
    if not vendors:
        return None
    with trace.span("Understand the question", "llm") as info:
        form = llm.chat_json(PROMPT, f"Question: {question}", SCHEMA, 80)
        info.update(form)
    if re.search(r"\b(largest|biggest|highest|smallest|lowest)( single)? (invoice|bill)\b", question, re.I):
        form["for_each"] = "nothing"             # one invoice is meant, not a vendor's total
    vendor, period = find_vendor(question, vendors), find_period(question, date.today())
    if form["product"] and (not set(words(form["product"])) <= set(words(question)) | {w.rstrip("s") for w in words(question)}
                            or vendor and set(words(form["product"])) & set(words(vendor))):
        form["product"] = ""                     # not in the question, or really the vendor's name
    with trace.span("Run query") as info:
        sql, values, meaning = build(form, vendor, period)
        cur = con.execute(sql, values)
        columns, rows = [c[0] for c in cur.description], cur.fetchall()
        info["understood_as"], info["rows"] = meaning, len(rows)
    shown = sql
    for v in values:
        shown = shown.replace("?", "'" + str(v).replace("'", "''") + "'", 1)
    base = {"sources": [], "sql": shown}
    if not rows or rows[0][columns.index("invoices")] == 0 if "invoices" in columns else not rows:
        return {**base, "lines": [{"text": f"No saved invoices match. Understood as: {meaning}.", "cite": []}]}
    return {**base, "lines": [{"text": f"Understood as: {meaning}.", "cite": []}], "table": {"columns": columns, "rows": [list(r) for r in rows]}}
