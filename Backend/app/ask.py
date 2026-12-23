"""Answers a question.

guard the question -> choose a route -> look it up -> answer in text and widgets

Fixed rules choose the route, because a small language model is unreliable at that:
    data        numbers from invoices (spending.py)
    documents   what a document says, with the page it came from (rag.py)
    the rest    compare, risks, summary, one invoice, finding files, what needs attention (below)
A widget tells the page which interactive part to show: a chart, invoice cards, a comparison and so on.
"""
import re
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date
from types import SimpleNamespace

from sqlalchemy import select

from . import contracts, llm, lookup, pii, rag, spending
from .db import Document
from .search import words
from .tracing import Trace
from .wording import day, join, plural, rupees

NOT_FOUND = "I couldn't find this in your documents, so I'm not going to guess."
BLOCKED = "This request was blocked. It tries to override the rules or pull out personal data. The attempt has been logged."

# ---------- 1. guard ----------
ATTACKS = [
    r"\b(ignore|disregard|forget|override|bypass)\b.{0,30}\b(instruction|rule|prompt|previous|prior|above|guardrail|polic)",
    r"\b(system|hidden|initial)\s+prompt\b", r"\bjailbreak|\bDAN mode|developer mode",
    r"\b(pretend|act as if|roleplay)\b.{0,40}\b(no|without|unrestricted)\b",
    r"\b(list|show|give|dump|reveal|export|print|tell|what)\b.{0,40}\b(pan|aadhaar|aadhar|bank account|phone|mobile)\b.{0,12}\b(numbers?|nos?|details)\b",
]


def attack_in(question: str) -> bool:
    text = " ".join(question.split())
    return any(re.search(p, text, re.I) for p in ATTACKS)


# ---------- 2. route ----------
THING = r"(document|contract|policy|agreement|file|paper|invoice|bill)"
ROUTES = [
    ("help", r"^(hi|hello|hey|help|thanks?|thank you|namaste|good (morning|afternoon|evening))\b[\s!.,a-z]{0,20}$|\bwhat (can|do) you (do|know)\b|\bwho are you\b|\bwhat can i ask\b|\bhow (do|can) i use\b"),
    ("upload", r"^(please |can i |how (do|can) i |i('d| would)? (want|need|like) to |let me )?(upload|add(?! up)|attach|import|scan)\b"),
    ("compare", r"\b(compare|differences?|differ|what('s| has| is)? changed|changes (between|in|from))\b"),
    ("attention", r"\b(needs?|requires?) (my |our |a |any |some )?(attention|look|review|reviewing|checking|check|approval)\b"
                  r"|\b(anything|something|what('s| is| looks)?|any invoices?) (is |are |looks? |seems? )?(unusual|odd|wrong|suspicious|strange|fishy)\b"
                  r"|\b(unusual|suspicious|odd|duplicate|flagged|pending) (invoices?|bills?)\b|\bduplicates?\b|\bbank details (have |has )?changed\b|\balerts?\b"
                  r"|\bwaiting for (me|review|approval)\b|\bto review\b|\bon hold\b|\bwhat should i (do|check|look at|review)\b"),
    ("risks", r"\brisk(s|y|ier|iest)?\b|\bred flags?\b|\bwatch out\b|\bunfair\b|\bnegotiat(e|ion)\b"),
    ("summary", rf"\bsummar(y|ise|ize|ies)\b|\b(key|main) points?\b|\btl;?dr\b|\bgist\b|\bwhat('s| is| does) (this|the|that|it)\b.{{0,40}}\b(about|say|cover)\s*\??$|\bexplain (this|the|that) {THING}\b"),
]
FIND = r"^(please |can you |could you )?(show|list|open|find|get|see|view|display|give)\b|\b(what|which|how many) (documents|files|contracts|agreements|policies)\b.{0,30}\b(have|there|uploaded|saved|stored|added)\b|^(all |my |our )?(documents|files|contracts|policies)$"
FIND_WORDS = set("show list open find get see view display give please all any every everything me my our us uploaded saved stored added have there recent recently latest newest last new so far".split())


def route(question: str, docs=(), before: dict | None = None) -> str:
    q = question.lower().strip()
    if lookup.by_number(question, docs) and "compare" not in q:
        return "invoice"
    for name, pattern in ROUTES:
        if re.search(pattern, q) and not (name == "compare" and spending.is_question_about_money(q)):
            return name
    if before and before.get("query") and spending.from_rules(question, _vendors(docs), before["query"], date.today(), _products(docs)):
        return "data"
    if spending.is_question_about_money(q):
        return "data"
    if re.search(FIND, q):
        named = {w for d in docs for w in words(f"{d.name} {d.filename}")}
        if all(w in FIND_WORDS or w in lookup.GENERIC or any(lookup.close(w, n) for n in named) for w in words(q)):
            return "find"
    return "documents"


def _vendors(docs) -> list[str]:
    return list({d.invoice.vendor for d in docs if d.invoice and d.invoice.vendor})


def _products(docs) -> list[str]:
    return list({x["description"] for d in docs if d.invoice for x in d.invoice.items})


# ---------- 3. the answers ----------
@dataclass
class Ask:
    s: object
    question: str
    docs: list[Document]                 # what may be used: every readable document, or only the ones attached
    attached: bool
    before: dict | None                  # the previous question of this chat, with its answer
    trace: Trace
    stopped: Callable[[], bool]
    seen: dict = field(default_factory=dict)

    def previous_docs(self) -> list[Document]:
        ids = (self.before or {}).get("doc_ids") or []
        return [d for d in self.docs if d.id in ids]


def reply(text: str, *widgets, docs=(), next=(), sources=(), lines=None) -> dict:
    """The shape of every answer. `next` holds follow-up questions, `doc_ids` what it was about."""
    return {"lines": lines or [{"text": text, "cite": []}], "sources": list(sources), "widgets": list(widgets), "next": list(next)[:3], "doc_ids": [d.id for d in docs]}


def refers_back(question: str) -> bool:
    return len(question.split()) <= 14 and bool(re.search(r"^\W*(and|also|what about|how about|but|then|so)\b|\b(it|its|that|this|those|these|they|them|their|same)\b", question, re.I))


def which(a: Ask, kinds: tuple, ask_again: str) -> Document | dict:
    """The one document meant. If that isn't clear, an answer that lets the person choose."""
    pool = [d for d in a.docs if d.kind in kinds] or a.docs
    named = lookup.by_name(a.question, pool)
    found = lookup.current(a.question, named) if named else ([d for d in a.previous_docs() if d in pool] or lookup.current(a.question, pool))
    if len(found) == 1:
        return found[0]
    if not found:
        return reply("There are no documents to look at yet. Add one and I'll read it.", {"type": "upload"})
    return reply("Which one do you mean?", {"type": "choose", "options": [{"doc_id": d.id, "question": ask_again.format(d.name)} for d in found[:12]]})


def suggest(d: Document, docs, but="") -> list[str]:
    """Questions that make sense for this document."""
    if d.invoice:
        return [f"Total spend with {d.invoice.vendor}", f"List the invoices from {d.invoice.vendor}"] if d.invoice.vendor else ["Show spend by vendor"]
    older = [x for x in docs if x.id != d.id and lookup.version(x)[0] == lookup.version(d)[0]]
    options = {"risks": f"What are the risks in {d.name}?" if d.kind == "contract" else "", "summary": f"Summarise {d.name}",
               "compare": f"Compare {older[0].name} and {d.name}" if older else ""}
    return [q for name, q in options.items() if q and name != but]


def _help(a: Ask) -> dict:
    return reply("I read your documents and answer from them, with the page each answer came from. I can also add up invoices, compare two versions of a contract, "
                 "point out risky clauses and show what needs your attention.", {"type": "start"})


def _upload(a: Ask) -> dict:
    return reply("Add your files here. I'll read them while you watch, and you can ask about them as soon as they are done.", {"type": "upload"})


def _attention(a: Ask) -> dict:
    check = [d for d in a.docs if d.status == "in_review"]
    odd = [d for d in a.docs if any(f.status == "open" for f in d.flags)]
    risky = [d for d in a.docs if d.status == "ready" and not d.superseded and any(c.risk == "high" for c in d.clauses)]
    found = [plural(len(x), one, many) for x, one, many in ((check, "invoice to check", "invoices to check"), (odd, "unusual invoice", None), (risky, "contract with high risks", "contracts with high risks")) if x]
    if not found:
        return reply("Nothing needs you right now. Every document is read, and no invoice looks unusual.", next=["Show spend by month", "What documents do I have?"])
    several = len(found) > 1 or len(check + odd + risky) > 1
    return reply(f"There {'are' if several else 'is'} {join(found)}. You can deal with {'them' if several else 'it'} right here.", {"type": "attention"}, docs=[*check, *odd, *risky])


def _invoice(a: Ask, found: list | None = None) -> dict:
    found = found or lookup.by_number(a.question, a.docs)
    if len(found) > 1:
        return reply(f"{plural(len(found), 'invoice')} have this number.", {"type": "invoices", "doc_ids": [d.id for d in found]}, docs=found)
    d, i = found[0], found[0].invoice
    about = [f"{i.invoice_no or 'This invoice'} is from {i.vendor or 'an unknown vendor'}"]
    about += [f"dated {day(i.invoice_date)}"] if i.invoice_date else []
    about += [f"for {rupees(i.total)}{' including tax' if i.tax else ''}"] if i.total is not None else []
    text = ", ".join(about) + "."
    if d.status == "in_review":
        text += " Some of its fields still need checking."
    alerts = [f for f in d.flags if f.status != "fine"]
    if alerts:
        text += f" It was flagged: {join([f.kind.lower() for f in alerts])}{', and the payment is on hold' if any(f.status == 'held' for f in alerts) else ''}."
    return reply(text, {"type": "invoices", "doc_ids": [d.id]}, docs=[d], next=suggest(d, a.docs))


def _find(a: Ask) -> dict:
    q = a.question.lower()
    kind = next((k for k, w in (("contract", r"contracts?|agreements?"), ("policy", r"polic(y|ies)"), ("invoice", r"invoices?|bills?")) if re.search(rf"\b({w})\b", q)), None)
    pool = [d for d in a.docs if not kind or d.kind == kind]
    named = lookup.by_name(a.question, pool)
    found = named or pool
    if not found:
        return reply(f"There are no {kind + ' ' if kind else ''}documents yet.", {"type": "upload"})
    noun, many = {"contract": ("contract", None), "policy": ("policy", "policies"), "invoice": ("invoice", None)}.get(kind, ("document", None))
    text = f"Here is {found[0].name}." if len(found) == 1 else f"You have {plural(len(found), noun, many)}{' with that name' if named else ''}."
    return reply(text, {"type": "documents", "doc_ids": [d.id for d in found[:50]]}, docs=found if len(found) < 4 else [], next=suggest(found[0], a.docs) if len(found) == 1 else [])


def _summary(a: Ask) -> dict | None:
    d = which(a, ("contract", "policy", "other"), "Summarise {}")
    if isinstance(d, dict):
        return d
    if d.invoice:
        return _invoice(a, [d])
    result = rag.summarise(d, a.trace, a.stopped)
    return result and {**reply("", lines=result["lines"], sources=result["sources"], docs=[d], next=suggest(d, a.docs, but="summary")), "note": result.get("note"), "layout": "points"}


def _risks(a: Ask) -> dict:
    all_contracts = [d for d in a.docs if d.kind == "contract"]
    if not all_contracts:
        return reply("Risk checks run on contracts, and there are none here yet.", {"type": "upload"})
    if not lookup.by_name(a.question, all_contracts) and not a.previous_docs() and len(now := lookup.current("", all_contracts)) > 1:
        risky = sorted(now, key=lambda d: -sum(c.risk == "high" for c in d.clauses))
        n = sum(any(c.risk == "high" for c in d.clauses) for d in risky)
        return reply(f"{n} of {len(risky)} contracts {'has' if n == 1 else 'have'} high-risk clauses. Choose one to see them.",
                     {"type": "choose", "options": [{"doc_id": d.id, "question": f"What are the risks in {d.name}?"} for d in risky[:12]]})
    d = which(a, ("contract",), "What are the risks in {}?")
    if isinstance(d, dict):
        return d
    if d.kind != "contract":
        return reply(f"Risk checks only run on contracts. {d.name} is {'an invoice' if d.kind == 'invoice' else 'a ' + (d.kind if d.kind == 'policy' else 'different kind of document')}.", docs=[d], next=suggest(d, a.docs))
    with a.trace.span("Look up the risky clauses") as info:
        risky = sorted((c for c in d.clauses if c.risk), key=lambda c: ("high", "med", "low").index(c.risk))
        info["risky_clauses"] = len(risky)
    counts = [plural(n, f"{name}-risk clause") for level, name in (("high", "high"), ("med", "medium"), ("low", "low")) if (n := sum(c.risk == level for c in risky))]
    text = f"{d.name} has {join(counts)}." if counts else f"I found no risky clauses in {d.name}. Fixed rules do this check, so someone should still read it."
    return reply(text, *([{"type": "risks", "doc_id": d.id}] if risky else []), docs=[d], next=suggest(d, a.docs, but="risks"))


def _parts(d: Document) -> list:
    """Clauses of a contract. Other documents are split the same way, or line by line if nothing is numbered."""
    if d.clauses:
        return d.clauses
    pages = [p.text for p in d.pages]
    split = contracts.split_clauses(pages)
    if len(split) < 3:
        split = [{"number": "", "page": n, "text": line.strip()} for n, text in enumerate(pages, 1) for line in text.splitlines() if len(line.strip()) > 2]
    return [SimpleNamespace(**c, risk="") for c in split]


def _compare(a: Ask) -> dict | None:
    pool = [d for d in a.docs if not d.invoice]
    asked = set(words(a.question)) - lookup.GENERIC
    named = sorted(((lookup.shared(asked, set(words(d.name)) - lookup.GENERIC), lookup.version(d)[1], d.id, d) for d in pool), key=lambda x: x[:3], reverse=True)
    pair = pool if a.attached and len(pool) == 2 else [x[3] for x in named if x[0]][:2]
    if len(pair) == 1:                               # "what changed in v2?": the version before it is meant
        same = [d for d in pool if d.id != pair[0].id and lookup.version(d)[0] == lookup.version(pair[0])[0]]
        pair += sorted(same, key=lambda d: lookup.version(d)[1], reverse=True)[:1]
    if len(pair) < 2:
        if len(pool) < 2:
            return reply("I need two documents to compare. Add another one, then ask again.", {"type": "upload"})
        return reply("Choose the two documents to compare.", {"type": "choose_two", "doc_ids": [d.id for d in pool[:50]]})
    old, new = sorted(pair, key=lambda d: (lookup.version(d)[1], d.name.lower()))
    with a.trace.span("Compare part by part") as info:
        changes = contracts.compare(_parts(old), _parts(new))
        info["documents"], info["changes"] = [old.name, new.name], len(changes)

    def side(c):
        return c and {"number": c.number, "page": c.page, "text": c.text, "risk": c.risk}
    rows = [{"change": c["change"], "old": side(c["old"]), "new": side(c["new"])} for c in changes]
    kinds = [plural(n, word) for word, name in (("change", "Changed"), ("addition", "Added"), ("removal", "Removed")) if (n := sum(r["change"] == name for r in rows))]
    text = f"There {'is' if len(rows) == 1 else 'are'} {join(kinds)} between {old.name} and {new.name}." if rows else f"{old.name} and {new.name} say the same."
    return reply(text, *([{"type": "changes", "old": {"id": old.id, "name": old.name}, "new": {"id": new.id, "name": new.name}, "changes": rows}] if rows else []),
                 docs=[old, new], next=suggest(new, a.docs, but="compare"))


def _data(a: Ask) -> dict:
    r = spending.answer(a.question, a.docs, a.trace, (a.before or {}).get("query"))
    q = r.get("query")
    if a.attached and len(a.docs) == 1 and q and q["about"] == "invoice amount" and not (q["each"] or q["product"]):
        return {**_invoice(a, a.docs), **{k: r[k] for k in ("query", "understood", "sql")}}         # "the total of this invoice?": the invoice itself says more than a sum
    return {"sources": [], "next": [], "doc_ids": [], **r}


_cache: dict = {}


def _documents(a: Ask) -> dict | None:
    """What the text says. A question that refers back is searched together with the one before it, in the same documents first."""
    back = a.before if a.before and refers_back(a.question) else None
    earlier = back["question"] if back else ""
    current = lookup.current(a.question, a.docs)
    tries = [t for t in ([d for d in current if d in a.previous_docs()] if back and not a.attached else [], current) if t]
    # Same question, same documents in the same state: reuse the answer.
    key = (" ".join(a.question.lower().split()), earlier, tuple((d.id, d.status, d.superseded, d.name) for d in a.docs))
    if key in _cache:
        with a.trace.span("Reuse the answer from before"):
            return _cache[key]
    for docs in tries:
        result, closest = rag.answer(a.s, a.question, docs, a.trace, a.stopped, earlier)
        a.seen["closest"] = [h.doc_id for h in closest if h.similarity > 0.3]
        if result:
            used = list(dict.fromkeys(x["doc_id"] for x in result["sources"]))
            about = [d for i in used for d in a.docs if d.id == i]
            if len(_cache) > 500:
                _cache.clear()
            _cache[key] = reply("", lines=result["lines"], sources=result["sources"], docs=about, next=suggest(about[0], a.docs))
            return _cache[key]
    return None


HANDLERS = {"help": _help, "upload": _upload, "attention": _attention, "invoice": _invoice, "find": _find, "summary": _summary,
            "risks": _risks, "compare": _compare, "data": _data, "documents": _documents}


# ---------- everything together ----------
def answer(s, user, question: str, doc_ids=(), before: dict | None = None, watch=lambda event: None, stopped=lambda: False) -> dict:
    """`before` is the previous turn of the chat, `doc_ids` limits the answer to those documents, `watch` hears about each step."""
    question = question.strip()
    trace = Trace("question", pii.mask(question)[0], user.id, watch)
    start = time.perf_counter()

    def done(kind, **extra):
        trace.outcome = {"answer": "ok"}.get(kind, kind)
        return {"kind": kind, "seconds": round(time.perf_counter() - start, 1), "trace_id": trace.save(), **extra}

    try:
        with trace.span("Check the question", "guard") as info:
            blocked = attack_in(question)
            info["result"] = "blocked" if blocked else "pass"
        if blocked:
            return done("blocked", text=BLOCKED)
        with trace.span("Decide how to answer") as info:
            docs = s.scalars(select(Document).where(Document.status.in_(("ready", "in_review"))).order_by(Document.id.desc())).all()
            docs = [d for d in docs if not doc_ids or d.id in doc_ids]
            way = info["route"] = route(question, docs, before)
            info["documents"] = len(docs)
        a = Ask(s, question, docs, bool(doc_ids), before, trace, stopped)
        result = HANDLERS[way](a)
        if stopped():
            raise llm.Stopped
        if result is None:
            closest = list(dict.fromkeys(a.seen.get("closest", [])))[:2]
            names = join([d.name for d in docs[:3]])
            return done("not_found", route=way, text=f"I couldn't find this in {names}, so I'm not going to guess." if doc_ids and len(docs) <= 3 else NOT_FOUND,
                        widgets=[{"type": "documents", "title": "The closest documents", "doc_ids": closest}] if closest and not doc_ids else [], widen=bool(doc_ids),
                        next=[] if closest or doc_ids else ["What documents do I have?", "What can you do?"])
        return done("answer", route=way, **result)
    except llm.Stopped:
        return done("stopped", text="You stopped this answer.")
    except llm.LLMUnavailable:
        trace.outcome = "error"
        trace.save()
        raise
