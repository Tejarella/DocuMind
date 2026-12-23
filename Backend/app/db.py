"""Database tables. Each class is one table; each attribute is one column."""
from datetime import date, datetime

from sqlalchemy import JSON, Date, ForeignKey, String, Text, create_engine, event
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship, sessionmaker

from .config import DATABASE_URL

engine = create_engine(DATABASE_URL)
Session = sessionmaker(engine, expire_on_commit=False)

if DATABASE_URL.startswith("sqlite"):
    @event.listens_for(engine, "connect")
    def _pragmas(conn, _):
        conn.execute("PRAGMA journal_mode=WAL")      # lets reads and writes overlap
        conn.execute("PRAGMA busy_timeout=10000")
        conn.execute("PRAGMA foreign_keys=ON")


class Base(DeclarativeBase):
    pass


class Department(Base):
    __tablename__ = "departments"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(60), unique=True)
    sees_all: Mapped[bool] = mapped_column(default=False)
    roles: Mapped[list["Role"]] = relationship(cascade="all, delete-orphan", order_by="Role.id")


class Role(Base):
    __tablename__ = "roles"
    id: Mapped[int] = mapped_column(primary_key=True)
    department_id: Mapped[int] = mapped_column(ForeignKey("departments.id"))
    name: Mapped[str] = mapped_column(String(60))
    level: Mapped[str] = mapped_column(String(20))   # a key of access.LEVELS
    department: Mapped[Department] = relationship(back_populates="roles")


class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(80))
    username: Mapped[str] = mapped_column(String(30), unique=True)
    password_hash: Mapped[str]
    role_id: Mapped[int] = mapped_column(ForeignKey("roles.id"))
    role: Mapped[Role] = relationship()


class Document(Base):
    __tablename__ = "documents"
    id: Mapped[int] = mapped_column(primary_key=True)
    filename: Mapped[str]
    name: Mapped[str]                                # friendly name shown on screen
    sha256: Mapped[str] = mapped_column(index=True)  # fingerprint, to spot repeat uploads
    kind: Mapped[str] = mapped_column(default="")    # invoice, contract, policy, other
    status: Mapped[str] = mapped_column(default="queued")  # queued, processing, in_review, ready, failed
    error: Mapped[str] = mapped_column(default="")
    departments: Mapped[list] = mapped_column(JSON)  # who may see it, e.g. ["Finance"]
    restricted: Mapped[bool] = mapped_column(default=False)
    superseded: Mapped[bool] = mapped_column(default=False)
    steps: Mapped[list] = mapped_column(JSON, default=list)
    uploaded_by: Mapped[int | None]
    created_at: Mapped[datetime] = mapped_column(default=datetime.now)
    pages: Mapped[list["Page"]] = relationship(cascade="all, delete-orphan", order_by="Page.number")
    clauses: Mapped[list["Clause"]] = relationship(cascade="all, delete-orphan", order_by="Clause.id")
    chunks: Mapped[list["Chunk"]] = relationship(cascade="all, delete-orphan")
    flags: Mapped[list["Flag"]] = relationship(cascade="all, delete-orphan", back_populates="document")
    invoice: Mapped["Invoice | None"] = relationship(cascade="all, delete-orphan", back_populates="document")


class Page(Base):
    __tablename__ = "pages"
    id: Mapped[int] = mapped_column(primary_key=True)
    document_id: Mapped[int] = mapped_column(ForeignKey("documents.id"))
    number: Mapped[int]
    text: Mapped[str] = mapped_column(Text)          # personal data already masked


class Invoice(Base):
    __tablename__ = "invoices"
    id: Mapped[int] = mapped_column(primary_key=True)
    document_id: Mapped[int] = mapped_column(ForeignKey("documents.id"), unique=True)
    vendor: Mapped[str | None]
    gstin: Mapped[str | None]
    invoice_no: Mapped[str | None]
    invoice_date: Mapped[date | None] = mapped_column(Date)
    subtotal: Mapped[float | None]
    tax: Mapped[float | None]
    total: Mapped[float | None]
    items: Mapped[list] = mapped_column(JSON, default=list)
    confidence: Mapped[dict] = mapped_column(JSON, default=dict)   # field -> 0..1
    boxes: Mapped[dict] = mapped_column(JSON, default=dict)        # field -> place on the page
    checks: Mapped[list] = mapped_column(JSON, default=list)
    account_hash: Mapped[str | None]                 # one-way hash: compare without storing
    account_last4: Mapped[str | None]
    document: Mapped[Document] = relationship(back_populates="invoice")


class Clause(Base):
    __tablename__ = "clauses"
    id: Mapped[int] = mapped_column(primary_key=True)
    document_id: Mapped[int] = mapped_column(ForeignKey("documents.id"))
    number: Mapped[str]
    page: Mapped[int]
    text: Mapped[str] = mapped_column(Text)
    risk: Mapped[str] = mapped_column(default="")    # high, med, low or empty
    title: Mapped[str] = mapped_column(default="")
    why: Mapped[str] = mapped_column(default="")
    fix: Mapped[str] = mapped_column(default="")


class Chunk(Base):
    __tablename__ = "chunks"
    id: Mapped[int] = mapped_column(primary_key=True)
    document_id: Mapped[int] = mapped_column(ForeignKey("documents.id"), index=True)
    page: Mapped[int]
    text: Mapped[str] = mapped_column(Text)


class Flag(Base):
    """Something odd about an invoice."""
    __tablename__ = "flags"
    id: Mapped[int] = mapped_column(primary_key=True)
    document_id: Mapped[int] = mapped_column(ForeignKey("documents.id"))
    kind: Mapped[str]
    severity: Mapped[str]
    detail: Mapped[str]
    status: Mapped[str] = mapped_column(default="open")   # open, fine, held
    document: Mapped[Document] = relationship(back_populates="flags")


class Feedback(Base):
    """Reviewer corrections and answer ratings: tomorrow's training data."""
    __tablename__ = "feedback"
    id: Mapped[int] = mapped_column(primary_key=True)
    kind: Mapped[str]                                # field or answer
    document_id: Mapped[int | None]
    trace_id: Mapped[int | None]
    field: Mapped[str] = mapped_column(default="")
    predicted: Mapped[str] = mapped_column(default="")
    corrected: Mapped[str] = mapped_column(default="")
    user_id: Mapped[int]
    created_at: Mapped[datetime] = mapped_column(default=datetime.now)


class TraceRow(Base):
    __tablename__ = "traces"
    id: Mapped[int] = mapped_column(primary_key=True)
    kind: Mapped[str]                                # question or document
    title: Mapped[str]
    outcome: Mapped[str]                             # ok, blocked, not_found, error
    total_ms: Mapped[int]
    spans: Mapped[list] = mapped_column(JSON)
    user_id: Mapped[int | None]
    created_at: Mapped[datetime] = mapped_column(default=datetime.now)


class RagSession(Base):
    """Questions one person asked in one sitting. See history.py."""
    __tablename__ = "rag_sessions"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)    # a UUID, also the name of its JSON file
    user_id: Mapped[int] = mapped_column(index=True)
    username: Mapped[str]                            # kept, so the history still reads well if the account is removed
    started_at: Mapped[datetime]
    last_at: Mapped[datetime]
    turns: Mapped[list["RagTurn"]] = relationship(cascade="all, delete-orphan", order_by="RagTurn.id")


class RagTurn(Base):
    __tablename__ = "rag_turns"
    id: Mapped[int] = mapped_column(primary_key=True)
    session_id: Mapped[str] = mapped_column(ForeignKey("rag_sessions.id"), index=True)
    question: Mapped[str] = mapped_column(Text)      # personal data already masked
    result: Mapped[dict] = mapped_column(JSON)       # the answer with its sources, as sent to the browser
    created_at: Mapped[datetime]


class Audit(Base):
    __tablename__ = "audit"
    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str]
    action: Mapped[str]
    detail: Mapped[str] = mapped_column(default="")
    created_at: Mapped[datetime] = mapped_column(default=datetime.now)


class Setting(Base):
    __tablename__ = "settings"
    key: Mapped[str] = mapped_column(primary_key=True)
    value: Mapped[str]


def init_db():
    Base.metadata.create_all(engine)


def get_setting(s, key, default):
    row = s.get(Setting, key)
    return row.value if row else default


def audit(s, username, action, detail=""):
    s.add(Audit(username=username, action=action, detail=detail))
