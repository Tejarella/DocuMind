"""DocuMind without terminal windows: double-click this file. An icon next to the clock opens or stops it.

It runs the same two commands as the terminals (manage.py start, manage.py page) without a window, and starts them again if they
stop by themselves. What they print goes to Backend/data/logs. Windows only.

    --quiet    don't open the page: used when it starts with Windows (see autostart.py)
"""
import ctypes
import os
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PYTHON = ROOT / ".venv/Scripts/python.exe"
DATA = Path(os.getenv("DOCUMIND_DATA") or ROOT / "Backend/data")
PAGE = "http://127.0.0.1:4173"
PARTS = {"backend": (["start"], "http://127.0.0.1:8000/api/health"), "page": (["page", "--no-browser"], PAGE)}
NO_WINDOW = 0x08000000                       # they get a console that isn't shown, and what they start shares it
# Presses Ctrl+C in the hidden console of a process. It has to be a separate program: it would stop the one that does it.
CTRL_C = "import ctypes,sys,time;k=ctypes.windll.kernel32;k.FreeConsole();k.AttachConsole(int(sys.argv[1])) and (k.SetConsoleCtrlHandler(None,1),k.GenerateConsoleCtrlEvent(0,0),time.sleep(1))"


def answers(url: str) -> bool:
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(url, timeout=4):
            return True
    except OSError:
        return False


class Runner:
    def __init__(self, tell):
        ctypes.windll.kernel32.SetConsoleCtrlHandler(None, 0)    # "ignore Ctrl+C" is passed on to what we start: make sure it is off
        self.tell, self.running, self.stopped, self.crashes = tell, {}, False, []

    def start(self, name: str):
        """Starts one part, unless it is already running somewhere else, such as in a terminal."""
        command, url = PARTS[name]
        if answers(url):
            return
        log = DATA / "logs" / f"{name}.log"
        log.parent.mkdir(parents=True, exist_ok=True)
        if log.exists() and log.stat().st_size > 1_000_000:
            log.replace(log.with_suffix(".old.log"))
        with log.open("ab") as out:
            self.running[name] = subprocess.Popen([PYTHON, "manage.py", *command], cwd=ROOT, stdin=subprocess.DEVNULL, stdout=out, stderr=out, creationflags=NO_WINDOW,
                                                  env={**os.environ, "DOCUMIND_BACKGROUND": "1", "PYTHONUTF8": "1", "PYTHONUNBUFFERED": "1"})

    def end(self, name: str):
        process = self.running.pop(name, None)
        if not process or process.poll() is not None:
            return
        subprocess.run([PYTHON, "-c", CTRL_C, str(process.pid)], creationflags=NO_WINDOW)
        try:
            process.wait(30)
        except subprocess.TimeoutExpired:
            subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"], creationflags=NO_WINDOW, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def restore_if_asked(self):
        """Someone chose a backup in Settings. It can only be put back while the backend isn't running."""
        note = DATA / "restore.txt"
        if not note.exists() or "backend" not in self.running:
            return
        chosen = note.read_text(encoding="utf-8")
        self.end("backend")
        done = subprocess.run([PYTHON, "manage.py", "restore", chosen], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", env={**os.environ, "PYTHONUTF8": "1"}, creationflags=NO_WINDOW)
        note.unlink()
        (DATA / "logs" / "restore.log").write_text(f"{datetime.now():%Y-%m-%d %H:%M} {chosen}\n{done.stdout}{done.stderr}", encoding="utf-8")
        self.tell("The backup has been put back." if done.returncode == 0 else "The backup could not be put back. Nothing was changed.")
        self.start("backend")

    def watch(self):
        while not self.stopped:
            time.sleep(1)
            try:
                self.restore_if_asked()
                for name, process in list(self.running.items()):
                    if process.poll() is None or self.stopped:
                        continue
                    self.crashes = [t for t in self.crashes if time.time() - t < 300] + [time.time()]
                    del self.running[name]
                    if len(self.crashes) > 3:
                        return self.tell(f"DocuMind keeps stopping. The reason is in {DATA / 'logs' / name}.log")
                    self.start(name)
            except Exception as e:
                self.tell(f"DocuMind has a problem: {e}")

    def stop(self):
        self.stopped = True
        for name in list(self.running):
            self.end(name)


def picture(size=64):
    from PIL import Image, ImageDraw, ImageFont
    img = Image.new("RGBA", (size, size))
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle((0, 0, size - 1, size - 1), size // 5, fill="#08775a")
    draw.text((size / 2, size / 2), "D", fill="white", font=ImageFont.load_default(size * 0.68), anchor="mm")
    return img


def main():
    quiet = "--quiet" in sys.argv
    if not PYTHON.exists():
        return ctypes.windll.user32.MessageBoxW(None, "DocuMind isn't set up yet. Open a terminal in its folder and run:\n\npython manage.py setup", "DocuMind", 0x40)
    if Path(sys.prefix).resolve() != PYTHON.parent.parent:       # double-clicked: this may be another Python, without the packages
        return subprocess.Popen([PYTHON.with_name("pythonw.exe"), __file__, *sys.argv[1:]], cwd=ROOT)
    ctypes.windll.kernel32.CreateMutexW(None, False, "DocuMind-running")
    if ctypes.windll.kernel32.GetLastError() == 183:             # it is running: only show the page
        return quiet or webbrowser.open(PAGE)

    import pystray
    icon = pystray.Icon("DocuMind", picture(), "DocuMind is starting")
    runner = Runner(lambda text: icon.notify(text, "DocuMind"))

    def begin(_):
        icon.visible = True
        for name in PARTS:
            runner.start(name)
        threading.Thread(target=runner.watch, daemon=True).start()
        for _ in range(240):                                     # the first start may build the page
            if runner.stopped or all(answers(url) for _, url in PARTS.values()):
                break
            time.sleep(0.5)
        else:
            return icon.notify(f"DocuMind hasn't started yet. Its messages are in {DATA / 'logs'}", "DocuMind")
        icon.title = "DocuMind"
        if not quiet and not runner.stopped:
            webbrowser.open(PAGE)

    def stop():
        icon.title = "DocuMind is stopping"
        runner.stop()
        icon.stop()
    icon.menu = pystray.Menu(pystray.MenuItem("Open DocuMind", lambda: webbrowser.open(PAGE), default=True), pystray.MenuItem("Stop DocuMind", stop))
    icon.run(begin)


if __name__ == "__main__":
    main()
