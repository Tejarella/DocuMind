"""The web API. Each function below answers one URL. Try them all at http://127.0.0.1:8000/docs"""
import hashlib
import json
import logging
import threading
from contextlib import asynccontextmanager
from datetime import datetime, timedelta

from fastapi import Depends, FastAPI, Form, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from . import extraction, history, llm, pipeline, search, storage
from . import ask as asking
from .access import LEVELS, can, can_see, visible_docs
from .auth import COOKIE, current_user, db, hash_password, login, need, password_problem
from .config import BACKEND, DEFAULT_REVIEW_THRESHOLD, FRONTEND, LLM_MODEL, MAX_UPLOAD_MB, TOKEN_HOURS
from .db import (Audit, Department, Document, Feedback, Flag, Role, Setting, TraceRow, User, audit, get_setting, init_db)
from .reading import BadFile
from .seed import seed_departments


@asynccontextmanager
async def lifespan(_):
    logging.basicConfig(level=logging.INFO)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    init_db()
    seed_departments()
    history.catch_up()
    pipeline.start()
    threading.Thread(target=search.warm_up, daemon=True).start()     # load search models in the background
    yield
    search.close()


app = FastAPI(title="DocuMind", lifespan=lifespan)


@app.exception_handler(llm.LLMUnavailable)
def _llm_down(_, e):
    return JSONResponse({"detail": str(e)}, 503)


@app.get("/api/health")
def health():
    return {"ok": True, "model": LLM_MODEL, "model_ready": llm.is_up(), "waiting": pipeline.jobs.qsize()}


# ---------- login ----------
class LoginIn(BaseModel):
    username: str = Field(max_length=100)
    password: str = Field(max_length=200)


def user_out(u: User):
    return {"id": u.id, "name": u.name, "username": u.username, "department": u.role.department.name,
            "role": u.role.name, "level": LEVELS[u.role.level]["name"], "can": sorted(LEVELS[u.role.level]["can"])}


@app.post("/api/login")
def do_login(body: LoginIn, response: Response, s=Depends(db)):
    user, token = login(s, body.username, body.password)
    # httponly: page scripts can't read it. samesite=strict: other websites can't use it.
    response.set_cookie(COOKIE, token, max_age=TOKEN_HOURS * 3600, httponly=True, samesite="strict")
    audit(s, user.username, "login")
    s.commit()
    return {**user_out(user), "token": token}


@app.post("/api/logout")
def do_logout(response: Response):
    response.delete_cookie(COOKIE)
    return {"ok": True}


@app.get("/api/me")
def me(user: User = Depends(current_user)):
    return user_out(user)


# ---------- documents ----------
def get_doc(s, user, doc_id) -> Document:
    doc = s.get(Document, doc_id)
    if not doc or not can_see(user, doc):
        raise HTTPException(404, "Document not found.")      # same reply either way, so nothing is revealed
    return doc


COMPARED = "Compared with past invoices"                  # the step whose note names an alert


def doc_out(d: Document, user: User):
    alerts, steps = can(user, "flags"), d.steps
    if not alerts:                                        # alerts about invoices are for team leads and above
        steps = [{**x, "note": "", "state": "done" if x["state"] == "warn" else x["state"]} if x["title"] == COMPARED else x
                 for x in steps]
    return {"id": d.id, "name": d.name, "filename": d.filename, "kind": d.kind, "status": d.status, "error": d.error,
            "departments": d.departments, "restricted": d.restricted, "superseded": d.superseded, "steps": steps,
            "created_at": d.created_at, "flags": [f.kind for f in d.flags if alerts and f.status == "open"],
            "on_hold": alerts and any(f.status == "held" for f in d.flags),
            "high_risk": sum(c.risk == "high" for c in d.clauses)}


def invoice_out(i):
    return {**{k: getattr(i, k) for k in ("vendor", "gstin", "invoice_no", "invoice_date", "subtotal", "tax", "total",
                                         "items", "confidence", "boxes", "checks", "account_last4")}}


@app.post("/api/documents", status_code=201)
def upload(file: UploadFile, departments: str = Form("[]"), restricted: bool = Form(False),
           user: User = Depends(need("upload")), s=Depends(db)):
    data = file.file.read(MAX_UPLOAD_MB * 1024 * 1024 + 1)
    try:
        chosen = {str(x) for x in json.loads(departments)}
    except (ValueError, TypeError):
        raise HTTPException(422, "Departments must be a list.")
    known = set(s.scalars(select(Department.name))) | {"Everyone"}
    if not chosen <= known:
        raise HTTPException(422, "Unknown department.")
    if restricted and not can(user, "restricted"):
        raise HTTPException(403, "Only a department head can upload restricted documents.")
    if "Everyone" in chosen:
        chosen = {"Everyone"}
    elif not user.role.department.sees_all or not chosen:
        chosen.add(user.role.department.name)                 # you can always see what you upload
    fingerprint = hashlib.sha256(data).hexdigest()
    for old in s.scalars(select(Document).where(Document.sha256 == fingerprint, Document.status != "failed")):
        if can_see(user, old):
            return {**doc_out(old, user), "seen_before": True}
    try:
        doc = pipeline.accept(s, file.filename or "document", data, sorted(chosen), restricted, user.id)
    except BadFile as e:
        raise HTTPException(422, str(e))
    audit(s, user.username, "upload", doc.filename)
    s.commit()
    return {**doc_out(doc, user), "seen_before": False}


@app.get("/api/documents")
def list_documents(user: User = Depends(need("read")), s=Depends(db)):
    return [doc_out(d, user) for d in visible_docs(s, user)]


@app.get("/api/documents/{doc_id}")
def one_document(doc_id: int, user: User = Depends(need("read")), s=Depends(db)):
    d = get_doc(s, user, doc_id)
    audit(s, user.username, "view", d.name)
    s.commit()
    return {**doc_out(d, user), "pages": [{"number": p.number, "text": p.text} for p in d.pages],
            "invoice": invoice_out(d.invoice) if d.invoice else None,
            "clauses": [{k: getattr(c, k) for k in ("id", "number", "page", "text", "risk", "title", "why", "fix")} for c in d.clauses]}


@app.get("/api/documents/{doc_id}/pages/{n}")
def page_image(doc_id: int, n: int, user: User = Depends(need("originals")), s=Depends(db)):
    """The real page, with nothing masked: team leads and above only."""
    get_doc(s, user, doc_id)
    try:
        return Response(storage.load(f"{doc_id}_page{n}"), media_type="image/jpeg", headers={"Cache-Control": "no-store"})
    except FileNotFoundError:
        raise HTTPException(404, "No picture of this page.")


@app.post("/api/documents/{doc_id}/retry")
def retry(doc_id: int, user: User = Depends(need("upload")), s=Depends(db)):
    d = get_doc(s, user, doc_id)
    if d.status != "failed":
        raise HTTPException(409, "Only failed documents can be retried.")
    d.status, d.steps, d.error = "queued", [], ""
    s.commit()
    pipeline.jobs.put(d.id)
    return doc_out(d, user)


class SupersededIn(BaseModel):
    superseded: bool


@app.post("/api/documents/{doc_id}/superseded")
def set_superseded(doc_id: int, body: SupersededIn, user: User = Depends(need("review")), s=Depends(db)):
    d = get_doc(s, user, doc_id)
    d.superseded = body.superseded
    audit(s, user.username, "superseded" if body.superseded else "current", d.name)
    s.commit()
    history.save_document(d.id)
    return doc_out(d, user)


@app.delete("/api/documents/{doc_id}")
def delete_document(doc_id: int, user: User = Depends(need("resolve")), s=Depends(db)):
    d = get_doc(s, user, doc_id)
    if d.status in ("queued", "processing"):
        raise HTTPException(409, "Wait until processing has finished.")
    audit(s, user.username, "delete", d.name)
    search.remove(d.id)
    s.delete(d)
    s.commit()
    storage.delete_document(doc_id)
    history.delete_document(doc_id)
    return {"ok": True}


# ---------- review queue ----------
class ReviewIn(BaseModel):
    vendor: str = Field(min_length=1, max_length=200)
    gstin: str = Field("", max_length=20)
    invoice_no: str = Field(min_length=1, max_length=60)
    invoice_date: str = Field(max_length=30)
    total: str = Field(max_length=30)


@app.post("/api/documents/{doc_id}/approve")
def approve(doc_id: int, body: ReviewIn, user: User = Depends(need("review")), s=Depends(db)):
    d = get_doc(s, user, doc_id)
    if d.status != "in_review":
        raise HTTPException(409, "This invoice isn't waiting for review.")
    when = extraction.parse_date(body.invoice_date)
    if not when:
        raise HTTPException(422, "Write the date like 04-12-2026.")
    try:
        total = float(body.total.replace(",", "").replace("₹", "").strip())
        if not 0 <= total < 1e12:
            raise ValueError
    except ValueError:
        raise HTTPException(422, "The total must be a number.")
    new = {"vendor": body.vendor.strip(), "gstin": body.gstin.strip().upper() or None,
           "invoice_no": body.invoice_no.strip(), "invoice_date": when, "total": total}
    inv, fixed = d.invoice, 0
    for field, value in new.items():
        before = getattr(inv, field)
        if before != value:
            fixed += 1
            s.add(Feedback(kind="field", document_id=d.id, field=field, predicted=str(before or ""),
                           corrected=str(value or ""), user_id=user.id))
            setattr(inv, field, value)
    inv.confidence = {f: 1.0 for f in extraction.FIELDS}
    inv.checks = extraction.run_checks({k: getattr(inv, k) for k in (*extraction.FIELDS, "items", "subtotal", "tax")})
    d.status = "ready"
    pipeline.name_invoice(d)
    pipeline.check_anomalies(s, d)
    pipeline.index_document(s, d)
    audit(s, user.username, "approve", f"{d.name}, {fixed} corrections")
    s.commit()
    history.save_document(d.id)
    return {"fixed": fixed}


# ---------- anomalies ----------
@app.get("/api/flags")
def flags(user: User = Depends(need("flags")), s=Depends(db)):
    return [{"id": f.id, "doc_id": d.id, "vendor": d.invoice.vendor if d.invoice else d.name, "kind": f.kind,
             "severity": f.severity, "detail": f.detail, "status": f.status}
            for d in visible_docs(s, user) for f in d.flags if f.status != "fine"]


class FlagIn(BaseModel):
    status: str = Field(pattern="^(fine|held)$")


@app.post("/api/flags/{flag_id}")
def resolve_flag(flag_id: int, body: FlagIn, user: User = Depends(need("resolve")), s=Depends(db)):
    f = s.get(Flag, flag_id)
    if not f or not can_see(user, f.document):
        raise HTTPException(404, "Not found.")
    f.status = body.status
    audit(s, user.username, f"flag {body.status}", f"{f.kind}: {f.document.name}")
    s.commit()
    history.save_document(f.document_id)
    return {"ok": True}


# ---------- questions ----------
class AskIn(BaseModel):
    question: str = Field(min_length=2, max_length=500)
    new_session: bool = False            # true: start a new session instead of continuing the current one


@app.post("/api/ask")
def ask(body: AskIn, user: User = Depends(need("read")), s=Depends(db)):
    try:
        result = asking.answer(s, user, body.question)
    except llm.LLMUnavailable as e:
        history.record_question(user, body.question, {"kind": "error", "text": str(e)}, body.new_session)
        raise
    if result["kind"] == "blocked":
        audit(s, user.username, "blocked question", f"trace {result['trace_id']}")
        s.commit()
    return {**result, "session_id": history.record_question(user, body.question, result, body.new_session)}


class RateIn(BaseModel):
    trace_id: int
    helpful: bool


@app.post("/api/rate")
def rate(body: RateIn, user: User = Depends(need("read")), s=Depends(db)):
    t = s.get(TraceRow, body.trace_id)
    if not t or t.user_id != user.id:
        raise HTTPException(404, "Not found.")
    s.add(Feedback(kind="answer", trace_id=t.id, field=t.title, corrected="helpful" if body.helpful else "not helpful", user_id=user.id))
    s.commit()
    return {"ok": True}


# ---------- overview, traces, evaluation ----------
@app.get("/api/overview")
def overview(user: User = Depends(current_user), s=Depends(db)):
    docs = visible_docs(s, user)
    invoices = [d.invoice for d in docs if d.invoice]
    week = datetime.now() - timedelta(days=7)
    confs = [min(i.confidence.values()) for i in invoices if i.confidence]
    mine = [] if can(user, "admin") else [TraceRow.user_id == user.id]      # admins see totals for everyone
    asked = s.execute(select(TraceRow.outcome, TraceRow.total_ms).where(TraceRow.kind == "question", TraceRow.created_at > week, *mine)).all()
    times = [ms for o, ms in asked if o == "ok"]
    return {"documents": len(docs), "this_week": sum(d.created_at > week for d in docs),
            "in_review": sum(d.status == "in_review" for d in docs), "failed": sum(d.status == "failed" for d in docs),
            "confidence": round(sum(confs) / len(confs), 2) if confs else None,
            "answer_seconds": round(sum(times) / len(times) / 1000, 1) if times else None,
            "blocked": sum(o == "blocked" for o, _ in asked),
            # Only what this person can do something about, so it matches their review page.
            "attention": [doc_out(d, user) for d in docs if d.status == "failed"
                          or (d.status == "in_review" and can(user, "review"))
                          or (not d.superseded and any(c.risk == "high" for c in d.clauses))
                          or (can(user, "flags") and any(f.status == "open" for f in d.flags))][:8],
            "recent": [doc_out(d, user) for d in docs[:6]]}


@app.get("/api/traces")
def traces(user: User = Depends(current_user), s=Depends(db)):
    q = select(TraceRow).order_by(TraceRow.id.desc()).limit(50)
    if not can(user, "admin"):
        q = q.where(TraceRow.user_id == user.id)
    rows = [{k: getattr(t, k) for k in ("id", "kind", "title", "outcome", "total_ms", "spans", "created_at")} for t in s.scalars(q)]
    if not can(user, "flags"):
        for r in rows:
            r["spans"] = [{**x, "info": {}} if x["name"] == COMPARED else x for x in r["spans"]]
    return rows


@app.get("/api/evaluation")
def evaluation(user: User = Depends(current_user)):
    path = BACKEND / "eval" / "results.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else []


# ---------- administration ----------
class UserIn(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    username: str = Field(pattern=r"^[a-z0-9._]{3,30}$")
    password: str = Field(max_length=200)
    role_id: int


class DeptIn(BaseModel):
    name: str = Field(min_length=2, max_length=60, pattern=r"^[\w &-]+$")     # also a folder name


class RoleIn(BaseModel):
    name: str = Field(min_length=2, max_length=60)
    level: str


class DeptChange(BaseModel):
    sees_all: bool


@app.get("/api/departments")
def departments(user: User = Depends(current_user), s=Depends(db)):
    counts = dict(s.execute(select(User.role_id, func.count()).group_by(User.role_id)).all())
    return [{"id": d.id, "name": d.name, "sees_all": d.sees_all,
             "roles": [{"id": r.id, "name": r.name, "level": r.level, "people": counts.get(r.id, 0)} for r in d.roles]}
            for d in s.scalars(select(Department).order_by(Department.id))]


@app.get("/api/admin")
def admin_info(user: User = Depends(need("admin")), s=Depends(db)):
    return {"people": [user_out(u) for u in s.scalars(select(User).order_by(User.id))],
            "levels": {k: {"name": v["name"], "can": sorted(v["can"])} for k, v in LEVELS.items()},
            "threshold": float(get_setting(s, "review_threshold", DEFAULT_REVIEW_THRESHOLD)), "model": LLM_MODEL,
            "audit": [{"at": a.created_at, "who": a.username, "action": a.action, "detail": a.detail}
                      for a in s.scalars(select(Audit).where(Audit.action != "view").order_by(Audit.id.desc()).limit(40))]}


@app.post("/api/admin/users", status_code=201)
def add_user(body: UserIn, user: User = Depends(need("admin")), s=Depends(db)):
    if problem := password_problem(body.password):
        raise HTTPException(422, problem)
    if not s.get(Role, body.role_id):
        raise HTTPException(422, "Choose a role.")
    if s.scalar(select(User).where(User.username == body.username)):
        raise HTTPException(409, "This username is already taken.")
    s.add(User(name=body.name.strip(), username=body.username, password_hash=hash_password(body.password), role_id=body.role_id))
    audit(s, user.username, "add user", body.username)
    s.commit()
    return {"ok": True}


@app.delete("/api/admin/users/{user_id}")
def remove_user(user_id: int, user: User = Depends(need("admin")), s=Depends(db)):
    if user_id == user.id:
        raise HTTPException(409, "You can't remove yourself.")
    target = s.get(User, user_id)
    if not target:
        raise HTTPException(404, "Not found.")
    audit(s, user.username, "remove user", target.username)
    s.delete(target)
    s.commit()
    return {"ok": True}


@app.post("/api/admin/departments", status_code=201)
def add_department(body: DeptIn, user: User = Depends(need("admin")), s=Depends(db)):
    name = body.name.strip()
    if name.lower() in {n.lower() for n in s.scalars(select(Department.name))} | {"everyone"}:
        raise HTTPException(409, f"{name} already exists.")
    s.add(Department(name=name, roles=[Role(name="Head", level="head"), Role(name="Manager", level="manager"), Role(name="Member", level="member")]))
    audit(s, user.username, "add department", name)
    s.commit()
    return {"ok": True}


@app.patch("/api/admin/departments/{dept_id}")
def change_department(dept_id: int, body: DeptChange, user: User = Depends(need("admin")), s=Depends(db)):
    d = s.get(Department, dept_id)
    if not d:
        raise HTTPException(404, "Not found.")
    d.sees_all = body.sees_all
    audit(s, user.username, "change department", f"{d.name} sees all: {body.sees_all}")
    s.commit()
    return {"ok": True}


@app.post("/api/admin/departments/{dept_id}/roles", status_code=201)
def add_role(dept_id: int, body: RoleIn, user: User = Depends(need("admin")), s=Depends(db)):
    d = s.get(Department, dept_id)
    if not d or body.level not in LEVELS:
        raise HTTPException(422, "Unknown department or access level.")
    if body.name.strip().lower() in {r.name.lower() for r in d.roles}:
        raise HTTPException(409, "This role already exists.")
    d.roles.append(Role(name=body.name.strip(), level=body.level))
    audit(s, user.username, "add role", f"{d.name}: {body.name}")
    s.commit()
    return {"ok": True}


@app.delete("/api/admin/roles/{role_id}")
def remove_role(role_id: int, user: User = Depends(need("admin")), s=Depends(db)):
    r = s.get(Role, role_id)
    if not r:
        raise HTTPException(404, "Not found.")
    if s.scalar(select(func.count()).select_from(User).where(User.role_id == role_id)):
        raise HTTPException(409, "Someone still has this role. Remove them first.")
    audit(s, user.username, "remove role", r.name)
    s.delete(r)
    s.commit()
    return {"ok": True}


class ThresholdIn(BaseModel):
    value: float = Field(ge=0.5, le=0.99)


@app.put("/api/admin/threshold")
def set_threshold(body: ThresholdIn, user: User = Depends(need("admin")), s=Depends(db)):
    s.merge(Setting(key="review_threshold", value=str(body.value)))
    audit(s, user.username, "review threshold", str(body.value))
    s.commit()
    return {"ok": True}


# ---------- the web page ----------
@app.middleware("http")
async def safe_headers(request: Request, call_next):
    r = await call_next(request)
    if not request.url.path.startswith(("/docs", "/openapi")):        # the API docs page loads scripts from the web
        r.headers["Content-Security-Policy"] = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'"
    r.headers["X-Content-Type-Options"] = "nosniff"
    return r


@app.get("/{path:path}", include_in_schema=False)
def web_page(path: str):
    """Files of the built web page. Any other address, such as /documents/12, is a page inside the app."""
    if path == "api" or path.startswith("api/"):
        raise HTTPException(404, "Not found.")
    file = (FRONTEND / path).resolve()
    if path and file.is_relative_to(FRONTEND.resolve()) and file.is_file():
        # Built files have a fingerprint in their name, so browsers may keep them.
        cache = "public, max-age=31536000, immutable" if path.startswith("assets/") else "no-cache"
        return FileResponse(file, headers={"Cache-Control": cache})
    if path.startswith("assets/"):
        raise HTTPException(404, "Not found.")
    if not (FRONTEND / "index.html").is_file():
        raise HTTPException(503, "The web page hasn't been built yet. Run: python manage.py setup")
    return FileResponse(FRONTEND / "index.html", headers={"Cache-Control": "no-cache"})
