"""Tests use a throwaway data folder. The language model is replaced by a fake, so they run in seconds."""
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ["DOCUMIND_DATA"] = tempfile.mkdtemp(prefix="documind_test_")
os.environ.update(ADMIN_USERNAME="admin", ADMIN_PASSWORD="test")        # whatever the .env file says
