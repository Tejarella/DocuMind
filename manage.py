"""Sets up and runs DocuMind. Works with any Python 3.10+; needs nothing installed.

    python manage.py setup            once: packages, models, practice files and accounts
    python manage.py start            run DocuMind (Ctrl+C stops it)
    python manage.py evaluate         score the models on practice documents
    python manage.py reset-password   choose a new password for an account
"""
import argparse
import ctypes
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BACKEND, FRONTEND = ROOT / "Backend", ROOT / "Frontend"
WINDOWS = os.name == "nt"
PYTHON = ROOT / ".venv" / ("Scripts/python.exe" if WINDOWS else "bin/python")
OLLAMA_HOST = "127.0.0.1:11435"

ENV = {**os.environ, "OLLAMA_MODELS": str(ROOT / "ollama-models"), "OLLAMA_HOST": OLLAMA_HOST, "PYTHONUTF8": "1",
       "OLLAMA_VULKAN": "1"}                       # lets Ollama use older NVIDIA cards, through Vulkan
ENV.setdefault("LLM_MODEL", "llama3.2:3b")
if (ROOT / "ollama").is_dir():                     # prefer the copy of Ollama in this folder, if there is one
    ENV["PATH"] = f"{ROOT / 'ollama'}{os.pathsep}{ENV.get('PATH', '')}"


def tool(name: str, help_text: str) -> str:
    return shutil.which(name, path=ENV.get("PATH")) or sys.exit(f"{name} was not found. {help_text}")


def run(*command, cwd=ROOT):
    code = subprocess.run([str(c) for c in command], cwd=cwd, env=ENV).returncode
    if code:
        sys.exit(f"That step failed (code {code}). See the messages above.")


def answers(url: str) -> bool:
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(url, timeout=2):
            return True
    except OSError:
        return False


@contextmanager
def language_model():
    """Runs this project's Ollama while the block runs. One that is already running is used and left alone."""
    url, started = f"http://{OLLAMA_HOST}/api/tags", None
    try:
        if not answers(url):
            ollama = tool("ollama", "Install it from https://ollama.com and try again.")
            log = BACKEND / "data" / "ollama.log"
            log.parent.mkdir(parents=True, exist_ok=True)
            with log.open("wb") as out:
                # Its own group: Ctrl+C reaches DocuMind first, which then stops the model. Closing the window stops both.
                started = subprocess.Popen([ollama, "serve"], env=ENV, stdout=out, stderr=out, stdin=subprocess.DEVNULL,
                                           **({"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if WINDOWS else {"start_new_session": True}))
            for _ in range(60):
                if answers(url) or started.poll() is not None:
                    break
                time.sleep(0.5)
            if not answers(url):
                sys.exit(f"The language model did not start. Details are in {log}")
        yield
    finally:
        if started:
            stop(started)


def stop(process: subprocess.Popen):
    if process.poll() is not None:
        return
    if WINDOWS:                                    # Ollama starts helper programs of its own; end those too
        subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        process.terminate()
    process.wait(timeout=15)


def build_page(force=False):
    """Builds the web page if it is missing or its code has changed."""
    built = FRONTEND / "dist" / "index.html"
    sources = [f for folder in ("src", "public") for f in (FRONTEND / folder).rglob("*") if f.is_file()]
    sources += [FRONTEND / n for n in ("index.html", "package.json", "package-lock.json", "vite.config.ts", "tsconfig.json")]
    if not force and built.exists() and built.stat().st_mtime >= max(f.stat().st_mtime for f in sources):
        return
    npm = tool("npm", "Install Node.js 22 or newer from https://nodejs.org and try again.")
    lock, installed = FRONTEND / "package-lock.json", FRONTEND / "node_modules" / ".package-lock.json"
    if not installed.exists() or installed.stat().st_mtime < lock.stat().st_mtime:
        run(npm, "ci", "--no-fund", "--no-audit", cwd=FRONTEND)
    print("Building the web page...")
    run(npm, "run", "build", "--silent", cwd=FRONTEND)


def need_setup():
    if not PYTHON.exists():
        sys.exit("DocuMind isn't set up yet. Run this first: python manage.py setup")


def setup(_):
    tool("ollama", "Install it from https://ollama.com and try again.")
    tool("npm", "Install Node.js 22 or newer from https://nodejs.org and try again.")
    if not PYTHON.exists():
        run(sys.executable, "-m", "venv", ROOT / ".venv")
    print("[1/5] Installing Python packages...")
    run(PYTHON, "-m", "pip", "install", "--no-cache-dir", "-q", "-r", BACKEND / "requirements.txt")
    print("[2/5] Building the web page...")
    build_page(force=True)
    print("[3/5] Downloading the language model, about 2 GB...")
    with language_model():
        run(tool("ollama", ""), "pull", ENV["LLM_MODEL"])
    print("[4/5] Downloading the search and text recognition models...")
    run(PYTHON, "-m", "scripts.download_models", cwd=BACKEND)
    print("[5/5] Creating practice documents and accounts...")
    run(PYTHON, "-m", "scripts.make_samples", cwd=BACKEND)
    run(PYTHON, "-m", "app.seed", cwd=BACKEND)
    print("Setup finished. Start DocuMind with: python manage.py start")


def start(args):
    need_setup()
    with socket.socket() as s:
        if s.connect_ex(("127.0.0.1", args.port)) == 0:
            sys.exit(f"Port {args.port} is already in use. DocuMind may be running already: http://127.0.0.1:{args.port}")
    build_page()
    if WINDOWS:
        ctypes.windll.kernel32.SetConsoleTitleW(f"DocuMind, port {args.port}")      # npm leaves its own title behind
    page = f"http://127.0.0.1:{args.port}"
    with language_model():
        server = subprocess.Popen([str(PYTHON), "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(args.port)],
                                  cwd=BACKEND, env=ENV)
        if not args.no_browser:
            threading.Thread(target=open_when_ready, args=(server, page), daemon=True).start()
        try:
            code = server.wait()
        except KeyboardInterrupt:                  # Ctrl+C reaches the server too: give it time to finish
            try:
                code = server.wait(timeout=20)
            except (subprocess.TimeoutExpired, KeyboardInterrupt):
                stop(server)
            code = 0
    sys.exit(code)


def open_when_ready(server, page):
    while server.poll() is None:
        if answers(f"{page}/api/health"):
            print(f"DocuMind is running at {page}  (Ctrl+C stops it)")
            webbrowser.open(page)
            return
        time.sleep(0.5)


def evaluate(_):
    need_setup()
    with language_model():
        run(PYTHON, "-m", "eval.run", cwd=BACKEND)


def reset_password(_):
    need_setup()
    run(PYTHON, "-m", "app.reset_password", cwd=BACKEND)


def main(arguments=None):
    parser = argparse.ArgumentParser(description="Sets up and runs DocuMind.")
    commands = parser.add_subparsers(dest="command", required=True)
    for name, function, text in (("setup", setup, "install everything (run once)"), ("start", start, "run DocuMind"),
                                 ("evaluate", evaluate, "score the models on practice documents"),
                                 ("reset-password", reset_password, "choose a new password for an account")):
        sub = commands.add_parser(name, help=text)
        sub.set_defaults(function=function)
        if name == "start":
            sub.add_argument("--port", type=int, default=8000)
            sub.add_argument("--no-browser", action="store_true", help="don't open the browser")
    chosen = parser.parse_args(arguments)
    try:
        chosen.function(chosen)
    except KeyboardInterrupt:
        sys.exit("Stopped.")


if __name__ == "__main__":
    main()
