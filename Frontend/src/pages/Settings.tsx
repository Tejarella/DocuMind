import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { useCallback, useRef, useState, type FormEvent, type ReactNode } from "react";
import { NavLink, useParams } from "react-router";
import { api, q } from "../api";
import { clock, day, dayInText } from "../format";
import { setPrefs, usePrefs, type Theme } from "../prefs";
import type { AdminInfo, Department, Me, Permission } from "../types";
import { Confirm, Empty, ErrorText, Icon, Modal, Page, Problem, Skeleton, Switch, Tag, useAction, useMe, useSignOut, useToast } from "../ui";

export const PERMISSIONS: Record<Permission, string> = {
  read: "Read documents and ask questions", upload: "Upload documents", review: "Check and correct fields", originals: "See original pages",
  flags: "See unusual invoices", resolve: "Hold payments and delete documents", restricted: "Open restricted documents", admin: "Manage people and settings",
};
interface Section { id: string; text: string; admin?: boolean; view: () => ReactNode }
const SECTIONS: Section[] = [
  { id: "account", text: "Account", view: () => <Account /> }, { id: "appearance", text: "Appearance", view: () => <Appearance /> },
  { id: "accuracy", text: "Accuracy", view: () => <Accuracy /> },
  { id: "ai", text: "Reading and AI", admin: true, view: () => <Ai /> }, { id: "people", text: "People", admin: true, view: () => <People /> },
  { id: "departments", text: "Departments and roles", admin: true, view: () => <Departments /> }, { id: "audit", text: "Audit log", admin: true, view: () => <AuditLog /> },
];
export const sectionsFor = (can: (p: Permission) => boolean) => SECTIONS.filter((s) => !s.admin || can("admin"));

export function Settings() {
  const { can } = useMe();
  const { section } = useParams();
  const list = sectionsFor(can), now = list.find((s) => s.id === section);
  const link = (s: Section) => <NavLink key={s.id} to={`/settings/${s.id}`} replace>{s.text}</NavLink>;
  return (
    <Page title="Settings" note={now?.admin ? "Advanced settings affect everyone." : undefined}>
      <div className="settings">
        <nav aria-label="Settings">{list.filter((s) => !s.admin).map(link)}{can("admin") && <><p className="muted small">Advanced</p>{list.filter((s) => s.admin).map(link)}</>}</nav>
        <motion.div key={section} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.18 }}>{now ? now.view() : <Empty title="There's no such setting" />}</motion.div>
      </div>
    </Page>
  );
}

const Row = ({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) => <div className="setting"><div><b>{title}</b>{note && <p className="muted">{note}</p>}</div>{children}</div>;

function Account() {
  const { me } = useMe();
  const signOut = useSignOut();
  return <>
    <h2>Account</h2>
    <div className="card"><Row title="Name"><span>{me.name}</span></Row><Row title="Username"><span>{me.username}</span></Row><Row title="Department and role" note="Only a system admin can change this."><span>{me.department}, {me.role}</span></Row></div>
    <h2>What you can do</h2>
    <ul className="card pad allowed">{(Object.keys(PERMISSIONS) as Permission[]).map((p) => <li key={p} className={me.can.includes(p) ? "" : "muted"}>{me.can.includes(p) ? <Icon name="ok" /> : <span aria-hidden="true">–</span>}{PERMISSIONS[p]}{!me.can.includes(p) && <span className="sr"> (not allowed)</span>}</li>)}</ul>
    <p className="row end"><button className="btn" onClick={() => signOut.mutate()}>Sign out</button></p>
  </>;
}

function Appearance() {
  const { theme, reduceMotion } = usePrefs();
  const themes: [Theme, string][] = [["light", "Light"], ["dark", "Dark"], ["system", "Same as this computer"]];
  return <>
    <h2>Theme</h2>
    <div className="card pad themes" role="radiogroup" aria-label="Theme">{themes.map(([t, text]) => <label key={t}><input type="radio" name="theme" checked={theme === t} onChange={() => setPrefs({ theme: t })} /><span className={`swatch ${t}`} aria-hidden="true"><i /><i /></span>{text}</label>)}</div>
    <h2>Motion</h2>
    <div className="card"><Row title="Reduce motion" note="Turns off page, progress and highlight animations."><Switch label="Reduce motion" on={reduceMotion} onChange={(v) => setPrefs({ reduceMotion: v })} /></Row></div>
    <p className="muted small">These choices are kept in this browser.</p>
  </>;
}

function Accuracy() {
  const { data, error } = useQuery(q.evaluation);
  if (error) return <Problem error={error} />;
  if (!data) return <Skeleton />;
  if (Array.isArray(data)) return <Empty title="Not measured yet">Close DocuMind and run <code>python manage.py evaluate</code>.</Empty>;
  return <>
    <h2>Scores on documents with known answers</h2>
    <div className="card scroll"><table><thead><tr><th>Measure</th><th className="num">Score</th><th className="num wide">Target</th><th>Result</th></tr></thead>
      <tbody>{data.measures.map((m) => <tr key={m.name}><td>{m.name}{m.detail && <div className="muted small">{m.detail}</div>}</td><td className="num">{m.score}<div className="muted small phone">Target {m.target}</div></td><td className="num wide">{m.target}</td><td><Tag tone={m.met ? "good" : "warn"}>{m.met ? "Met" : "Below target"}</Tag></td></tr>)}</tbody></table></div>
    <p className="muted small">Measured {dayInText(data.at)} at {clock(data.at)} with {data.model}, on a small set of made-up documents. It doesn't prove accuracy on real ones.</p>
    {data.misses.length > 0 && <><h2>What went wrong</h2><ul className="card pad misses">{data.misses.map((m) => <li key={m}>{m}</li>)}</ul></>}
  </>;
}

/** Loads what the advanced pages need, and shows loading and errors in one place. */
function WithAdmin({ children }: { children: (a: AdminInfo, d: Department[]) => ReactNode }) {
  const a = useQuery(q.admin), d = useQuery(q.departments);
  const error = a.error ?? d.error;
  return error ? <Problem error={error} retry={() => { void a.refetch(); void d.refetch(); }} /> : a.data && d.data ? children(a.data, d.data) : <Skeleton />;
}
function useAdminAction<V = void>(run: (v: V) => Promise<unknown>, text?: string, done?: () => void, ownError = false) {
  const client = useQueryClient(), toast = useToast();
  return useAction(run, async () => {
    await Promise.all([client.invalidateQueries({ queryKey: q.admin.queryKey }), client.invalidateQueries({ queryKey: q.departments.queryKey })]);
    if (text) toast(text);
    done?.();
  }, ownError);
}

const Ai = () => <WithAdmin>{(a) => <AiForm a={a} />}</WithAdmin>;
function AiForm({ a }: { a: AdminInfo }) {
  const health = useQuery(q.health);
  const [value, setValue] = useState(a.threshold);
  const saved = useRef(a.threshold);
  const save = useAdminAction((v: number) => api("/admin/threshold", "PUT", { value: v }), "Saved");
  const commit = () => {
    if (value === saved.current) return;
    const before = saved.current;
    saved.current = value;
    save.mutate(value, { onError: () => { saved.current = before; setValue(before); } });
  };
  return <>
    <h2>Reading invoices</h2>
    <div className="card"><Row title="Send to a person below" note="Higher is safer but gives people more to check. Applies to new uploads."><div className="row"><input type="range" min={0.5} max={0.95} step={0.05} value={value} aria-label="Send to a person below this confidence" onChange={(e) => setValue(Number(e.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} /><b>{value.toFixed(2)}</b></div></Row></div>
    <h2>Language model</h2>
    <div className="card"><Row title={a.model} note="Runs on this computer. Set LLM_MODEL before starting DocuMind to use another.">{health.data && <Tag tone={health.data.model_ready ? "good" : "bad"}>{health.data.model_ready ? "Running" : "Not running"}</Tag>}</Row></div>
  </>;
}

const People = () => <WithAdmin>{(a, d) => <PeopleList a={a} d={d} />}</WithAdmin>;
function PeopleList({ a, d }: { a: AdminInfo; d: Department[] }) {
  const { me } = useMe();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Me | null>(null);
  const stopAdding = useCallback(() => setAdding(false), []), stopRemoving = useCallback(() => setRemoving(null), []);
  const remove = useAdminAction((id: number) => api(`/admin/users/${id}`, "DELETE"), "Person removed", stopRemoving, true);
  return <>
    <div className="section-head"><h2>People</h2><button className="btn primary" onClick={() => setAdding(true)}>Add person</button></div>
    <div className="card scroll"><table><thead><tr><th>Name</th><th>Department</th><th>Role</th><th className="wide">Access</th><th /></tr></thead>
      <tbody>{a.people.map((p) => <tr key={p.id}><td><b>{p.name}</b><div className="muted small">{p.username}</div></td><td>{p.department}</td><td>{p.role}</td><td className="muted wide">{p.level}</td><td className="num">{p.id === me.id ? <span className="muted small">You</span> : <button className="link bad-text" aria-label={`Remove ${p.name}`} onClick={() => { remove.reset(); setRemoving(p); }}>Remove</button>}</td></tr>)}</tbody></table></div>
    {adding && <AddPerson a={a} d={d} onClose={stopAdding} />}
    {removing && <Confirm title={`Remove ${removing.name}?`} text="They won't be able to sign in any more. Documents they uploaded stay." button="Remove" busy={remove.isPending} error={remove.error} onYes={() => remove.mutate(removing.id)} onClose={stopRemoving} />}
  </>;
}

function AddPerson({ a, d, onClose }: { a: AdminInfo; d: Department[]; onClose: () => void }) {
  const [role, setRole] = useState(String(d[0]?.roles[0]?.id ?? ""));
  const level = d.flatMap((x) => x.roles).find((r) => String(r.id) === role)?.level;
  const add = useAdminAction((body: object) => api("/admin/users", "POST", body), "Person added", onClose, true);
  const submit = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); add.mutate({ ...Object.fromEntries(new FormData(e.currentTarget)), role_id: Number(role) }); };
  return (
    <Modal title="Add person" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <label>Full name<input data-first className="input" name="name" required minLength={2} maxLength={80} autoComplete="off" /></label>
        <label>Username<input className="input" name="username" required pattern="[a-z0-9._]{3,30}" title="3 to 30 lowercase letters, numbers, dots or underscores" autoComplete="off" /></label>
        <label>Password<input className="input" type="password" name="password" required minLength={10} autoComplete="new-password" aria-describedby="pw" /><span id="pw" className="muted small">At least 10 characters, with a number and a symbol.</span></label>
        <label>Role<select className="input" value={role} onChange={(e) => setRole(e.target.value)}>{d.map((x) => <optgroup key={x.id} label={x.name}>{x.roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</optgroup>)}</select></label>
        {level && <p className="muted small">Can: {a.levels[level].can.map((p) => PERMISSIONS[p].toLowerCase()).join("; ")}.</p>}
        <ErrorText error={add.error} />
        <div className="row end"><button className="btn primary" disabled={add.isPending}>Add person</button></div>
      </form>
    </Modal>
  );
}

const Departments = () => <WithAdmin>{(a, d) => <DepartmentList a={a} d={d} />}</WithAdmin>;
function DepartmentList({ a, d }: { a: AdminInfo; d: Department[] }) {
  const all = useAdminAction((v: { id: number; sees_all: boolean }) => api(`/admin/departments/${v.id}`, "PATCH", { sees_all: v.sees_all }), "Saved");
  const add = useAdminAction((name: string) => api("/admin/departments", "POST", { name }), "Department added");
  const addRole = useAdminAction((v: { id: number; name: string; level: string }) => api(`/admin/departments/${v.id}/roles`, "POST", { name: v.name, level: v.level }), "Role added");
  const drop = useAdminAction((id: number) => api(`/admin/roles/${id}`, "DELETE"), "Role removed");
  const form = (run: (f: FormData, reset: () => void) => void) => (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const f = e.currentTarget; run(new FormData(f), () => f.reset()); };
  return <>
    <h2>Departments and roles</h2>
    {d.map((x) => (
      <div key={x.id} className="card department">
        <Row title={x.name}><div className="row"><span className="muted small">Sees every department</span><Switch label={`${x.name} sees every department`} on={x.sees_all} disabled={all.isPending} onChange={(v) => all.mutate({ id: x.id, sees_all: v })} /></div></Row>
        {x.roles.map((r) => <div key={r.id} className="role"><span>{r.name}</span><span className="muted">{a.levels[r.level]?.name}</span>{r.people ? <span className="muted small">{r.people} {r.people === 1 ? "person" : "people"}</span> : <button className="link small" aria-label={`Remove the role ${r.name}`} onClick={() => drop.mutate(r.id)}>Remove</button>}</div>)}
        <form className="role" onSubmit={form((f, reset) => addRole.mutate({ id: x.id, name: String(f.get("name")), level: String(f.get("level")) }, { onSuccess: reset }))}>
          <input className="input" name="name" placeholder="New role" aria-label={`New role in ${x.name}`} required minLength={2} maxLength={60} />
          <select className="input" name="level" aria-label="Access level" defaultValue="member">{Object.entries(a.levels).map(([k, v]) => <option key={k} value={k}>{v.name}</option>)}</select><button className="btn">Add</button>
        </form>
      </div>
    ))}
    <form className="row" onSubmit={form((f, reset) => add.mutate(String(f.get("name")), { onSuccess: reset }))}><input className="input grow" name="name" placeholder="New department, such as Sales" aria-label="New department" required minLength={2} maxLength={60} /><button className="btn">Add department</button></form>
    <h2>What each access level can do</h2>
    <div className="card scroll"><table className="matrix"><thead><tr><th>Permission</th>{Object.values(a.levels).map((l) => <th key={l.name}>{l.name}</th>)}</tr></thead>
      <tbody>{(Object.keys(PERMISSIONS) as Permission[]).map((p) => <tr key={p}><td>{PERMISSIONS[p]}</td>{Object.values(a.levels).map((l) => <td key={l.name}>{l.can.includes(p) ? <><Icon name="ok" /><span className="sr">Yes</span></> : <span className="muted">–</span>}</td>)}</tr>)}</tbody></table></div>
  </>;
}

const AuditLog = () => <WithAdmin>{(a) => <>
  <h2>Audit log</h2><p className="muted">The latest 40 changes and sign-ins.</p>
  <div className="card scroll"><table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Details</th></tr></thead><tbody>{a.audit.map((x, i) => <tr key={i}><td className="muted nowrap">{day(x.at)}, {clock(x.at)}</td><td>{x.who}</td><td>{x.action[0].toUpperCase() + x.action.slice(1)}</td><td className="muted">{x.detail}</td></tr>)}</tbody></table></div>
</>}</WithAdmin>;
