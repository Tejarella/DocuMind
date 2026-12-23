"""Numbers, dates and lists, written the way they are read in India."""
import re
from calendar import monthrange
from datetime import date


def rupees(n: float) -> str:
    """₹1,23,456 or ₹1,23,456.50"""
    whole, part = f"{abs(n):.2f}".split(".")
    head, tail = whole[:-3], whole[-3:]
    head = re.sub(r"(?<=\d)(?=(\d\d)+$)", ",", head)
    return f"{'-' if n < 0 else ''}₹{head + ',' if head else ''}{tail}{'' if part == '00' else '.' + part}"


def number(n: float) -> str:
    return f"{n:,.0f}" if n == int(n) else f"{n:,.2f}"


def plural(n: int, one: str, many: str | None = None) -> str:
    return f"{number(n)} {one if n == 1 else many or one + 's'}"


def join(items: list[str]) -> str:
    return items[0] if len(items) == 1 else f"{', '.join(items[:-1])} and {items[-1]}" if items else ""


def day(d: date) -> str:
    return f"{d.day} {d:%b %Y}"


def period(start: date, end: date) -> str:
    """in August 2026; in Q3 2026 (July to September); in 2026; from 5 Jul 2026 to 2 Aug 2026"""
    whole = start.day == 1 and end.day == monthrange(end.year, end.month)[1]
    months = (end.year - start.year) * 12 + end.month - start.month + 1
    if whole and months == 1:
        return f"in {start:%B %Y}"
    if whole and months == 3 and start.month % 3 == 1:
        return f"in Q{start.month // 3 + 1} {start.year} ({start:%B} to {end:%B})"
    if whole and months == 12 and start.month == 1:
        return f"in {start.year}"
    if whole and months == 12 and start.month == 4:
        return f"in the financial year {start.year}-{end:%y}"
    return f"on {day(start)}" if start == end else f"from {day(start)} to {day(end)}"
