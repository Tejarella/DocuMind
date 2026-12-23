"""One zip with everything DocuMind can't download again: the database, the encrypted files and their keys.

    python -m app.backup FILE.zip       puts a backup back (DocuMind must be stopped)

The search index is left out, because it is rebuilt from the database at startup.
"""
import shutil
import sys
import tempfile
import zipfile
from contextlib import closing
from datetime import datetime
from pathlib import Path

from . import vault
from .config import DATA, FILES

DATABASE, KEYS = "documind.db", ("files.key", "jwt.key")


def make() -> Path:
    """Writes the zip to a temporary file. Whoever asked for it deletes it afterwards."""
    folder = Path(tempfile.mkdtemp(prefix="documind_backup_"))
    with closing(vault.connect(DATA / DATABASE)) as live, closing(vault.connect(folder / DATABASE)) as copy:
        live.backup(copy)                            # a clean copy, even while DocuMind is writing
    target = folder / "backup.zip"
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
        z.write(folder / DATABASE, DATABASE)
        for name in KEYS:
            z.write(DATA / name, name)
        for f in FILES.glob("*.enc"):
            z.write(f, f"files/{f.name}", zipfile.ZIP_STORED)     # encrypted data doesn't get smaller
    (folder / DATABASE).unlink()
    return target


def restore(backup: Path) -> Path:
    """Swaps in the backup. What was there before is moved to a folder, never deleted. Returns that folder."""
    with zipfile.ZipFile(backup) as z:
        names = z.namelist()
        files = [n for n in names if n.startswith("files/") and n.endswith(".enc") and Path(n).name == n[6:]]
        if not {DATABASE, *KEYS} <= set(names) or len(files) + 1 + len(KEYS) != len(names):
            raise ValueError("This is not a DocuMind backup.")
        before = DATA / f"before-restore-{datetime.now():%Y%m%d-%H%M%S}"
        before.mkdir(parents=True)
        for name in (DATABASE, f"{DATABASE}-wal", f"{DATABASE}-shm", *KEYS, "files", "qdrant"):
            if (DATA / name).exists():
                shutil.move(DATA / name, before / name)
        z.extractall(DATA, [DATABASE, *KEYS, *files])
        FILES.mkdir(exist_ok=True)
    return before


if __name__ == "__main__":
    try:
        kept = restore(Path(sys.argv[1]))
    except (OSError, ValueError, zipfile.BadZipFile) as problem:
        sys.exit(f"  Nothing was changed. {problem}")
    print(f"  Done. What was there before is in {kept}\n  Start DocuMind again with: python manage.py start")
