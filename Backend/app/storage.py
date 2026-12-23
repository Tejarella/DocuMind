"""Original files and page images, encrypted on disk."""
from cryptography.fernet import Fernet

from .config import FILES, secret

_box = Fernet(secret("files.key", Fernet.generate_key))


seal, unseal = _box.encrypt, _box.decrypt


def save(name: str, data: bytes):
    (FILES / f"{name}.enc").write_bytes(_box.encrypt(data))


def load(name: str) -> bytes:
    return _box.decrypt((FILES / f"{name}.enc").read_bytes())


def forget(name: str):
    (FILES / f"{name}.enc").unlink(missing_ok=True)


def delete_document(doc_id: int):
    for path in FILES.glob(f"{doc_id}_*.enc"):
        path.unlink()
