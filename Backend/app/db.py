"""Database tables. Each class is one table; each attribute is one column."""
from contextlib import closing
from datetime import date, datetime
from pathlib import Path

from sqlalchemy import JSON, Date, ForeignKey, String, Text, create_engine, event
from sqlalchemy.engine import make_url
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship, sessionmaker

from . import vault
from .config import DATA, DATABASE_URL


def open_engine(url: str):
    """A SQLite file is encrypted (see vault.py). Another database, such as PostgreSQL, looks after that itself."""
    path = make_url(url).database
    if not url.startswith("sqlite") or not path:
        return create_engine(url)
    return create_engine(url, module=vault.sqlite, creator=lambda: vault.connect(path, check_same_thread=False))


engine = open_engine(DATABASE_URL)
Session = sessionmaker(engine, expire_on_commit=False)

if DATABASE_URL.startswith("sqlite"):
    @event.listens_for(engine, "connect")
    def _pragmas(conn, _):
        conn.execute("PRAGMA journal_mode=WAL")      # lets reads and writes overlap
        conn.execute("PRAGMA busy_timeout=10000")
        conn.execute("PRAGMA foreign_keys=ON")


class Base(DeclarativeBase):
    pass


class User(Base):
    """Only the account named in config.py can sign in. Others are kept so old records still show who did what."""
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(30), unique=True)
    name: Mapped[str] = mapped_column(String(80))
    password_hash: Mapped[str] = mapped_column(default="")


class Document(Base):
    __tablename__ = "documents"
    id: Mapped[int] = mapped_column(primary_key=True)
    filename: Mapped[str]
    name: Mapped[str]                                # friendly name shown on screen
    sha256: Mapped[str] = mapped_column(index=True)  # fingerprint, to spot repeat uploads
    kind: Mapped[str] = mapped_column(default="")    # invoice, contract, policy, other
    status: Mapped[str] = mapped_column(default="queued")  # queued, processing, in_review, ready, failed
    error: Mapped[str] = mapped_column(default="")
    superseded: Mapped[bool] = mapped_column(default=False)
    steps: Mapped[list] = mapped_column(JSON, default=list)
    uploaded_by: Mapped[int | None]
    created_at: Mapped[datetime] = mapped_column(default=datetime.now)
    pages: Mapped[list["Page"]] = relationship(cascade="all, delete-orphan", order_by="Page.number")
    clauses: Mapped[list["Clause"]] = relationship(cascade="all, delete-orphan", order_by="Clause.id")
    chunks: Mapped[list["Chunk"]] = relationship(cascade="all, delete-orphan")
    flags: Mapped[list["Flag"]] = relationship(cascade="all, delete-orphan", back_populates="document")
    notices: Mapped[list["Notice"]] = relationship(cascade="all, delete-orphan")
    invoice: Mapped["Invoice | None"] = relationship(cascade="all, delete-orphan", back_populates="document")


class Page(Base):
    __tablename__ = "pages"
    id: Mapped[int] = mapped_column(primary_key=True)
    document_id: Mapped[int] = mapped_column(ForeignKey("documents.id"), index=True)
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
    document_id: Mapped[int] = mapped_column(ForeignKey("documents.id"), index=True)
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
    document_id: Mapped[int] = mapped_column(ForeignKey("documents.id"), index=True)
    kind: Mapped[str]
    severity: Mapped[str]
    detail: Mapped[str]
    status: Mapped[str] = mapped_column(default="open")   # open, fine, held
    document: Mapped[Document] = relationship(back_populates="flags")


class Notice(Base):
    """One line behind the bell."""
    __tablename__ = "notices"
    id: Mapped[int] = mapped_column(primary_key=True)
    kind: Mapped[str] = mapped_column(default="reading")    # reading: what became of a document. Each one has only its latest.
    document_id: Mapped[int | None] = mapped_column(ForeignKey("documents.id"), index=True)
    title: Mapped[str]
    text: Mapped[str]
    tone: Mapped[str]                                # good, warn or bad
    read: Mapped[bool] = mapped_column(default=False)
    created_at: Mapped[datetime] = mapped_column(default=datetime.now)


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
    outcome: Mapped[str]                             # ok, blocked, not_found, stopped, error
    total_ms: Mapped[int]
    spans: Mapped[list] = mapped_column(JSON)
    user_id: Mapped[int | None]
    created_at: Mapped[datetime] = mapped_column(default=datetime.now)


class RagSession(Base):
    """One chat on the Ask page. See history.py."""
    __tablename__ = "rag_sessions"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)    # a UUID, also the name of its JSON file
    title: Mapped[str] = mapped_column(default="")   # empty: the first question is shown instead
    user_id: Mapped[int] = mapped_column(index=True)
    username: Mapped[str]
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
    if engine.dialect.name == "sqlite" and engine.url.database:
        for path in [Path(engine.url.database), *(DATA / "backups").glob("*.db")]:
            vault.encrypt(path)
    upgrade()
    Base.metadata.create_all(engine)
    for table in Base.metadata.sorted_tables:            # indexes added to a table that already existed
        for index in table.indexes:
            index.create(engine, checkfirst=True)


def upgrade():
    """Brings a database from an earlier version up to date. A full copy of it is kept in data/backups first."""
    if engine.dialect.name != "sqlite" or not engine.url.database:
        return
    with closing(vault.connect(engine.url.database, isolation_level=None)) as con:
        def columns(table):
            return {row[1] for row in con.execute(f"PRAGMA table_info({table})")}
        steps = []
        if "departments" in columns("documents"):          # before roles and departments were removed
            steps += ["ALTER TABLE documents DROP COLUMN departments", "ALTER TABLE documents DROP COLUMN restricted"]
        if "role_id" in columns("users"):                  # SQLite can't drop a column that points to another table
            steps += ["ALTER TABLE users RENAME TO old_users",
                      "CREATE TABLE users (id INTEGER NOT NULL PRIMARY KEY, username VARCHAR(30) NOT NULL UNIQUE, "
                      "name VARCHAR(80) NOT NULL, password_hash VARCHAR NOT NULL)",
                      "INSERT INTO users SELECT id, username, name, '' FROM old_users",
                      "DROP TABLE old_users", "DROP TABLE roles", "DROP TABLE departments"]
        if columns("rag_sessions") and "title" not in columns("rag_sessions"):
            steps += ["ALTER TABLE rag_sessions ADD COLUMN title VARCHAR NOT NULL DEFAULT ''"]
        if not steps:
            return
        copy = DATA / "backups" / f"before-upgrade-{datetime.now():%Y%m%d-%H%M%S}.db"
        copy.parent.mkdir(exist_ok=True)
        with closing(vault.connect(copy)) as kept:
            con.backup(kept)
        con.execute("PRAGMA foreign_keys=OFF")
        con.execute("BEGIN IMMEDIATE")
        try:
            for step in steps:
                con.execute(step)
            con.execute("COMMIT")
        except Exception:
            con.execute("ROLLBACK")
            raise


def get_setting(s, key, default):
    row = s.get(Setting, key)
    return row.value if row else default


def audit(s, username, action, detail=""):
    s.add(Audit(username=username, action=action, detail=detail))
