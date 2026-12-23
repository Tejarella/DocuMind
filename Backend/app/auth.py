"""Login: bcrypt password hashes, and a signed token (JWT) kept in a cookie."""
import time
from datetime import datetime, timedelta, timezone

import bcrypt
import jwt
from fastapi import Depends, HTTPException, Request
from sqlalchemy import select

from .access import can
from .config import JWT_SECRET, TOKEN_HOURS
from .db import Session, User

COOKIE = "documind_token"
_failures: dict[str, list[float]] = {}      # username -> times of recent wrong passwords


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()


_DUMMY = hash_password("not a real password")


def password_problem(p: str) -> str | None:
    if len(p) < 10 or not any(c.isdigit() for c in p) or all(c.isalnum() for c in p):
        return "Use at least 10 characters, including a number and a symbol."
    if len(p.encode()) > 72:
        return "Use at most 72 characters."
    return None


def login(s, username: str, password: str) -> tuple[User, str]:
    username = username.strip().lower()
    recent = [t for t in _failures.get(username, []) if time.time() - t < 300]
    if len(recent) >= 5:
        raise HTTPException(429, "Too many wrong passwords. Wait five minutes and try again.")
    user = s.scalar(select(User).where(User.username == username))
    # Check against a dummy hash for unknown users, so both cases take equally long.
    ok = bcrypt.checkpw(password.encode()[:72], (user.password_hash if user else _DUMMY).encode())
    if not (user and ok):
        _failures[username] = recent + [time.time()]
        raise HTTPException(401, "Wrong username or password.")
    _failures.pop(username, None)
    expires = datetime.now(timezone.utc) + timedelta(hours=TOKEN_HOURS)
    return user, jwt.encode({"sub": str(user.id), "exp": expires}, JWT_SECRET, algorithm="HS256")


def db():
    with Session() as s:
        yield s


def current_user(request: Request, s=Depends(db)) -> User:
    header = request.headers.get("Authorization", "")
    token = header[7:] if header.startswith("Bearer ") else request.cookies.get(COOKIE)
    try:
        user_id = int(jwt.decode(token or "", JWT_SECRET, algorithms=["HS256"])["sub"])
    except jwt.PyJWTError:
        raise HTTPException(401, "Please sign in.")
    user = s.get(User, user_id)          # looked up each time, so a removed user loses access at once
    if not user:
        raise HTTPException(401, "Please sign in.")
    return user


def need(what: str):
    """Use as Depends(need("review")): rejects users whose level lacks that permission."""
    def check(user: User = Depends(current_user)) -> User:
        if not can(user, what):
            raise HTTPException(403, "Your role doesn't allow this.")
        return user
    return check
