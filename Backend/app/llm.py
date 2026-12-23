"""Talks to the language model running in Ollama on this machine."""
import json

import httpx

from .config import LLM_MODEL, OLLAMA_URL


class LLMUnavailable(Exception):
    pass


def chat(system: str, user: str, schema: dict | None = None, max_tokens: int = 400) -> str:
    """Send one message and return the reply. With a schema, the reply is forced to be matching JSON."""
    body = {
        "model": LLM_MODEL,
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
        "stream": False,
        "keep_alive": "30m",             # stay in memory, so the next call starts fast
        "options": {"temperature": 0, "num_ctx": 4096, "num_predict": max_tokens},
    }
    if schema:
        body["format"] = schema
    try:
        r = httpx.post(f"{OLLAMA_URL}/api/chat", json=body, timeout=300)
        r.raise_for_status()
    except httpx.HTTPError as e:
        raise LLMUnavailable(f"The language model isn't answering at {OLLAMA_URL}. "
                             f"Is Ollama running, and is {LLM_MODEL} downloaded?") from e
    return r.json()["message"]["content"].strip()


def chat_json(system: str, user: str, schema: dict, max_tokens: int = 900) -> dict:
    return json.loads(chat(system, user, schema, max_tokens))


def is_up() -> bool:
    try:
        tags = httpx.get(f"{OLLAMA_URL}/api/tags", timeout=2).json()
        return any(m["name"] == LLM_MODEL for m in tags["models"])
    except (httpx.HTTPError, KeyError, ValueError):
        return False
