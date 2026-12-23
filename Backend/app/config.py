"""Every setting in one place. Override any of them with an environment variable."""
import os
import secrets
from pathlib import Path

# Download public models anonymously, so an old Hugging Face login saved on this PC can't get in the way.
os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")          # plain downloads: steadier, and nothing cached on C:

BACKEND = Path(__file__).resolve().parent.parent
PROJECT = BACKEND.parent
FRONTEND = PROJECT / "Frontend" / "dist"                    # the built web page (npm run build)

DATA = Path(os.getenv("DOCUMIND_DATA", BACKEND / "data"))   # database, files, vectors
MODELS = BACKEND / "data" / "models"                        # downloaded search models
FILES = DATA / "files"                                      # encrypted originals + page images
INBOX = DATA / "inbox"                                      # drop files here to auto-upload
# Readable JSON copies of results. A separate data folder (used by the tests) keeps its own.
HISTORY = (DATA if "DOCUMIND_DATA" in os.environ else PROJECT) / "run history"
for folder in (DATA, MODELS, FILES, INBOX, HISTORY):
    folder.mkdir(parents=True, exist_ok=True)

DATABASE_URL = os.getenv("DATABASE_URL", f"sqlite:///{(DATA / 'documind.db').as_posix()}")

# Language model (served by Ollama on this machine)
OLLAMA_URL = os.getenv("OLLAMA_URL", "http://127.0.0.1:11435")
LLM_MODEL = os.getenv("LLM_MODEL", "llama3.2:3b")

# Search models (small, run on CPU)
EMBED_MODEL = os.getenv("EMBED_MODEL", "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2")
RERANK_MODEL = os.getenv("RERANK_MODEL", "Xenova/ms-marco-MiniLM-L-6-v2")

MAX_UPLOAD_MB = 25
MAX_PAGES = 100
TOKEN_HOURS = 8
SESSION_BREAK_MINUTES = 30      # after this long without a question, the next one starts a new session
DEFAULT_REVIEW_THRESHOLD = 0.80


def secret(name: str, make) -> bytes:
    """Read a secret key from the data folder, creating it the first time."""
    path = DATA / name
    if not path.exists():
        path.write_bytes(make())
    return path.read_bytes()


JWT_SECRET = secret("jwt.key", lambda: secrets.token_hex(32).encode()).decode()
