"""Tracing: records each step of a request, how long it took and what it decided.

The same idea as Arize Phoenix, small enough to read in one minute:
    trace = Trace("question", "What are the payment terms?")
    with trace.span("Search", "search") as info:
        info["candidates"] = 20
"""
import time
from contextlib import contextmanager

from .db import Session, TraceRow


class Trace:
    def __init__(self, kind, title, user_id=None):
        self.kind, self.title, self.user_id = kind, title, user_id
        self.start, self.spans, self.outcome = time.perf_counter(), [], "ok"

    def _now(self):
        return int((time.perf_counter() - self.start) * 1000)

    @contextmanager
    def span(self, name, kind="other"):          # kinds: guard, search, llm, other
        info, begin = {}, self._now()
        try:
            yield info
        except Exception as e:
            info["error"] = type(e).__name__
            raise
        finally:
            self.spans.append({"name": name, "kind": kind, "start": begin,
                               "ms": self._now() - begin, "info": info})

    def save(self) -> int:
        with Session() as s:
            row = TraceRow(kind=self.kind, title=self.title[:300], outcome=self.outcome,
                           total_ms=self._now(), spans=self.spans, user_id=self.user_id)
            s.add(row)
            s.commit()
            return row.id
