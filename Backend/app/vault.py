"""Keeps the database encrypted on disk (SQLCipher). Its key is made from files.key, which also protects the uploaded files.

A copied database can't be read without that key. Whoever has the whole data folder, or a backup, has the key too.
"""
import hmac
from contextlib import closing
from pathlib import Path

from cryptography.fernet import Fernet
from sqlcipher3 import dbapi2 as sqlite

from .config import secret

_KEY = hmac.new(secret("files.key", Fernet.generate_key), b"documind database", "sha256").hexdigest()
_LOCK = f"KEY \"x'{_KEY}'\""


def connect(path, **options) -> sqlite.Connection:
    con = sqlite.connect(path, **options)
    con.execute(f"PRAGMA {_LOCK.replace(' ', ' = ', 1)}")        # has to come before anything else
    return con


def readable(path: Path) -> bool:
    if not path.is_file():
        return False
    with path.open("rb") as f:
        return f.read(16) == b"SQLite format 3\0"


def _rows(con, where: str) -> dict:
    names = [n for n, in con.execute(f"SELECT name FROM {where}.sqlite_master WHERE type = 'table'")]
    return {n: con.execute(f'SELECT count(*) FROM {where}."{n}"').fetchone()[0] for n in names}


def encrypt(path: Path):
    """Encrypts a database from before this existed. The readable one is only replaced once every row is in the new one."""
    if not readable(path):
        return
    new = path.with_suffix(".encrypting")
    new.unlink(missing_ok=True)                                  # from a start that was interrupted
    with closing(sqlite.connect(path, isolation_level=None)) as con:
        con.execute("PRAGMA journal_mode=DELETE")                # everything in one file: no readable leftovers next to it
        con.execute(f"ATTACH DATABASE ? AS locked {_LOCK}", (str(new),))
        con.execute("SELECT sqlcipher_export('locked')")
        if _rows(con, "main") != _rows(con, "locked") or con.execute("PRAGMA locked.integrity_check").fetchone()[0] != "ok":
            raise RuntimeError(f"{path.name} could not be encrypted completely, so it was left as it is.")
        con.execute("DETACH DATABASE locked")
    new.replace(path)
