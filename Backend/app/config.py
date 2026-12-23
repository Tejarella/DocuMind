"""Every setting in one place. Override any of them with an environment variable, or a NAME=value line in the .env file."""
import os
import secrets
from pathlib import Path

# Download public models anonymously, so an old Hugging Face login saved on this PC can't get in the way.
os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")          # plain downloads: steadier, and nothing cached on C:

BACKEND = Path(__file__).resolve().parent.parent
PROJECT = BACKEND.parent


def read_env(path: Path) -> dict[str, str]:
    """The NAME=value lines of a .env file. Empty if there is no file."""
    if not path.exists():
        return {}
    lines = (x.strip() for x in path.read_text(encoding="utf-8-sig").splitlines())
    pairs = (x.partition("=") for x in lines if "=" in x and not x.startswith("#"))
    return {k.strip(): v.strip().strip("\"'") for k, _, v in pairs}


_file = read_env(PROJECT / ".env")


def setting(name: str, default: str) -> str:
    return os.getenv(name) or _file.get(name) or default


# The one account. The password is the starting one: it can be changed in Settings.
ADMIN_USERNAME = setting("ADMIN_USERNAME", "admin").lower()
ADMIN_PASSWORD = setting("ADMIN_PASSWORD", "test")

DATA = Path(setting("DOCUMIND_DATA", str(BACKEND / "data")))   # database, files, vectors
MODELS = BACKEND / "data" / "models"                        # downloaded search models
FILES = DATA / "files"                                      # encrypted originals + page images
INBOX = DATA / "inbox"                                      # drop files here to auto-upload
# Readable JSON copies of results. A separate data folder (used by the tests) keeps its own.
HISTORY = (PROJECT if DATA == BACKEND / "data" else DATA) / "run history"
for folder in (DATA, MODELS, FILES, INBOX, HISTORY):
    folder.mkdir(parents=True, exist_ok=True)

DATABASE_URL = setting("DATABASE_URL", f"sqlite:///{(DATA / 'documind.db').as_posix()}")

# Language model (served by Ollama on this machine)
OLLAMA_URL = setting("OLLAMA_URL", "http://127.0.0.1:11435")
LLM_MODEL = setting("LLM_MODEL", "llama3.2:3b")

# Search models (small, run on CPU)
EMBED_MODEL = setting("EMBED_MODEL", "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2")
RERANK_MODEL = setting("RERANK_MODEL", "Xenova/ms-marco-MiniLM-L-6-v2")

MAX_UPLOAD_MB = 25
MAX_PAGES = 100
TOKEN_HOURS = 8
DEFAULT_REVIEW_THRESHOLD = 0.80


def secret(name: str, make) -> bytes:
    """Read a secret key from the data folder, creating it the first time."""
    path = DATA / name
    if not path.exists():
        path.write_bytes(make())
    return path.read_bytes()


JWT_SECRET = secret("jwt.key", lambda: secrets.token_hex(32).encode()).decode()
