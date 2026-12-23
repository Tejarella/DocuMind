"""Downloads the search and OCR models once. After this, no internet is needed."""
import numpy as np

from app import config, reading, search  # noqa: F401  (config must load first)

search._embedder(), search._reranker()
blank = np.full((200, 600, 3), 255, np.uint8)
for script in ("latin", "devanagari"):
    reading._run_ocr(blank, script)
print("  Search and OCR models are ready.")
