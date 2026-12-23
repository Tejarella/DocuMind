"""Talks to the language model running in Ollama on this machine."""
import json
from collections.abc import Iterator

import httpx

from .config import LLM_MODEL, OLLAMA_URL


class LLMUnavailable(Exception):
    pass


class Stopped(Exception):
    """The person who asked pressed Stop, or closed the page."""


def _body(system: str, user: str, max_tokens: int, **more) -> dict:
    return {
        "model": LLM_MODEL,
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
        "keep_alive": "30m",             # stay in memory, so the next call starts fast
        "options": {"temperature": 0, "num_ctx": 4096, "num_predict": max_tokens},
        **more,
    }


def _unavailable() -> LLMUnavailable:
    return LLMUnavailable(f"The language model isn't answering at {OLLAMA_URL}. Is Ollama running, and is {LLM_MODEL} downloaded?")


def chat(system: str, user: str, schema: dict | None = None, max_tokens: int = 400) -> str:
    """Send one message and return the reply. With a schema, the reply is forced to be matching JSON."""
    body = _body(system, user, max_tokens, stream=False, **({"format": schema} if schema else {}))
    try:
        r = httpx.post(f"{OLLAMA_URL}/api/chat", json=body, timeout=300)
        r.raise_for_status()
    except httpx.HTTPError as e:
        raise _unavailable() from e
    return r.json()["message"]["content"].strip()


def chat_json(system: str, user: str, schema: dict, max_tokens: int = 900) -> dict:
    return json.loads(chat(system, user, schema, max_tokens))


def stream(system: str, user: str, max_tokens: int = 400, stopped=lambda: False) -> Iterator[str]:
    """The reply piece by piece, as it is written. Leaving early also stops the model."""
    try:
        with httpx.stream("POST", f"{OLLAMA_URL}/api/chat", json=_body(system, user, max_tokens, stream=True), timeout=300) as r:
            r.raise_for_status()
            for line in r.iter_lines():
                if stopped():
                    raise Stopped
                yield json.loads(line)["message"]["content"]
    except httpx.HTTPError as e:
        raise _unavailable() from e


def load():
    """Brings the model into memory, so the first question doesn't have to wait for that."""
    try:
        httpx.post(f"{OLLAMA_URL}/api/generate", json={"model": LLM_MODEL, "keep_alive": "30m"}, timeout=300)
    except httpx.HTTPError:
        pass                             # the next real question will say what is wrong


def is_up() -> bool:
    try:
        tags = httpx.get(f"{OLLAMA_URL}/api/tags", timeout=2).json()
        return any(m["name"] == LLM_MODEL for m in tags["models"])
    except (httpx.HTTPError, KeyError, ValueError):
        return False
