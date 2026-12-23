"""Original files and page images, encrypted on disk."""
from cryptography.fernet import Fernet

from .config import FILES, secret

_box = Fernet(secret("files.key", Fernet.generate_key))


def save(name: str, data: bytes):
    (FILES / f"{name}.enc").write_bytes(_box.encrypt(data))


def load(name: str) -> bytes:
    return _box.decrypt((FILES / f"{name}.enc").read_bytes())


def delete_document(doc_id: int):
    for path in FILES.glob(f"{doc_id}_*.enc"):
        path.unlink()
