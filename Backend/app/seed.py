"""Creates the starting departments, and (when run directly) the first accounts.

    python -m app.seed

If the project folder has a .env file, the accounts take their names and password from it.
Run this again after editing .env, and the existing accounts are updated to match.
"""
import re
import secrets

from sqlalchemy import select

from .auth import hash_password
from .config import PROJECT
from .db import Department, Role, Session, User, audit, init_db

DEPARTMENTS = {
    "Finance": [("CFO", "head"), ("Finance manager", "manager"), ("Team lead", "lead"), ("Member", "member")],
    "HR": [("CHRO", "head"), ("HR manager", "manager"), ("Member", "member")],
    "Legal": [("General counsel", "head"), ("Legal manager", "manager"), ("Associate", "member")],
    "IT": [("CTO", "head"), ("System admin", "admin"), ("Engineer", "member")],
    "Leadership": [("CEO", "head"), ("Director", "manager")],
}
PEOPLE = [("Meera Iyer", "meera", "IT", "System admin"), ("Priya Sharma", "priya", "Finance", "Finance manager"),
          ("Rahul Kumar", "rahul", "Finance", "Member"), ("Arjun Menon", "arjun", "HR", "HR manager")]
ENV_NAMES = ["SYSTEM_ADMIN", "FINANCE_MANAGER", "FINANCE_MEMBER", "HR_MANAGER"]     # in .env, same order as PEOPLE


def read_env(path=PROJECT / ".env") -> dict[str, str]:
    """The NAME=value lines of the .env file. Empty if there is no file."""
    if not path.exists():
        return {}
    lines = (x.strip() for x in path.read_text(encoding="utf-8-sig").splitlines())
    pairs = (x.partition("=") for x in lines if "=" in x and not x.startswith("#"))
    return {k.strip(): v.strip() for k, _, v in pairs}


def people_from(env: dict[str, str]) -> list[tuple]:
    """PEOPLE, with the usernames and full names from .env where it gives them."""
    people = []
    for key, (name, username, dept, role) in zip(ENV_NAMES, PEOPLE):
        if env.get(key):
            username, _, full_name = env[key].partition(",")
            username, name = username.strip().lower(), full_name.strip() or name
            if not re.fullmatch(r"[a-z0-9._]{3,30}", username):
                raise SystemExit(f"  {key} in .env: a username needs 3 to 30 letters, numbers, dots or underscores.")
        people.append((name, username, dept, role))
    if len({p[1] for p in people}) < len(people):
        raise SystemExit("  Two accounts in .env have the same username.")
    return people


def seed_departments():
    with Session() as s:
        if s.scalar(select(Department)):
            return
        for name, roles in DEPARTMENTS.items():
            s.add(Department(name=name, sees_all=name == "Leadership", roles=[Role(name=r, level=l) for r, l in roles]))
        s.commit()


def seed_people(people=PEOPLE, password: str | None = None) -> str | None:
    """Adds four practice accounts with one password, random if not given. Does nothing if accounts exist."""
    with Session() as s:
        if s.scalar(select(User)):
            return None
        password = password or f"docu-{secrets.token_hex(4)}-{secrets.randbelow(90) + 10}"
        hashed = hash_password(password)
        for name, username, dept, role in people:
            r = s.scalar(select(Role).join(Department).where(Department.name == dept, Role.name == role))
            s.add(User(name=name, username=username, password_hash=hashed, role_id=r.id))
        s.commit()
        return password


def update_people(people, password: str | None = None) -> list[str]:
    """Makes the existing practice accounts match .env. Returns what happened, one line per account."""
    report = []
    with Session() as s:
        for name, username, dept, role in people:
            in_role = s.scalars(select(User).join(Role).join(Department).where(Department.name == dept, Role.name == role)).all()
            user = s.scalar(select(User).where(User.username == username))
            if user and user not in in_role:
                report.append(f"{username:<8} skipped: someone who isn't {role} in {dept} has this username")
                continue
            if not user and len(in_role) != 1:            # only rename when it's clear whose account it is
                report.append(f"{username:<8} skipped: {len(in_role)} people are {role} in {dept}, so none was renamed")
                continue
            user = user or in_role[0]
            renamed = f" (was {user.username})" if user.username != username else ""
            user.username, user.name = username, name
            if password:
                user.password_hash = hash_password(password)
            audit(s, username, "account set from .env")
            report.append(f"{username:<8} {name}, {role} in {dept}{renamed}")
        s.commit()
    return report


if __name__ == "__main__":
    init_db()
    seed_departments()
    env = read_env()
    people = people_from(env)
    password = seed_people(people, env.get("PASSWORD"))
    if password:
        print("\n  Practice accounts created. All four use this password (write it down):\n")
        print(f"      {password}\n")
        for name, username, dept, role in people:
            print(f"      {username:<8} {name}, {role} in {dept}")
        print()
    elif env:
        print("\n  Accounts updated from .env" + (", including the password:\n" if env.get("PASSWORD") else ":\n"))
        for line in update_people(people, env.get("PASSWORD")):
            print(f"      {line}")
        print()
    else:
        print("  Accounts already exist. Nothing changed.")
