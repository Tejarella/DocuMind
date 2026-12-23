"""Photos straight from a phone. The page shows a QR code; the phone opens it, takes the photos and sends them here.

DocuMind normally answers only this computer. This opens one extra address on the local network, for ten minutes, and it can do
nothing but receive photos. The address contains a random code, so nobody can guess it. It isn't encrypted: use your own Wi-Fi.
"""
import io
import logging
import secrets
import socket
import threading
import time
from datetime import datetime

import pymupdf
import segno
import uvicorn
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, UploadFile
from fastapi.responses import HTMLResponse
from PIL import Image, ImageOps

from . import pipeline, reading
from .auth import current_user, db
from .config import MAX_UPLOAD_MB
from .db import Session, User, audit

log = logging.getLogger("documind")
router = APIRouter(prefix="/api/phone", dependencies=[Depends(current_user)])
MINUTES, MOST_PHOTOS, PORTS = 10, 30, range(8010, 8020)
_lock = threading.Lock()
_now: dict = {}                              # the open address, if there is one


def one_pdf(photos: list[bytes]) -> bytes:
    """Several photos as the pages of one document."""
    pdf = pymupdf.open()
    for data in photos:
        with reading.photo(data) as img:
            img = ImageOps.exif_transpose(img).convert("RGB")
            img.thumbnail((2400, 2400))
            out = io.BytesIO()
            img.save(out, "JPEG", quality=88)
            page = pdf.new_page(width=595, height=595 * img.height / img.width)
            page.insert_image(page.rect, stream=out.getvalue())
    return pdf.tobytes()


def _network_address() -> str:
    """This computer's address on the network. Nothing is sent: it only asks Windows which way it would go."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.connect(("10.255.255.255", 1))
        return s.getsockname()[0]


PAGE = """<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DocuMind</title>
<style>body{font:17px/1.5 system-ui,sans-serif;margin:0;padding:24px;max-width:480px;color:#14211d;background:#f6f8f8}h1{font-size:24px;margin:0 0 4px}p{margin:0 0 20px;color:#5a6964}
label.b,button{display:block;width:100%;box-sizing:border-box;padding:16px;margin:0 0 12px;border-radius:12px;border:1px solid #84938d;background:#fff;font:600 17px system-ui;text-align:center;color:#14211d}
button{background:#08775a;border:0;color:#fff}button:disabled{opacity:.5}input[type=file]{display:none}#list{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px}#list img{width:72px;height:96px;object-fit:cover;border-radius:8px}
.one{display:none;gap:10px;align-items:center;margin:0 0 16px}.one input{width:22px;height:22px}</style>
<h1>Add to DocuMind</h1><p id="say" role="status">Take a photo of each page. Good light and a flat page work best.</p><div id="list"></div>
<label class="b">Take a photo<input id="cam" type="file" accept="image/*" capture="environment"></label>
<label class="b">Choose photos<input id="pick" type="file" accept="image/*" multiple></label>
<label class="one" id="oneRow"><input type="checkbox" id="one" checked>These are pages of one document</label>
<button id="send" disabled>Send</button>
<script>let files=[];const $=i=>document.getElementById(i);
function add(e){for(const f of e.target.files){files.push(f);const i=new Image;i.src=URL.createObjectURL(f);i.alt="Page "+files.length;$("list").append(i)}e.target.value="";$("send").disabled=!files.length;$("oneRow").style.display=files.length>1?"flex":"none";$("send").textContent="Send "+files.length+(files.length>1?" photos":" photo")}
$("cam").onchange=$("pick").onchange=add;
$("send").onclick=async()=>{const d=new FormData;files.forEach(f=>d.append("photos",f));$("send").disabled=true;$("say").textContent="Sending…";
try{const r=await fetch(location.pathname+"?together="+(files.length>1&&$("one").checked),{method:"POST",body:d}),t=await r.json();if(!r.ok)throw Error(typeof t.detail=="string"?t.detail:"That didn't work.");files=[];$("list").replaceChildren();$("oneRow").style.display="none";$("send").textContent="Send";$("say").textContent="Sent. You can add another one, or go back to your computer."}
catch(e){$("send").disabled=false;$("say").textContent=e instanceof TypeError?"This computer can't be reached. Scan the code again.":e.message}}</script></html>"""


def _phone_app(code: str, user: User) -> FastAPI:
    """Knows one address, and only shows the page above and receives photos."""
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.get(f"/{code}")
    def page():
        return HTMLResponse(PAGE, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY"})

    @app.post(f"/{code}")
    def receive(request: Request, photos: list[UploadFile], together: bool = False):
        if len(photos) > MOST_PHOTOS:
            raise HTTPException(413, f"Send at most {MOST_PHOTOS} photos at once.")
        data = [p.file.read(MAX_UPLOAD_MB * 1024 * 1024 + 1) for p in photos]
        if any(len(x) > MAX_UPLOAD_MB * 1024 * 1024 for x in data):
            raise HTTPException(413, f"One photo is larger than {MAX_UPLOAD_MB} MB.")
        name, added = f"phone {datetime.now():%d %b %H-%M-%S}", 0
        try:
            if any(reading.sniff(x) != "image" for x in data):
                raise reading.BadFile("Only photos can be sent from here.")
            files = [(f"{name}.pdf", one_pdf(data))] if together and len(data) > 1 else [(f"{name} {n}.jpg", x) for n, x in enumerate(data, 1)]
            with Session() as s:
                for filename, x in files:
                    doc = pipeline.accept(s, filename, x, user.id)
                    audit(s, user.username, "upload from phone", doc.filename)
                    s.commit()
                    added += 1
        except (reading.BadFile, OSError) as e:                      # OSError: a photo that can't be opened
            raise HTTPException(422, str(e) if isinstance(e, reading.BadFile) else "One of these photos can't be opened.")
        _now["received"] = _now.get("received", 0) + added
        return {"added": added}
    return app


def close():
    with _lock:
        if server := _now.get("server"):
            server.should_exit = True
        _now.clear()


def _close_later(server, seconds):
    end = time.monotonic() + seconds
    while time.monotonic() < end and not server.should_exit:
        time.sleep(1)
    if _now.get("server") is server:
        close()


@router.post("", status_code=201)
def open_address(user: User = Depends(current_user), s=Depends(db)):
    close()
    try:
        host = _network_address()
    except OSError:
        raise HTTPException(409, "This computer isn't connected to a network. Join the same Wi-Fi as your phone first.")
    code = secrets.token_urlsafe(24)
    for port in PORTS:
        listener = socket.socket()
        try:
            listener.bind((host, port))
            break
        except OSError:
            listener.close()
    else:
        raise HTTPException(409, "No free port was found for the phone.")
    server = uvicorn.Server(uvicorn.Config(_phone_app(code, user), log_level="warning", access_log=False, timeout_graceful_shutdown=5))
    threading.Thread(target=server.run, args=([listener],), daemon=True).start()
    threading.Thread(target=_close_later, args=(server, MINUTES * 60), daemon=True).start()
    link = f"http://{host}:{port}/{code}"
    with _lock:
        _now.update(server=server, received=0, until=time.time() + MINUTES * 60, link=link, qr=segno.make(link, error="m").svg_data_uri(scale=6, border=2))
    audit(s, user.username, "phone upload opened")
    s.commit()
    return status()


@router.get("")
def status():
    if not _now:
        return {"open": False}
    return {"open": True, "link": _now["link"], "qr": _now["qr"], "received": _now["received"], "seconds_left": max(0, int(_now["until"] - time.time()))}


@router.delete("")
def close_address():
    close()
    return {"open": False}
