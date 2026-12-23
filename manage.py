"""Sets up and runs DocuMind. Works with any Python 3.10+; needs nothing installed.

    python manage.py setup            once: packages, models and practice files
    python manage.py start            the backend, on port 8000       (first terminal)
    python manage.py page             the web page, on port 4173      (second terminal)
    python manage.py evaluate         score the models on practice documents
    python manage.py reset-password   put the sign-in password back to the starting one
    python manage.py restore FILE     put back a backup made in Settings

Ctrl+C stops either terminal.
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
BACKEND_PORT, PAGE_PORT = 8000, 4173               # the page's port is set in Frontend/vite.config.ts

ENV = {**os.environ, "OLLAMA_MODELS": str(ROOT / "ollama-models"), "OLLAMA_HOST": OLLAMA_HOST, "PYTHONUTF8": "1",
       "OLLAMA_VULKAN": "1"}                       # lets Ollama use older NVIDIA cards, through Vulkan
ENV.setdefault("LLM_MODEL", "llama3.2:3b")
if (ROOT / "ollama").is_dir():                     # prefer the copy of Ollama in this folder, if there is one
    ENV["PATH"] = f"{ROOT / 'ollama'}{os.pathsep}{ENV.get('PATH', '')}"


# ---------- small helpers ----------
def tool(name: str, help_text: str) -> str:
    return shutil.which(name, path=ENV.get("PATH")) or sys.exit(f"{name} was not found. {help_text}")


def npm() -> str:
    return tool("npm", "Install Node.js 22 or newer from https://nodejs.org and try again.")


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


def need_setup():
    if not PYTHON.exists():
        sys.exit("DocuMind isn't set up yet. Run this first: python manage.py setup")


def need_free_port(port: int, what: str):
    with socket.socket() as s:
        if s.connect_ex(("127.0.0.1", port)) == 0:
            sys.exit(f"Port {port} is already in use. {what} may be running already.")


def title(text: str):
    if WINDOWS:
        ctypes.windll.kernel32.SetConsoleTitleW(text)


def stop(process: subprocess.Popen):
    if process.poll() is not None:
        return
    if WINDOWS:                                    # Ollama starts helper programs of its own; end those too
        subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        process.terminate()
    process.wait(timeout=15)


def serve(command, cwd: Path, address: str, when_ready) -> int:
    """Runs a server in this terminal until Ctrl+C. Calls when_ready() once the address answers."""
    server = subprocess.Popen([str(c) for c in command], cwd=cwd, env=ENV)

    def wait():
        while server.poll() is None:
            if answers(address):
                return when_ready()
            time.sleep(0.5)
    threading.Thread(target=wait, daemon=True).start()
    try:
        return server.wait()
    except KeyboardInterrupt:                      # Ctrl+C reaches the server too: give it time to finish
        try:
            server.wait(timeout=20)
        except (subprocess.TimeoutExpired, KeyboardInterrupt):
            stop(server)
        return 0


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


def build_page(force=False):
    """Installs the page's packages and builds it, each only if something has changed."""
    lock, installed = FRONTEND / "package-lock.json", FRONTEND / "node_modules" / ".package-lock.json"
    if not installed.exists() or installed.stat().st_mtime < lock.stat().st_mtime:
        run(npm(), "ci", "--no-fund", "--no-audit", cwd=FRONTEND)
    built = FRONTEND / "dist" / "index.html"
    sources = [f for folder in ("src", "public") for f in (FRONTEND / folder).rglob("*") if f.is_file()]
    sources += [FRONTEND / n for n in ("index.html", "package.json", "package-lock.json", "vite.config.ts", "tsconfig.json")]
    if force or not built.exists() or built.stat().st_mtime < max(f.stat().st_mtime for f in sources):
        print("Building the web page...")
        run(npm(), "run", "build", "--silent", cwd=FRONTEND)


# ---------- the commands ----------
def setup(_):
    tool("ollama", "Install it from https://ollama.com and try again.")
    npm()
    if not PYTHON.exists():
        run(sys.executable, "-m", "venv", ROOT / ".venv")
    print("[1/5] Installing Python packages...")
    run(PYTHON, "-m", "pip", "install", "--no-cache-dir", "-q", "-r", BACKEND / "requirements.txt")
    print("[2/5] Installing and building the web page...")
    build_page(force=True)
    print("[3/5] Downloading the language model, about 2 GB...")
    with language_model():
        run(tool("ollama", ""), "pull", ENV["LLM_MODEL"])
    print("[4/5] Downloading the search and text recognition models...")
    run(PYTHON, "-m", "scripts.download_models", cwd=BACKEND)
    print("[5/5] Creating practice documents...")
    run(PYTHON, "-m", "scripts.make_samples", cwd=BACKEND)
    if WINDOWS:
        run(PYTHON, "-m", "app.autostart", cwd=BACKEND)
    print("Setup finished. " + ("Open DocuMind with the icon on your desktop, or without it from two terminals here:" if WINDOWS else "Open two terminals here and run one of these in each:") +
          "\n\n    python manage.py start\n    python manage.py page\n\nThen sign in as admin with the password test.")


def start(args):
    need_setup()
    need_free_port(args.port, "The backend")
    title(f"DocuMind backend, port {args.port}")
    api = f"http://127.0.0.1:{args.port}"
    with language_model():
        code = serve([PYTHON, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", args.port], BACKEND, f"{api}/api/health",
                     lambda: print(f"The backend is running at {api} (Ctrl+C stops it). For the page, in another terminal: python manage.py page"))
    sys.exit(code)


def page(args):
    need_free_port(PAGE_PORT, "The page")
    build_page()
    title(f"DocuMind page, port {PAGE_PORT}")      # after the build: npm leaves its own title behind
    address = f"http://127.0.0.1:{PAGE_PORT}"
    node = tool("node", "Install Node.js 22 or newer from https://nodejs.org and try again.")
    sys.exit(serve([node, "node_modules/vite/bin/vite.js", "preview"], FRONTEND, address,
                   lambda: args.no_browser or webbrowser.open(address)))


def evaluate(_):
    need_setup()
    with language_model():
        run(PYTHON, "-m", "eval.run", cwd=BACKEND)


def reset_password(_):
    need_setup()
    run(PYTHON, "-m", "app.auth", cwd=BACKEND)


def restore(args):
    need_setup()
    need_free_port(BACKEND_PORT, "The backend")    # it would keep writing to the data that is being replaced
    run(PYTHON, "-m", "app.backup", Path(args.file).resolve(), cwd=BACKEND)


def main(arguments=None):
    parser = argparse.ArgumentParser(description="Sets up and runs DocuMind.")
    commands = parser.add_subparsers(dest="command", required=True)

    def command(name, function, text):
        sub = commands.add_parser(name, help=text)
        sub.set_defaults(function=function)
        return sub
    command("setup", setup, "install everything (run once)")
    command("start", start, "run the backend").add_argument("--port", type=int, default=BACKEND_PORT)
    command("page", page, "serve the web page").add_argument("--no-browser", action="store_true", help="don't open the browser")
    command("evaluate", evaluate, "score the models on practice documents")
    command("reset-password", reset_password, "put the sign-in password back to the starting one")
    command("restore", restore, "put back a backup made in Settings").add_argument("file", help="the backup zip")
    chosen = parser.parse_args(arguments)
    try:
        chosen.function(chosen)
    except KeyboardInterrupt:
        sys.exit("Stopped.")


if __name__ == "__main__":
    main()
