"""Turns a file into pages of text, remembering where every piece of text sits.

Digital PDF  -> read the text already inside it (exact, instant)
Photo / scan -> clean the image, then OCR (a neural network reads the pixels)
Word file    -> read its paragraphs and tables
"""
import io
import unicodedata
from dataclasses import dataclass, field

import cv2
import docx
import pymupdf
import numpy as np
from PIL import Image

from .config import MAX_PAGES


class BadFile(Exception):
    """The file can't be used. The message is shown to the user."""


@dataclass
class Piece:
    text: str
    box: list[float]          # left, top, right, bottom as fractions of the page (0..1)
    conf: float = 1.0


@dataclass
class PageText:
    pieces: list[Piece] = field(default_factory=list)
    image: bytes | None = None       # JPEG of the page
    text: str = ""
    scanned: bool = False


SIGNATURES = {b"%PDF": "pdf", b"\x89PNG": "image", b"\xff\xd8\xff": "image", b"PK\x03\x04": "docx"}


def sniff(data: bytes) -> str:
    """Decide the type from the file's first bytes, not its name: names can lie."""
    for magic, kind in SIGNATURES.items():
        if data.startswith(magic):
            return kind
    if data[4:8] == b"ftyp" and data[8:12] in (b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx", b"mif1", b"msf1"):
        return "image"                               # HEIC, the photo format of iPhones
    raise BadFile("Only PDF, JPG, PNG, HEIC and Word (.docx) files are supported.")


def photo(data: bytes) -> Image.Image:
    """Opens a photo, also one from an iPhone."""
    if data[4:8] == b"ftyp":
        import pillow_heif
        return pillow_heif.read_heif(data).to_pillow()
    return Image.open(io.BytesIO(data))


# ---------- image cleanup ----------
def clean(img: np.ndarray) -> tuple[np.ndarray, float]:
    """Straighten the page and even out shadows. Returns the image and the tilt it fixed."""
    h, w = img.shape[:2]
    if max(h, w) > 2200:
        scale = 2200 / max(h, w)
        img = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    angle = tilt(img)
    if abs(angle) > 0.3:
        h, w = img.shape[:2]
        m = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1.0)
        img = cv2.warpAffine(img, m, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    # Shadow removal: estimate the paper's brightness everywhere, then divide it out.
    paper = cv2.medianBlur(cv2.dilate(img, np.ones((15, 15), np.uint8)), 41)
    img = cv2.divide(img, paper, scale=255)
    return img, angle


def tilt(img: np.ndarray) -> float:
    """Try small rotations; the straight one makes text rows line up most sharply."""
    grey = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    grey = cv2.resize(grey, None, fx=600 / grey.shape[1], fy=600 / grey.shape[1], interpolation=cv2.INTER_AREA)
    ink = cv2.adaptiveThreshold(grey, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 31, 15)
    h, w = ink.shape

    def sharpness(a):
        m = cv2.getRotationMatrix2D((w / 2, h / 2), a, 1.0)
        rows = cv2.warpAffine(ink, m, (w, h)).sum(axis=1, dtype=np.float64)
        return ((rows[1:] - rows[:-1]) ** 2).sum()

    best = max(np.arange(-8, 8.1, 1), key=sharpness)
    return float(max(np.arange(best - 0.9, best + 0.91, 0.1), key=sharpness))


# ---------- OCR ----------
_engines = {}


def _engine(script: str):
    """Each script (Latin, Devanagari) needs a recognition model trained on it."""
    if script not in _engines:
        from rapidocr import LangRec, ModelType, OCRVersion, RapidOCR
        params = {"Global.log_level": "warning", "Global.text_score": 0.0}   # keep unclear text: we retry it
        if script == "devanagari":
            params |= {"Rec.lang_type": LangRec.DEVANAGARI, "Rec.ocr_version": OCRVersion.PPOCRV5,
                       "Rec.model_type": ModelType.MOBILE}
        else:
            params |= {"Rec.lang_type": LangRec.EN, "Rec.ocr_version": OCRVersion.PPOCRV5,
                       "Rec.model_type": ModelType.MOBILE}
        _engines[script] = RapidOCR(params=params)
    return _engines[script]


def _run_ocr(img, script) -> list[Piece]:
    out = _engine(script)(img)
    if out.boxes is None:
        return []
    h, w = img.shape[:2]
    pieces = []
    for quad, text, score in zip(out.boxes, out.txts, out.scores):
        xs, ys = quad[:, 0] / w, quad[:, 1] / h
        pieces.append(Piece(text, [float(xs.min()), float(ys.min()), float(xs.max()), float(ys.max())], float(score)))
    return pieces


def ocr(img: np.ndarray) -> list[Piece]:
    """Read with the English model, then retry only the unclear pieces with the Hindi model."""
    pieces = _run_ocr(img, "latin")
    h, w = img.shape[:2]
    for p in pieces:
        if p.conf >= 0.9:
            continue
        x0, y0, x1, y1 = p.box
        crop = img[max(0, int(y0 * h) - 3):int(y1 * h) + 3, max(0, int(x0 * w) - 3):int(x1 * w) + 3]
        out = _engine("devanagari")(crop, use_det=False, use_cls=False, use_rec=True)
        if out.txts and out.scores[0] > p.conf and any("\u0900" <= c <= "\u097f" for c in out.txts[0]):
            p.text, p.conf = out.txts[0], float(out.scores[0])
    return [p for p in pieces if p.text.strip() and p.conf >= 0.3]       # the rest is specks and stains


# ---------- layout ----------
def rows_to_text(pieces: list[Piece]) -> str:
    """Join pieces that sit on the same line, so a table row stays one row of text."""
    rows: list[list[Piece]] = []
    for p in sorted(pieces, key=lambda p: (p.box[1] + p.box[3]) / 2):
        middle = (p.box[1] + p.box[3]) / 2
        if rows:
            last = rows[-1][-1].box
            if abs(middle - (last[1] + last[3]) / 2) < 0.5 * min(p.box[3] - p.box[1], last[3] - last[1]):
                rows[-1].append(p)
                continue
        rows.append([p])
    return "\n".join("  ".join(p.text for p in sorted(r, key=lambda p: p.box[0])) for r in rows)


def _jpeg(img: np.ndarray) -> bytes:
    return cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 82])[1].tobytes()


def _read_image(img: np.ndarray) -> tuple[PageText, float]:
    img, angle = clean(img)
    page = PageText(pieces=ocr(img), image=_jpeg(img), scanned=True)
    page.text = rows_to_text(page.pieces)
    return page, angle


def read(data: bytes) -> tuple[list[PageText], str]:
    """Returns the pages, and one line describing what was done."""
    kind = sniff(data)
    if kind == "image":
        try:                                         # OpenCV can't open iPhone photos
            img = cv2.cvtColor(np.asarray(photo(data).convert("RGB")), cv2.COLOR_RGB2BGR) if data[4:8] == b"ftyp" else cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
        except (OSError, ValueError, RuntimeError):
            img = None
        if img is None:
            raise BadFile("This image is damaged and can't be opened.")
        page, angle = _read_image(img)
        pages, note = [page], f"Scan: straightened by {abs(angle):.1f}°, shadows evened out"
    elif kind == "docx":
        pages, note = _read_docx(data), "Word file: text read directly"
    else:
        pages, note = _read_pdf(data)
    if not any(p.text.strip() for p in pages):
        raise BadFile("No readable text was found in this file.")
    return pages, note


def _read_pdf(data: bytes):
    try:
        pdf = pymupdf.open(stream=data, filetype="pdf")
    except Exception as e:
        raise BadFile("This PDF is damaged and can't be opened.") from e
    if pdf.needs_pass:
        raise BadFile("This PDF is password-protected. Remove the password and upload it again.")
    if len(pdf) > MAX_PAGES:
        raise BadFile(f"This PDF has {len(pdf)} pages. The limit is {MAX_PAGES}.")
    pages, scanned = [], 0
    for p in pdf:
        if len(p.get_text().strip()) < 20:          # no text layer: the page is a picture
            pix = p.get_pixmap(dpi=200, alpha=False)
            img = np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width, pix.n)
            pages.append(_read_image(cv2.cvtColor(img, cv2.COLOR_RGB2BGR))[0])
            scanned += 1
            continue
        w, h = p.rect.width, p.rect.height
        page = PageText(image=p.get_pixmap(dpi=110, alpha=False).tobytes("jpeg"))
        for block in p.get_text("dict")["blocks"]:
            for line in block.get("lines", []):
                text = unicodedata.normalize("NFKC", "".join(s["text"] for s in line["spans"])).strip()    # "ﬃ" -> "ffi"
                x0, y0, x1, y1 = line["bbox"]
                if text:
                    page.pieces.append(Piece(text, [x0 / w, y0 / h, x1 / w, y1 / h]))
        page.text = rows_to_text(page.pieces)
        pages.append(page)
    return pages, (f"PDF: {scanned} of {len(pages)} pages needed OCR" if scanned else "Digital PDF: no cleanup needed")


def _read_docx(data: bytes):
    try:
        d = docx.Document(io.BytesIO(data))
    except Exception as e:
        raise BadFile("This Word file is damaged and can't be opened.") from e
    lines = []
    for item in d.iter_inner_content():             # paragraphs and tables, in order
        if hasattr(item, "rows"):
            lines += ["  ".join(c.text.strip() for c in row.cells) for row in item.rows]
        elif item.text.strip():
            lines.append(item.text.strip())
    # Word files have no fixed pages, so the whole file counts as page 1.
    return [PageText(pieces=[Piece(t, [0, 0, 0, 0]) for t in lines], text="\n".join(lines))]
