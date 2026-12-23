"""Who may do what, and who may see which document.

can_see() is the ONLY place that decides document visibility. The document list,
search, invoice questions and page images all go through it.
"""
from sqlalchemy import select

from .db import Document, User

LEVELS = {
    "head": {"name": "Department head", "can": {"read", "upload", "review", "originals", "flags", "resolve", "restricted"}},
    "manager": {"name": "Manager", "can": {"read", "upload", "review", "originals", "flags", "resolve"}},
    "lead": {"name": "Team lead", "can": {"read", "upload", "review", "originals", "flags"}},
    "member": {"name": "Member", "can": {"read", "upload"}},
    "viewer": {"name": "Viewer", "can": {"read"}},
    # An admin runs the system but does not get to read company documents.
    "admin": {"name": "System admin", "can": {"admin"}},
}


def can(user: User, what: str) -> bool:
    return what in LEVELS[user.role.level]["can"]


def can_see(user: User, doc: Document) -> bool:
    if not can(user, "read"):
        return False
    if doc.restricted and not can(user, "restricted"):
        return False
    dept = user.role.department
    return dept.sees_all or "Everyone" in doc.departments or dept.name in doc.departments


def visible_docs(s, user: User) -> list[Document]:
    docs = s.scalars(select(Document).order_by(Document.id.desc())).all()
    return [d for d in docs if can_see(user, d)]
