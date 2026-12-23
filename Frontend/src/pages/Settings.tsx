import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, NavLink, useParams } from "react-router";
import { api, q } from "../api";
import { capital, clock, day, dayInText, plural } from "../format";
import { useAction, useToast } from "../overlays";
import { setPrefs, usePrefs, type Theme } from "../prefs";
import { useSignOut } from "../session";
import type { Me, SettingsInfo } from "../types";
import { Empty, ErrorText, Icon, Page, PasswordInput, Problem, Skeleton, Switch, Tag } from "../ui";

export const SECTIONS: { id: string; text: string; view: (me: Me) => ReactNode }[] = [
  { id: "account", text: "Account", view: (me) => <Account me={me} /> }, { id: "appearance", text: "Appearance", view: () => <Appearance /> },
  { id: "ai", text: "Reading and AI", view: () => <Reading /> }, { id: "accuracy", text: "Accuracy", view: () => <Accuracy /> },
  { id: "data", text: "Your data", view: () => <Data /> }, { id: "log", text: "Activity log", view: () => <Log /> },
];

export function Settings({ me }: { me: Me }) {
  const { section } = useParams();
  const now = SECTIONS.find((s) => s.id === section);
  const nav = useRef<HTMLElement>(null);
  // On a phone the list scrolls sideways, and the open one may be out of sight.
  useEffect(() => { const el = nav.current!, on = el.querySelector<HTMLElement>(".active"); if (on) el.scrollLeft = on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2; }, [section]);
  return (
    <Page title="Settings">
      <div className="settings">
        <nav ref={nav} aria-label="Settings">{SECTIONS.map((s) => <NavLink key={s.id} to={`/settings/${s.id}`} replace>{s.text}</NavLink>)}</nav>
        <motion.div key={section} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.18 }}>{now ? now.view(me) : <Empty title="There's no such setting" />}</motion.div>
      </div>
    </Page>
  );
}

const Row = ({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) => (
  <div className="setting"><div><b>{title}</b>{note && <p className="muted small">{note}</p>}</div>{children}</div>
);
/** Loads the settings, and shows loading and errors in one place. */
function WithSettings({ children }: { children: (s: SettingsInfo) => ReactNode }) {
  const { data, error, refetch } = useQuery(q.settings);
  return error ? <Problem error={error} retry={() => void refetch()} /> : data ? children(data) : <Skeleton />;
}

function Account({ me }: { me: Me }) {
  const signOut = useSignOut(), toast = useToast();
  const [different, setDifferent] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const change = useAction((body: { current: string; new: string }) => api("/password", "POST", body), () => { form.current?.reset(); toast("Password changed. Other browsers have been signed out."); }, true);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget), wrong = f.get("new") !== f.get("again");
    setDifferent(wrong);
    if (!wrong) change.mutate({ current: String(f.get("current")), new: String(f.get("new")) });
  };
  return <>
    <h2>Account</h2>
    <div className="card"><Row title={me.name} note={`Signs in as ${me.username}`}><button className="btn" onClick={() => signOut.mutate()}><Icon name="out" />Sign out</button></Row></div>
    <h2>Change your password</h2>
    <form ref={form} className="card pad stack password-form" onSubmit={submit}>
      <input type="text" name="username" value={me.username} autoComplete="username" readOnly hidden />
      <label>Current password<PasswordInput name="current" autoComplete="current-password" required /></label>
      <label>New password<PasswordInput name="new" autoComplete="new-password" required minLength={8} maxLength={72} aria-describedby="rule" /><span id="rule" className="muted small">At least 8 characters.</span></label>
      <label>New password again<PasswordInput name="again" autoComplete="new-password" required onChange={() => setDifferent(false)} /></label>
      {different && <p className="bad-text error-text" role="alert">The new passwords are different.</p>}
      <ErrorText error={change.error} />
      <div><button className="btn primary" disabled={change.isPending}>{change.isPending ? "Saving…" : "Change password"}</button></div>
    </form>
  </>;
}

function Appearance() {
  const { theme, reduceMotion } = usePrefs();
  const themes: [Theme, string][] = [["light", "Light"], ["dark", "Dark"], ["system", "Same as this computer"]];
  return <>
    <h2>Theme</h2>
    <div className="card pad themes" role="radiogroup" aria-label="Theme">
      {themes.map(([t, text]) => <label key={t}><input type="radio" name="theme" checked={theme === t} onChange={() => setPrefs({ theme: t })} /><span className={`swatch ${t}`} aria-hidden="true"><i /><i /></span>{text}</label>)}
    </div>
    <h2>Motion</h2>
    <div className="card"><Row title="Reduce motion" note="Turns off page, progress and chart animations."><Switch label="Reduce motion" on={reduceMotion} onChange={(v) => setPrefs({ reduceMotion: v })} /></Row></div>
    <p className="muted small">These choices are kept in this browser.</p>
  </>;
}

const Reading = () => <WithSettings>{(s) => <ReadingForm s={s} />}</WithSettings>;
function ReadingForm({ s }: { s: SettingsInfo }) {
  const client = useQueryClient(), toast = useToast();
  const health = useQuery(q.health);
  const [value, setValue] = useState(s.threshold);
  const saved = useRef(s.threshold);
  const save = useAction((v: number) => api("/settings/threshold", "PUT", { value: v }), () => { toast("Saved"); void client.invalidateQueries({ queryKey: q.settings.queryKey }); });
  const commit = () => {
    if (value === saved.current) return;
    const before = saved.current;
    saved.current = value;
    save.mutate(value, { onError: () => { saved.current = before; setValue(before); } });
  };
  return <>
    <h2>Reading invoices</h2>
    <div className="card">
      <Row title="Ask me to check fields below" note="Higher is safer, but gives you more to check. Counts for new uploads.">
        <div className="row"><input type="range" min={0.5} max={0.95} step={0.05} value={value} aria-label="Ask me to check fields below this confidence" onChange={(e) => setValue(Number(e.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} /><b className="nums">{Math.round(value * 100)}%</b></div>
      </Row>
      <Row title="Corrections you've made" note="Kept so that reading can be improved later."><b>{s.corrections}</b></Row>
    </div>
    <h2>Language model</h2>
    <div className="card">
      <Row title={s.model} note="Runs on this computer. Set LLM_MODEL before starting the backend to use another.">{health.data && <Tag tone={health.data.model_ready ? "good" : "bad"}>{health.data.model_ready ? "Running" : "Not running"}</Tag>}</Row>
      {health.data && <Row title="Files waiting to be read"><b>{health.data.waiting}</b></Row>}
    </div>
  </>;
}

function Accuracy() {
  const { data, error } = useQuery(q.evaluation);
  if (error) return <Problem error={error} />;
  if (data === undefined) return <Skeleton />;
  if (!data) return <Empty icon="chart" title="Not measured yet">Close the backend window and run <code>python manage.py evaluate</code>.</Empty>;
  return <>
    <h2>Scores on documents with known answers</h2>
    <div className="card scroll"><table>
      <thead><tr><th>Measure</th><th className="num">Score</th><th className="num wide">Target</th><th>Result</th></tr></thead>
      <tbody>{data.measures.map((m) => <tr key={m.name}><td>{m.name}{m.detail && <div className="muted small">{m.detail}</div>}</td><td className="num">{m.score}<div className="muted small phone">Target {m.target}</div></td><td className="num wide">{m.target}</td><td><Tag tone={m.met ? "good" : "warn"}>{m.met ? "Met" : "Below target"}</Tag></td></tr>)}</tbody>
    </table></div>
    <p className="muted small">Measured {dayInText(data.at)} at {clock(data.at)} with {data.model}, on a small set of made-up documents. It doesn't prove accuracy on real ones.</p>
    {data.misses.length > 0 && <><h2>What went wrong</h2><ul className="card pad misses">{data.misses.map((m) => <li key={m}>{m}</li>)}</ul></>}
  </>;
}

const Data = () => <WithSettings>{(s) => <>
  <h2>Take it with you</h2>
  <div className="card">
    <Row title="All invoices" note="A spreadsheet with every field, amount and alert."><a className="btn" href="/api/export/invoices.csv" download><Icon name="download" />Download</a></Row>
    <Row title="History" note="A spreadsheet of your questions and uploads."><a className="btn" href="/api/export/history.csv" download><Icon name="download" />Download</a></Row>
  </div>
  <h2>Backup</h2>
  <div className="card">
    <Row title="Full backup" note={<>Everything in one file: documents, answers and settings. Keep it in a safe place, because it holds the keys to your documents. To bring it back, run <code>python manage.py restore FILE</code>.</>}><a className="btn" href="/api/export/backup.zip" download><Icon name="download" />Download</a></Row>
  </div>
  <h2>Add files without this page</h2>
  <div className="card"><Row title="Inbox folder" note={<>Files you put in this folder are read by themselves.<br /><code>{s.inbox}</code></>}><CopyPath path={s.inbox} /></Row></div>
</>}</WithSettings>;

function CopyPath({ path }: { path: string }) {
  const toast = useToast();
  return <button className="btn" onClick={() => { navigator.clipboard.writeText(path).then(() => toast("Copied. Paste it into the address bar of File Explorer."), () => toast("Your browser didn't allow copying")); }}><Icon name="copy" />Copy</button>;
}

const DID: Record<string, string> = {
  login: "Signed in", upload: "Added", delete: "Deleted", approve: "Approved", superseded: "Marked as replaced", current: "Marked as current", "flag fine": "Said an alert is fine",
  "flag held": "Put a payment on hold", "review threshold": "Changed when to ask for a check",
};
/** The server keeps short notes. A few of them say more when written out. */
function Detail({ action, detail }: { action: string; detail: string }) {
  const entry = action === "blocked question" && detail.match(/^trace (\d+)$/)?.[1];
  return entry ? <Link to={`/history/${entry}`}>See it in History</Link> : action === "review threshold" ? <>{Math.round(Number(detail) * 100)}%</> : <>{detail}</>;
}

const Log = () => <WithSettings>{(s) => <>
  <h2>Activity log</h2>
  {s.log.length ? (
    <div className="card scroll"><table>
      <thead><tr><th>When</th><th className="wide">Who</th><th>What</th><th>Details</th></tr></thead>
      <tbody>{s.log.map((x, i) => <tr key={i}><td className="muted nowrap">{day(x.at)}, {clock(x.at)}</td><td className="wide">{x.who}</td><td>{DID[x.action] ?? capital(x.action)}</td><td className="muted"><Detail {...x} /></td></tr>)}</tbody>
    </table></div>
  ) : <Empty title="Nothing yet" />}
  <p className="muted small">The latest {plural(s.log.length, "entry", "entries")}: sign-ins, uploads, decisions and changes.</p>
</>}</WithSettings>;
