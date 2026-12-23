"""Starting with Windows, and an icon on the desktop. Both run DocuMind.pyw, which needs no terminal windows."""
import os
import runpy
import subprocess

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from .auth import current_user, db
from .config import DATA, PROJECT
from .db import User, audit

router = APIRouter(prefix="/api/autostart", dependencies=[Depends(current_user)])
WINDOWS = os.name == "nt"
RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"           # Windows starts these when this person signs in
PYTHON, STARTER = PROJECT / ".venv" / "Scripts" / "pythonw.exe", PROJECT / "DocuMind.pyw"
COMMAND = f'"{PYTHON}" "{STARTER}" --quiet'
SHORTCUT = """$s = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'DocuMind.lnk'))
$s.TargetPath = $env:DM_PYTHON; $s.Arguments = '"' + $env:DM_STARTER + '"'; $s.WorkingDirectory = $env:DM_FOLDER; $s.IconLocation = $env:DM_ICON; $s.Save()"""


def _is_on() -> bool:
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as k:
            return winreg.QueryValueEx(k, "DocuMind")[0] == COMMAND
    except OSError:
        return False


@router.get("")
def status():
    return {"available": WINDOWS, "on": WINDOWS and _is_on(), "in_background": bool(os.getenv("DOCUMIND_BACKGROUND"))}


def _only_windows():
    if not WINDOWS:
        raise HTTPException(409, "This only works on Windows.")


class Switch(BaseModel):
    on: bool


@router.put("")
def switch(body: Switch, user: User = Depends(current_user), s=Depends(db)):
    _only_windows()
    import winreg
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as k:
        if body.on:
            winreg.SetValueEx(k, "DocuMind", 0, winreg.REG_SZ, COMMAND)
        elif _is_on():
            winreg.DeleteValue(k, "DocuMind")
    audit(s, user.username, "start with Windows", "on" if body.on else "off")
    s.commit()
    return status()


@router.post("/icon", status_code=201)
def desktop_icon():
    _only_windows()
    if not make_icon():
        raise HTTPException(500, "Windows didn't let DocuMind make the icon.")
    return {"ok": True}


def make_icon() -> bool:
    icon = DATA / "documind.ico"
    runpy.run_path(str(STARTER))["picture"](256).save(icon)
    made = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", SHORTCUT], capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW,
                          env={**os.environ, "DM_PYTHON": str(PYTHON), "DM_STARTER": str(STARTER), "DM_FOLDER": str(PROJECT), "DM_ICON": str(icon)})
    return not made.returncode


if __name__ == "__main__":                 # python manage.py setup
    if WINDOWS and make_icon():
        print("  There is a DocuMind icon on your desktop now.")
