"""Works out which documents a question is about, from a name, a vendor or an invoice number."""
import re

from rapidfuzz import fuzz

from .search import words

# Words that say what kind of thing is meant, but not which one.
GENERIC = set("contract contracts agreement agreements policy policies invoice invoices bill bills document documents file files paper papers "
              "version versions latest newest last recent old older previous current new compare summary summarise summarize".split())


def close(a: str, b: str) -> bool:
    """The same word, allowing for a small typing mistake in longer ones."""
    return a == b or (min(len(a), len(b)) >= 5 and fuzz.ratio(a, b) >= 86)


def shared(asked, name_words) -> int:
    return sum(any(close(a, n) for a in asked) for n in name_words)


def _plain(text: str | None) -> str:
    return re.sub(r"[^A-Z0-9]", "", (text or "").upper())


def by_number(question: str, docs) -> list:
    """Invoices whose number is written in the question: "KL/26/0431", "kl 26 0431"."""
    parts = re.findall(r"[\w/.-]+", question)
    said = {_plain("".join(parts[i:j])) for i in range(len(parts)) for j in range(i + 1, min(i + 4, len(parts)) + 1)}

    def is_named(d):
        no = _plain(d.invoice.invoice_no) if d.invoice else ""
        return len(no) >= 3 and any(c.isdigit() for c in no) and not re.fullmatch(r"20\d\d", no) and no in said     # 2026 alone is a year
    return [d for d in docs if is_named(d)]


def by_name(question: str, docs) -> list:
    """The documents sharing the most name words with the question. Several, if they tie; none, if nothing matches."""
    asked = set(words(question)) - GENERIC
    score = {d.id: shared(asked, set(words(d.name)) - GENERIC) for d in docs}
    best = max(score.values(), default=0)
    return [d for d in docs if best and score[d.id] == best]


def newest_versions(docs) -> list:
    """Of files that differ only by version ("MSA v1", "MSA v2"), keep the highest, so old terms aren't quoted as current."""
    best = {}
    for d in docs:
        base, number = version(d)
        if base not in best or number > best[base][0]:
            best[base] = (number, d)
    return [d for _, d in best.values()]


def version(d) -> tuple[tuple, tuple]:
    """("nimbus", "msa"), (2,) for "Nimbus MSA v2". A document without a version is only like itself."""
    m = re.search(r"\bv(?:er(?:sion)?)?[ .]?(\d+(?:\.\d+)?)\b", d.name, re.I)
    if not m:
        return (d.id,), (0,)
    return tuple((d.name[:m.start()] + d.name[m.end():]).lower().split()), tuple(int(x) for x in m.group(1).split("."))


def asks_for_old(question: str) -> bool:
    return bool(re.search(r"\b(old|older|previous|superseded|v\d+|version \d+)\b", question, re.I))


def current(question: str, docs) -> list:
    """Leaves out replaced and older versions, unless the question asks for them."""
    return list(docs) if asks_for_old(question) else newest_versions([d for d in docs if not d.superseded])
