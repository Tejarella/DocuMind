"""Sets a new password for one account. Run it with: python manage.py reset-password"""
from getpass import getpass

from sqlalchemy import select

from .auth import hash_password, password_problem
from .db import Session, User, audit, init_db


def reset(username: str, password: str) -> str | None:
    """Returns a problem to show, or None if the password was changed."""
    if problem := password_problem(password):
        return problem
    with Session() as s:
        user = s.scalar(select(User).where(User.username == username.strip().lower()))
        if not user:
            return "There is no account with that username."
        user.password_hash = hash_password(password)
        audit(s, user.username, "password reset")
        s.commit()
    return None


if __name__ == "__main__":
    init_db()
    with Session() as s:
        names = s.scalars(select(User.username)).all()
    if not names:
        raise SystemExit("  No accounts yet. Run this first: python manage.py setup")
    print("  Accounts:", ", ".join(names))
    username = input("  Username to change: ")
    print("  Use at least 10 characters, with a number and a symbol. Nothing appears while you type: that is normal.")
    while True:
        password = getpass("  New password: ")
        if password != getpass("  Same password again: "):
            print("  Those were different. Try again.")
            continue
        problem = reset(username, password)
        if not problem:
            print(f"  Done. Sign in as {username.strip().lower()} with the new password.")
            break
        print(" ", problem)
        if "account" in problem:
            username = input("  Username to change: ")
