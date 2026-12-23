"""Sign-in: one account, a bcrypt password hash, and a signed token (JWT) kept in a cookie.

    python -m app.auth       puts the password back to the starting one (see config.py)
"""
import hashlib
import time
from datetime import datetime, timedelta, timezone

import bcrypt
import jwt
from fastapi import Depends, HTTPException, Request
from sqlalchemy import select

from .config import ADMIN_PASSWORD, ADMIN_USERNAME, JWT_SECRET, TOKEN_HOURS
from .db import Session, User, audit, init_db

COOKIE = "documind_token"
_failures: list[float] = []                  # times of recent wrong tries


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode()[:72], bcrypt.gensalt()).decode()


def matches(password: str, hashed: str) -> bool:
    return bcrypt.checkpw(password.encode()[:72], hashed.encode())


def the_account(s) -> User:
    return s.scalar(select(User).where(User.username == ADMIN_USERNAME))


def ensure_account(reset=False):
    """Creates the account with the starting password, unless it already has one."""
    with Session() as s:
        user = the_account(s)
        if user and user.password_hash and not reset:
            return
        if not user:
            user = User(username=ADMIN_USERNAME, name=ADMIN_USERNAME.capitalize())
            s.add(user)
        user.password_hash = hash_password(ADMIN_PASSWORD)
        if reset:
            audit(s, user.username, "password reset")
        s.commit()


def _version(user: User) -> str:
    """Goes into the token, so changing the password signs out every other browser."""
    return hashlib.sha256(user.password_hash.encode()).hexdigest()[:16]


def token_for(user: User) -> str:
    expires = datetime.now(timezone.utc) + timedelta(hours=TOKEN_HOURS)
    return jwt.encode({"sub": str(user.id), "exp": expires, "pw": _version(user)}, JWT_SECRET, algorithm="HS256")


def _count_failure(status: int, text: str):
    _failures.append(time.time())
    raise HTTPException(status, text)


def _not_too_many():
    _failures[:] = [t for t in _failures if time.time() - t < 300]
    if len(_failures) >= 5:
        raise HTTPException(429, "Too many wrong passwords. Wait five minutes and try again.")


def login(s, username: str, password: str) -> User:
    _not_too_many()
    user = the_account(s)
    ok = matches(password, user.password_hash)       # checked for a wrong name too, so both take equally long
    if not ok or username.strip().lower() != user.username:
        _count_failure(401, "Wrong username or password.")
    _failures.clear()
    return user


def change_password(s, user: User, current: str, new: str):
    _not_too_many()
    if not matches(current, user.password_hash):
        _count_failure(422, "The current password is wrong.")
    if len(new) < 8:
        raise HTTPException(422, "Use at least 8 characters.")
    if len(new.encode()) > 72:
        raise HTTPException(422, "Use at most 72 characters.")
    user.password_hash = hash_password(new)
    audit(s, user.username, "password changed")
    s.commit()


def db():
    with Session() as s:
        yield s


def current_user(request: Request, s=Depends(db)) -> User:
    try:
        token = jwt.decode(request.cookies.get(COOKIE, ""), JWT_SECRET, algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(401, "Please sign in.")
    user = the_account(s)
    if token["sub"] != str(user.id) or token.get("pw") != _version(user):
        raise HTTPException(401, "Please sign in.")
    return user


if __name__ == "__main__":
    init_db()
    ensure_account(reset=True)
    print(f"  Done. Sign in as {ADMIN_USERNAME} with the starting password: the one in .env, or \"test\" if there is none.")
