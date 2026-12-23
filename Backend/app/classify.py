"""Decides what kind of document this is.

Clear cases are decided by counting tell-tale words (instant, explainable).
Only unclear ones are sent to the language model.
"""
from . import llm

WORDS = {
    "invoice": ["tax invoice", "invoice no", "invoice number", "gstin", "hsn", "igst", "cgst", "sgst",
                "subtotal", "amount due", "bill to", "invoice", "चालान", "बीजक", "कुल"],
    "contract": ["agreement", "hereinafter", "the parties", "shall", "terminate", "governing law",
                 "indemnif", "liability", "confidential", "whereas", "vendor may"],
    "policy": ["policy", "employees", "entitled", "applies to all", "reimburse", "earned leave", "guidelines",
               "human resources", "must not"],
}
KINDS = [*WORDS, "other"]


def classify(text: str) -> tuple[str, float, str]:
    """Returns (kind, confidence, how it was decided)."""
    low = text[:6000].lower()
    scores = {k: sum(w in low for w in words) for k, words in WORDS.items()}
    best, second = sorted(scores.values(), reverse=True)[:2]
    if best >= 3 and best >= second + 2:
        return max(scores, key=scores.get), round(best / (best + second), 2), "words"
    schema = {"type": "object", "properties": {"kind": {"type": "string", "enum": KINDS}}, "required": ["kind"]}
    reply = llm.chat_json("You sort business documents by type.",
                          f"Is this document an invoice, contract, policy or other?\n\n{text[:2500]}", schema, 30)
    return reply["kind"], 0.7, "language model"
