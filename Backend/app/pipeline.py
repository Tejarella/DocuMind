"""What happens to a file after upload. One background worker takes jobs from a queue."""
import hashlib
import hmac
import logging
import queue
import threading
import time
from pathlib import Path

from sqlalchemy import select

from . import anomalies, contract_check, contracts, extraction, history, llm, pii, reading, search, storage
from .classify import classify
from .config import DEFAULT_REVIEW_THRESHOLD, INBOX, JWT_SECRET, MAX_UPLOAD_MB
from .db import Clause, Document, Invoice, Notice, Page, Session, audit, get_setting
from .tracing import Trace

log = logging.getLogger("documind")
jobs: queue.Queue[int] = queue.Queue()
MAX_TRIES = 3


# ---------- accepting a file ----------
def accept(s, filename: str, data: bytes, user_id=None) -> Document:
    if not data:
        raise reading.BadFile("This file is empty.")
    if len(data) > MAX_UPLOAD_MB * 1024 * 1024:
        raise reading.BadFile(f"This file is larger than {MAX_UPLOAD_MB} MB.")
    reading.sniff(data)
    name = Path(filename).name[:150] or "document"
    doc = Document(filename=name, name=Path(name).stem.replace("_", " "), sha256=hashlib.sha256(data).hexdigest(),
                   uploaded_by=user_id, steps=[])
    s.add(doc)
    s.flush()
    storage.save(f"{doc.id}_original", data)
    s.commit()
    jobs.put(doc.id)
    return doc


# ---------- the steps ----------
class Progress:
    """Saves each finished step on the document, so the screen can show it live."""
    def __init__(self, s, doc, trace):
        self.s, self.doc, self.trace = s, doc, trace

    def run(self, title, work, kind="other"):
        """work() returns (result, note). A note starting with '!' is shown as a warning."""
        self.doc.steps = [*self.doc.steps, {"title": title, "state": "run", "note": "", "guard": kind == "guard"}]
        self.s.commit()
        start = time.perf_counter()
        with self.trace.span(title, kind) as info:
            result, note = work()
            info["result"] = note.lstrip("!")
        self.doc.steps = [*self.doc.steps[:-1], {
            "title": title, "state": "warn" if note.startswith("!") else "done", "note": note.lstrip("!"),
            "guard": kind == "guard", "ms": int((time.perf_counter() - start) * 1000)}]
        self.s.commit()
        return result


def process(s, doc: Document, trace: Trace):
    p = Progress(s, doc, trace)
    # Start clean, in case this is a retry.
    doc.status, doc.error, doc.steps = "processing", "", []
    doc.pages, doc.clauses, doc.flags, doc.invoice = [], [], [], None
    s.flush()
    data = storage.load(f"{doc.id}_original")

    pages: list[reading.PageText] = p.run("Read text", lambda: _read(doc, data))
    raw = "\n".join(pg.text for pg in pages)

    def do_mask():
        total = {}
        for n, pg in enumerate(pages, 1):
            safe, counts = pii.mask(pg.text)
            doc.pages.append(Page(number=n, text=safe))
            for k, v in counts.items():
                total[k] = total.get(k, 0) + v
        return None, ", ".join(f"{v} {k.replace('_', ' ').lower()}" for k, v in total.items()) or "Nothing to hide"
    p.run("Masked personal data", do_mask, "guard")
    safe_text = "\n".join(pg.text for pg in doc.pages)

    def do_classify():
        kind, conf, how = classify(safe_text)
        return kind, f"{kind.capitalize()} ({conf:.2f}, decided by {how})"
    doc.kind = p.run("Identified type", do_classify)

    if doc.kind == "invoice":
        _invoice(s, doc, p, pages, raw, safe_text)
    elif doc.kind == "contract":
        def do_clauses():
            doc.clauses = [Clause(**c, **contracts.assess(c["text"])) for c in contracts.split_clauses([x.text for x in doc.pages])]
            n = {r: sum(c.risk == r for c in doc.clauses) for r in ("high", "med")}
            return None, f"{'!' if n['high'] else ''}{len(doc.clauses)} clauses: {n['high']} high risk, {n['med']} medium"
        p.run("Scored clauses", do_clauses)

    def do_index():
        index_document(s, doc)
        return None, f"{len(doc.chunks)} passage{'s' if len(doc.chunks) != 1 else ''} ready for questions"
    p.run("Added to search", do_index, "search")
    if doc.status == "processing":
        doc.status = "ready"
    s.commit()


def _read(doc, data):
    pages, note = reading.read(data)
    for n, pg in enumerate(pages, 1):
        if pg.image:
            storage.save(f"{doc.id}_page{n}", pg.image)
    return pages, f"{note}. {len(pages)} page{'s' if len(pages) > 1 else ''}"


def _invoice(s, doc, p, pages, raw, safe_text):
    def do_extract():
        d = extraction.extract(safe_text)
        return d, f"{sum(d[f] is not None for f in extraction.FIELDS)} of 5 main fields, {len(d['items'])} line items"
    found = p.run("Extracted fields", do_extract, "llm")
    values = {**found, "invoice_date": extraction.parse_date(found["invoice_date"])}

    def do_checks():
        c = extraction.run_checks(values)
        bad = [x["name"] for x in c if not x["ok"]]
        return c, "!Failed: " + "; ".join(bad) if bad else f"All {len(c)} checks passed"
    checks = p.run("Checked the numbers", do_checks, "guard")

    conf, boxes = extraction.score(found, values, checks, pages)
    account = pii.bank_account(raw)
    doc.invoice = Invoice(
        **{k: values[k] for k in ("vendor", "gstin", "invoice_no", "invoice_date", "subtotal", "tax", "total", "items")},
        confidence=conf, boxes=boxes, checks=checks,
        account_hash=hmac.new(JWT_SECRET.encode(), account.encode(), "sha256").hexdigest() if account else None,
        account_last4=account[-4:] if account else None)
    name_invoice(doc)

    def do_route():
        limit = float(get_setting(s, "review_threshold", DEFAULT_REVIEW_THRESHOLD))
        low = [f for f in extraction.FIELDS if conf[f] < limit]
        if low:
            doc.status = "in_review"
            return None, "!Needs a person: " + ", ".join(f.replace("_", " ") for f in low)
        return None, f"All fields at or above {limit:.2f}: saved automatically"
    p.run("Confidence", do_route)
    p.run("Compared with past invoices", lambda: check_anomalies(s, doc), "guard")


def name_invoice(doc):
    if doc.invoice.vendor:
        doc.name = ", ".join(filter(None, [doc.invoice.vendor, doc.invoice.invoice_no]))


def check_anomalies(s, doc):
    s.flush()
    settled = {f.kind for f in doc.flags if f.status != "open"}      # don't raise again what a person settled
    doc.flags = [f for f in doc.flags if f.status != "open"]
    doc.flags += [f for f in [*anomalies.find_flags(s, doc.invoice), *contract_check.find_flags(s, doc.invoice)] if f.kind not in settled]
    names = [f.kind for f in doc.flags if f.status == "open"]
    return None, "!" + ", ".join(names) if names else "Nothing unusual"


def notify(s, doc):
    """A line for the bell in the page: what became of this document, and whether it needs someone."""
    alerts = [f.kind for f in doc.flags if f.status == "open"]
    high = sum(c.risk == "high" for c in doc.clauses)
    if doc.status == "failed":
        tone, text = "bad", doc.error
    elif alerts:
        tone, text = "bad", ", ".join(alerts)
    elif doc.status == "in_review":
        tone, text = "warn", "Some fields need checking"
    elif high:
        tone, text = "warn", f"{high} high-risk clause{'s' if high > 1 else ''}"
    else:
        tone, text = "good", "Read, and ready for questions"
    doc.notices = [*(n for n in doc.notices if n.kind != "reading"), Notice(kind="reading", title=doc.name, text=text, tone=tone)]
    s.commit()


def index_document(s, doc):
    if doc.clauses:
        passages = [(c.page, part) for c in doc.clauses for part in search.split(f"{c.number} {c.text}".strip())]
    else:
        passages = [(pg.number, part) for pg in doc.pages for part in search.split(pg.text)]
    search.index(s, doc, passages)


# ---------- the background worker ----------
def work_on(doc_id: int):
    with Session() as s:
        doc = s.get(Document, doc_id)
        if not doc:
            return
        trace = Trace("document", f"Process {doc.filename}", doc.uploaded_by)
        for attempt in range(1, MAX_TRIES + 1):
            try:
                process(s, doc, trace)
                break
            except Exception as e:
                s.rollback()
                doc = s.get(Document, doc_id)
                if not doc:
                    return
                permanent = isinstance(e, reading.BadFile)       # trying again won't fix a damaged file
                if not permanent:
                    log.exception("Document %s failed on try %s", doc_id, attempt)
                if permanent or attempt == MAX_TRIES:
                    doc.status, trace.outcome = "failed", "error"
                    known = isinstance(e, (reading.BadFile, llm.LLMUnavailable))
                    doc.error = str(e) if known else f"Something went wrong ({type(e).__name__}). See the server window for details."
                    doc.steps = [{**x, "state": "bad"} if x["state"] == "run" else x for x in doc.steps]
                    s.commit()
                    break
                time.sleep(2 * attempt)
        notify(s, doc)
        trace.save()
    history.save_document(doc_id)


def _worker():
    while True:
        doc_id = jobs.get()
        try:
            work_on(doc_id)
        except Exception:
            log.exception("Worker error on document %s", doc_id)


def _watch_inbox():
    """Files dropped into data/inbox, or a folder inside it, are uploaded by themselves."""
    rejected = INBOX / "rejected"
    while True:
        try:
            for f in INBOX.rglob("*"):
                if not f.is_file() or rejected in f.parents or time.time() - f.stat().st_mtime < 3:    # may still be copying
                    continue
                with Session() as s:
                    try:
                        accept(s, f.name, f.read_bytes())
                        audit(s, "inbox", "upload", f.name)
                        s.commit()
                        f.unlink()                    # the encrypted copy is stored now
                    except reading.BadFile:
                        rejected.mkdir(exist_ok=True)
                        f.replace(rejected / f.name)
        except Exception:
            log.exception("Inbox watcher error")
        time.sleep(5)


def start():
    with Session() as s:             # pick up anything interrupted by a restart
        for d in s.scalars(select(Document).where(Document.status.in_(["queued", "processing"]))):
            jobs.put(d.id)
    threading.Thread(target=_worker, daemon=True).start()
    threading.Thread(target=_watch_inbox, daemon=True).start()
