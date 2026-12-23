"""Creates the starting departments, and (when run directly) the first accounts.

    python -m app.seed
"""
import secrets

from sqlalchemy import select

from .auth import hash_password
from .db import Department, Role, Session, User, init_db

DEPARTMENTS = {
    "Finance": [("CFO", "head"), ("Finance manager", "manager"), ("Team lead", "lead"), ("Member", "member")],
    "HR": [("CHRO", "head"), ("HR manager", "manager"), ("Member", "member")],
    "Legal": [("General counsel", "head"), ("Legal manager", "manager"), ("Associate", "member")],
    "IT": [("CTO", "head"), ("System admin", "admin"), ("Engineer", "member")],
    "Leadership": [("CEO", "head"), ("Director", "manager")],
}
PEOPLE = [("Meera Iyer", "meera", "IT", "System admin"), ("Priya Sharma", "priya", "Finance", "Finance manager"),
          ("Rahul Kumar", "rahul", "Finance", "Member"), ("Arjun Menon", "arjun", "HR", "HR manager")]


def seed_departments():
    with Session() as s:
        if s.scalar(select(Department)):
            return
        for name, roles in DEPARTMENTS.items():
            s.add(Department(name=name, sees_all=name == "Leadership", roles=[Role(name=r, level=l) for r, l in roles]))
        s.commit()


def seed_people() -> str | None:
    """Adds four practice accounts with one random password. Does nothing if accounts exist."""
    with Session() as s:
        if s.scalar(select(User)):
            return None
        password = f"docu-{secrets.token_hex(4)}-{secrets.randbelow(90) + 10}"
        hashed = hash_password(password)
        for name, username, dept, role in PEOPLE:
            r = s.scalar(select(Role).join(Department).where(Department.name == dept, Role.name == role))
            s.add(User(name=name, username=username, password_hash=hashed, role_id=r.id))
        s.commit()
        return password


if __name__ == "__main__":
    init_db()
    seed_departments()
    password = seed_people()
    if password:
        print("\n  Practice accounts created. All four use this password (write it down):\n")
        print(f"      {password}\n")
        for name, username, dept, role in PEOPLE:
            print(f"      {username:<8} {name}, {role} in {dept}")
        print()
    else:
        print("  Accounts already exist. Nothing changed.")
