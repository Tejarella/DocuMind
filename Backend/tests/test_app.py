"""The app from the outside: sign in, upload, see only what you may see."""
import time

import pytest
from fastapi.testclient import TestClient

from app import llm, main
from app.db import Session, User
from app.seed import seed_people
from scripts import make_samples


def fake_chat(system, user, schema=None, max_tokens=0):
    """Stands in for the language model with fixed replies."""
    import json
    if schema and "action" in schema["properties"]:
        return json.dumps({"action": "total", "about": "invoice amount", "for_each": "vendor", "product": ""})
    if schema and "vendor" in schema["properties"]:
        no = user.split("Invoice No: ")[1].split("\n")[0].strip()
        file, v, n, day, items, _ = next(i for i in make_samples.INVOICES if i[2] == no)
        sub = sum(q * r for _, q, r in items)
        return json.dumps({"vendor": v[0], "gstin": v[2], "invoice_no": n, "invoice_date": day, "subtotal": sub, "tax": sub * .18, "total": round(sub * 1.18, 2),
                           "items": [{"description": d, "qty": q, "rate": r, "amount": q * r} for d, q, r in items]})
    return "Invoices must be paid within forty-five (45) days of receipt." if "days of receipt" in user else "NOT_FOUND"


@pytest.fixture(scope="module")
def app():
    llm.chat = fake_chat
    with TestClient(main.app) as c:
        c.password = seed_people()
        yield c


def signed_in(app, name):
    app.cookies.clear()
    r = app.post("/api/login", json={"username": name, "password": app.password})
    app.cookies.clear()
    return {"Authorization": "Bearer " + r.json()["token"]}


def upload(app, who, name, data, departments="[]"):
    r = app.post("/api/documents", headers=who, files={"file": (name, data)}, data={"departments": departments})
    assert r.status_code == 201, r.text
    doc_id = r.json()["id"]
    for _ in range(120):
        d = app.get(f"/api/documents/{doc_id}", headers=who).json()
        if d["status"] in ("ready", "in_review", "failed"):
            return d
        time.sleep(0.5)
    raise AssertionError("took too long")


def pdf_for(no):
    _, v, n, day, items, _ = next(i for i in make_samples.INVOICES if i[2] == no)
    return make_samples.make_pdf([make_samples.invoice_html(v, n, day, items)[0]])


def test_sign_in_is_required(app):
    app.cookies.clear()
    assert app.get("/api/documents").status_code == 401
    assert app.post("/api/login", json={"username": "priya", "password": "wrong"}).status_code == 401


def test_contract_answers_and_access(app):
    priya, arjun, meera = (signed_in(app, n) for n in ("priya", "arjun", "meera"))
    d = upload(app, priya, "Nimbus_MSA_v2.pdf", make_samples.contract(2))
    assert d["kind"] == "contract" and d["status"] == "ready", d
    assert {c["title"] for c in d["clauses"] if c["risk"] == "high"} == {"Automatic renewal", "Unlimited liability"}

    a = app.post("/api/ask", headers=priya, json={"question": "What are the payment terms with Nimbus?"}).json()
    assert a["kind"] == "answer" and "45" in a["lines"][0]["text"] and a["sources"][0]["doc"] == "Nimbus MSA v2"

    # HR can't see it in any way
    assert app.get(f"/api/documents/{d['id']}", headers=arjun).status_code == 404
    assert app.get(f"/api/documents/{d['id']}/pages/1", headers=arjun).status_code == 404
    assert app.post("/api/ask", headers=arjun, json={"question": "What are the payment terms with Nimbus?"}).json()["kind"] == "not_found"
    # The system admin manages people, not documents
    assert app.get("/api/documents", headers=meera).status_code == 403
    assert app.get("/api/admin", headers=priya).status_code == 403


def test_invoices_duplicates_bank_change_and_totals(app):
    priya, rahul, arjun = (signed_in(app, n) for n in ("priya", "rahul", "arjun"))
    data = pdf_for("KL/26/0431")
    first = upload(app, priya, "a.pdf", data)
    assert first["status"] == "ready", first["steps"]
    assert first["invoice"]["total"] == 49560 and "<BANK_ACCOUNT>" in first["pages"][0]["text"]
    again = app.post("/api/documents", headers=priya, files={"file": ("copy.pdf", data)}).json()
    assert again["seen_before"] and again["id"] == first["id"]
    assert upload(app, priya, "b.pdf", pdf_for("KL/26/0457"))["flags"] == ["Possible duplicate"]
    upload(app, priya, "c.pdf", pdf_for("PI-88102"))
    bank = upload(app, priya, "d.pdf", pdf_for("PI-88213"))
    assert bank["flags"] == ["Bank details changed"] == [x["note"] for x in bank["steps"] if x["title"] == main.COMPARED]
    q = {"question": "Total spend per vendor?"}
    assert len(app.post("/api/ask", headers=priya, json=q).json()["table"]["rows"]) == 2
    assert app.post("/api/ask", headers=arjun, json=q).json()["kind"] == "not_found"
    assert app.get(f"/api/documents/{first['id']}/pages/1", headers=rahul).status_code == 403       # member: masked text only
    assert app.get(f"/api/documents/{first['id']}/pages/1", headers=priya).status_code == 200


def test_alerts_are_for_team_leads_and_above(app):
    priya, rahul = signed_in(app, "priya"), signed_in(app, "rahul")
    get = lambda who, path: app.get(f"/api{path}", headers=who).json()
    # A member uploads the same invoice again, in a file that isn't byte for byte the same.
    d = upload(app, rahul, "again.pdf", pdf_for("PI-88213") + b"\n% again")
    assert get(priya, f"/documents/{d['id']}")["flags"] == ["Possible duplicate"]
    mine = next(t for t in get(rahul, "/traces") if t["title"].endswith("again.pdf"))
    assert main.COMPARED in {x["name"] for x in mine["spans"]}
    assert d["flags"] == [] and "duplicate" not in str([d, mine, get(rahul, "/documents"), get(rahul, "/overview")])
    assert d["id"] in {x["id"] for x in get(priya, "/overview")["attention"]}
    assert d["id"] not in {x["id"] for x in get(rahul, "/overview")["attention"]}

    flag = next(f for f in get(priya, "/flags") if f["doc_id"] == d["id"])
    hold = lambda who: app.post(f"/api/flags/{flag['id']}", headers=who, json={"status": "held"}).status_code
    assert (hold(rahul), hold(priya)) == (403, 200)
    assert [get(who, f"/documents/{d['id']}")["on_hold"] for who in (priya, rahul)] == [True, False]
    assert app.delete(f"/api/documents/{d['id']}", headers=priya).status_code == 200


def test_review_saves_corrections(app):
    priya = signed_in(app, "priya")
    d = upload(app, priya, "deccan.pdf", pdf_for("INV-2291"))
    assert d["status"] == "in_review" and d["invoice"]["confidence"]["gstin"] < 0.8
    body = {k: str(d["invoice"][k]) for k in ("vendor", "invoice_no", "invoice_date", "total")}
    good = make_samples.gstin("36AAFCD9021K1Z")
    r = app.post(f"/api/documents/{d['id']}/approve", headers=priya, json={**body, "gstin": good})
    assert r.json() == {"fixed": 1}
    assert app.get(f"/api/documents/{d['id']}", headers=priya).json()["status"] == "ready"


def test_answers_that_the_source_does_not_support_are_refused(app, monkeypatch):
    priya = signed_in(app, "priya")
    monkeypatch.setattr(llm, "chat", lambda *a, **k: "Invoices must be paid within 90 days of the moon landing.")
    a = app.post("/api/ask", headers=priya, json={"question": "How quickly must Nimbus invoices be paid?"}).json()
    assert a["kind"] == "not_found"


def test_damaged_file_fails_with_a_clear_message(app):
    priya = signed_in(app, "priya")
    assert "damaged" in upload(app, priya, "x.pdf", b"%PDF-1.4 nonsense")["error"]
    assert app.post("/api/documents", headers=priya, files={"file": ("x.pdf", b"MZ program")}).status_code == 422


def test_run_history(app):
    import json
    import uuid
    from datetime import timedelta
    from app import history
    from app.db import RagSession
    priya, arjun = signed_in(app, "priya"), signed_in(app, "arjun")
    read = lambda path: json.loads(path.read_text(encoding="utf-8"))

    pdf = make_samples.make_pdf(["<p>Parking Policy</p><p>This policy applies to all employees. Employees are entitled to one parking space.</p><p>Phone: 98201 44556</p>"])
    d = upload(app, priya, "Parking: policy?.pdf", pdf)
    for _ in range(20):                                       # written just after the status changes
        files = list(history.DOCUMENTS.glob(f"{d['id']}_*.json"))
        if files:
            break
        time.sleep(0.25)
    saved = read(files[0])
    assert (saved["kind"], saved["status"], saved["uploaded_by"]) == ("policy", "ready", "priya")
    assert "parking space" in saved["pages"][0]["text"] and "44556" not in files[0].read_text(encoding="utf-8")
    for value in (True, False):                               # the file follows later changes
        app.post(f"/api/documents/{d['id']}/superseded", headers=priya, json={"superseded": value})
        assert read(files[0])["superseded"] is value

    ask = lambda who, q, **more: app.post("/api/ask", headers=who, json={"question": q, **more}).json()["session_id"]
    first = ask(priya, "How many parking spaces do I get? Call 98201 44556", new_session=True)
    assert str(uuid.UUID(first)) == first
    assert ask(priya, "Who can park?") == first               # same sitting, same session
    assert ask(arjun, "Who can park?") != first               # never shared between people
    fresh = ask(priya, "Who can park?", new_session=True)
    assert fresh != first and ask(priya, "And at night?") == fresh
    session = read(history.SESSIONS / f"{first}.json")
    assert session["user"] == "priya" and [q["number"] for q in session["questions"]] == [1, 2]
    assert "<PHONE>" in session["questions"][0]["question"] and session["questions"][0]["result"]["kind"]
    with Session() as s:                                      # after a long break, the next question starts a new one
        for x in s.query(RagSession).filter_by(username="priya"):
            x.last_at -= timedelta(hours=1)
        s.commit()
    assert ask(priya, "Who can park?") not in (first, fresh)

    def down(*_, **__):
        raise llm.LLMUnavailable("The language model is off.")
    llm.chat = down
    try:
        r = app.post("/api/ask", headers=priya, json={"question": "Is parking free for employees?", "new_session": True})
    finally:
        llm.chat = fake_chat
    assert r.status_code == 503
    assert any(read(f)["questions"][0]["result"]["kind"] == "error" for f in history.SESSIONS.glob("*.json"))

    files[0].unlink()
    history.catch_up()                                        # a missing file is written again at startup
    assert files[0].exists()
    assert app.delete(f"/api/documents/{d['id']}", headers=priya).status_code == 200
    assert not files[0].exists()


def test_removed_user_loses_access_at_once(app):
    rahul = signed_in(app, "rahul")
    with Session() as s:
        s.delete(s.query(User).filter_by(username="rahul").one())
        s.commit()
    assert app.get("/api/me", headers=rahul).status_code == 401


def test_password_reset(app):
    from app.reset_password import reset
    assert reset("arjun", "short") and reset("nobody", "long-enough-1!")
    assert reset("arjun", "a-new-password-1!") is None
    assert app.post("/api/login", json={"username": "arjun", "password": "a-new-password-1!"}).status_code == 200
    assert app.post("/api/login", json={"username": "arjun", "password": app.password}).status_code == 401


def test_accounts_from_env_file(app, tmp_path):
    from app.seed import people_from, read_env, update_people
    (tmp_path / ".env").write_text("# a comment\nPASSWORD=short@1\nHR_MANAGER = Arjun.M, Arjun M\nFINANCE_MANAGER=meera\nSYSTEM_ADMIN=admin\n", encoding="utf-8")
    env = read_env(tmp_path / ".env")
    report = "\n".join(update_people(people_from(env), env["PASSWORD"]))
    assert "was arjun" in report and "was meera" in report
    sign_in = lambda name: app.post("/api/login", json={"username": name, "password": "short@1"})
    assert sign_in("arjun.m").json()["name"] == "Arjun M"
    assert sign_in("arjun").status_code == 401                # renamed, not copied
    assert "rahul    skipped" in report                       # removed earlier, and not brought back
    assert read_env(tmp_path / "missing") == {}


def test_web_page_addresses(app, tmp_path, monkeypatch):
    (tmp_path / "secret.txt").write_text("outside")
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("the app")
    (dist / "assets" / "a-1.js").write_text("code")
    monkeypatch.setattr(main, "FRONTEND", dist)
    assert app.get("/").text == app.get("/documents/12").text == "the app"
    assert app.get("/assets/a-1.js").text == "code"
    assert app.get("/assets/gone.js").status_code == app.get("/api/nothing").status_code == 404
    assert app.get("/..%2fsecret.txt").text == app.get("/%2e%2e/secret.txt").text == "the app"      # never leaves the folder
    monkeypatch.setattr(main, "FRONTEND", tmp_path / "missing")
    assert app.get("/").status_code == 503
