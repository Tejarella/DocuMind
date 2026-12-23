"""Finds the passages that answer a question.

keyword search (exact codes, names)  \
                                      > merged by rank > reranker reads the best 20 > top few
vector search  (same meaning)        /
"""
import re
import threading
from dataclasses import dataclass

from qdrant_client import QdrantClient, models
from rank_bm25 import BM25Okapi
from sqlalchemy import select

from .config import DATA, EMBED_MODEL, MODELS, RERANK_MODEL
from .db import Chunk, Document, Session

COLLECTION = "chunks"
_lock = threading.RLock()        # the built-in Qdrant and the models are used by one thread at a time
_parts = {}


def _embedder():
    if "embed" not in _parts:
        from fastembed import TextEmbedding
        _parts["embed"] = TextEmbedding(EMBED_MODEL, cache_dir=str(MODELS))
    return _parts["embed"]


def _reranker():
    if "rerank" not in _parts:
        from fastembed.rerank.cross_encoder import TextCrossEncoder
        _parts["rerank"] = TextCrossEncoder(RERANK_MODEL, cache_dir=str(MODELS))
    return _parts["rerank"]


def _qdrant() -> QdrantClient:
    if "qdrant" not in _parts:
        q = QdrantClient(path=str(DATA / "qdrant"), force_disable_check_same_thread=True)
        if not q.collection_exists(COLLECTION):
            size = len(embed(["size"])[0])
            q.create_collection(COLLECTION, vectors_config=models.VectorParams(size=size, distance=models.Distance.COSINE))
        _parts["qdrant"] = q
    return _parts["qdrant"]


def warm_up():
    with _lock:
        _qdrant(), _embedder(), _reranker()
    if not _qdrant().count(COLLECTION).count:            # a restored backup has no index: fill it from the database
        with Session() as s:
            for doc in s.scalars(select(Document)):
                _add(doc)


def close():
    with _lock:
        if "qdrant" in _parts:
            _parts.pop("qdrant").close()


def embed(texts: list[str]):
    """Text -> vectors of length 1, so a dot product is the cosine similarity."""
    with _lock:
        return [v / ((v @ v) ** 0.5) for v in _embedder().embed(texts)]


# ---------- indexing ----------
def split(text: str, size=900) -> list[str]:
    """Pack whole lines into passages; repeat the last line so edges keep their context."""
    out, current = [], []
    for line in filter(None, (l.strip() for l in text.splitlines())):
        if current and sum(map(len, current)) + len(line) > size:
            out.append("\n".join(current))
            current = current[-1:] if len(current[-1]) < 200 else []
        current.append(line)
    return out + (["\n".join(current)] if current else [])


def remove(doc_id: int):
    with _lock:
        _qdrant().delete(COLLECTION, points_selector=models.FilterSelector(filter=_only([doc_id])))


def index(s, doc: Document, passages: list[tuple[int, str]]):
    """Replace this document's passages. Each one is (page number, text)."""
    remove(doc.id)
    doc.chunks = [Chunk(page=p, text=t) for p, t in passages]
    s.flush()                                        # gives each chunk its id
    _add(doc)


def _add(doc: Document):
    # The document's name goes into the vector, so "payment terms with Nimbus" finds the right file.
    vectors = embed([f"{doc.name}\n{c.text}" for c in doc.chunks])
    points = [models.PointStruct(id=c.id, vector=v.tolist(), payload={"doc_id": doc.id})
              for c, v in zip(doc.chunks, vectors)]
    if points:
        with _lock:
            _qdrant().upsert(COLLECTION, points=points)


def _only(doc_ids):
    return models.Filter(must=[models.FieldCondition(key="doc_id", match=models.MatchAny(any=doc_ids))])


# ---------- searching ----------
@dataclass
class Hit:
    doc_id: int
    doc: str
    page: int
    text: str
    score: float = 0.0           # reranker score: above 0 is usually relevant
    similarity: float = 0.0      # cosine similarity of meaning


STOP = set("a an the is are was were be of to in on for and or with by from at as it do does did what which who when "
           "where how our we i you my me can must have has get this that there any tell about much many".split())


def words(text: str) -> list[str]:
    return [w for w in re.findall(r"[^\W_]+", text.lower()) if w not in STOP]


def fuse(*ranked, k=60) -> list[int]:
    """Reciprocal rank fusion: being near the top of either list earns points."""
    points = {}
    for ids in ranked:
        for rank, i in enumerate(ids, 1):
            points[i] = points.get(i, 0) + 1 / (k + rank)
    return sorted(points, key=points.get, reverse=True)


def candidates(s, question: str, docs: list[Document], n=20) -> list[Hit]:
    """Only passages from `docs` are ever looked at, so hidden documents can't leak."""
    names = {d.id: d.name for d in docs}
    if not names:
        return []
    chunks = {c.id: c for c in s.scalars(select(Chunk).where(Chunk.document_id.in_(names)))}
    if not chunks:
        return []
    ids = list(chunks)
    bm25 = BM25Okapi([words(f"{names[chunks[i].document_id]} {chunks[i].text}") or ["-"] for i in ids])
    scores = bm25.get_scores(words(question))
    by_word = [ids[j] for j in sorted(range(len(ids)), key=lambda j: -scores[j])[:n] if scores[j] > 0]
    vector = embed([question])[0].tolist()
    with _lock:
        found = _qdrant().query_points(COLLECTION, query=vector, limit=n, query_filter=_only(list(names))).points
    similarity = {p.id: p.score for p in found if p.id in chunks}
    return [Hit(chunks[i].document_id, names[chunks[i].document_id], chunks[i].page, chunks[i].text,
                similarity=round(similarity.get(i, 0.0), 3)) for i in fuse(by_word, list(similarity))[:n]]


def rerank(question: str, hits: list[Hit], keep=8, max_chars=3500) -> list[Hit]:
    """Slower but sharper: a model reads the question and each passage together.

    Passages scoring far below the best one are dropped: unrelated text only confuses a small model.
    """
    if hits:
        with _lock:
            for h, sc in zip(hits, _reranker().rerank(question, [f"{h.doc}\n{h.text}" for h in hits])):
                h.score = round(float(sc), 2)
    best, size = [], 0
    for h in sorted(hits, key=lambda h: -h.score)[:keep]:
        size += len(h.text)
        if best and (h.score < best[0].score - 5 or size > max_chars):
            break
        best.append(h)
    return best
