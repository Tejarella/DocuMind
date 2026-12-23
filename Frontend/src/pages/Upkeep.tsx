/** Settings that keep DocuMind running by itself: backups, reminders, email, this computer and problems. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState, type FormEvent, type ReactNode } from "react";
import { api, q } from "../api";
import { clock, day, dayInText, fileSize, plural } from "../format";
import { m, type Mailbox, type Storage } from "../more";
import { Confirm, useAction, useToast } from "../overlays";
import { Empty, ErrorText, Icon, PasswordInput, Problem, Row, Skeleton, Switch, Tag } from "../ui";

/** Loads one thing, and shows loading and errors in one place. */
function Load<T>({ of, children }: { of: { data: T | undefined; error: Error | null; refetch: () => unknown }; children: (data: T) => ReactNode }) {
  return of.error ? <Problem error={of.error} retry={() => void of.refetch()} /> : of.data === undefined ? <Skeleton /> : children(of.data);
}
/** A change that puts the server's reply straight into the cache. */
function useSave<V>(key: readonly unknown[], run: (v: V) => Promise<unknown>, said?: string, ownError = false, done?: () => void) {
  const client = useQueryClient(), toast = useToast();
  return useAction<V>(run, (r) => { client.setQueryData(key, r); if (said) toast(said); done?.(); }, ownError);
}

/* ---------- backups ---------- */
export function BackupList() {
  const backups = useQuery(m.backups), client = useQueryClient(), toast = useToast();
  const [chosen, setChosen] = useState<string | null>(null), [moving, setMoving] = useState(false), [waiting, setWaiting] = useState(false);
  const close = useCallback(() => setChosen(null), []);
  const make = useAction(() => api("/backups", "POST"), () => { toast("Backup made"); void client.invalidateQueries({ queryKey: m.backups.queryKey }); void client.invalidateQueries({ queryKey: m.storage.queryKey }); });
  const move = useSave(m.backups.queryKey, (folder: string) => api("/backups", "PUT", { folder }), "Backups go there from now on", true, () => setMoving(false));
  const restore = useAction((name: string) => api(`/backups/${name}/restore`, "POST"), async () => {
    close();
    setWaiting(true);
    await new Promise((r) => setTimeout(r, 6000));                                  // the backend is stopping now
    for (let n = 0; n < 60; n++) { try { await api("/health"); break; } catch { await new Promise((r) => setTimeout(r, 1500)); } }
    location.reload();
  }, true);
  return <Load of={backups}>{(b) => <>
    {waiting && <div className="notice warn" role="status"><span>The backup is being put back. This page opens again by itself, in about half a minute.</span><i className="spinner" /></div>}
    {b.problem && <div className="notice bad">{b.problem}</div>}
    <h2>Daily backup</h2>
    <div className="card">
      <Row title="Made every day by itself" note={<>The latest {b.keep} are kept in <code>{b.folder}</code>{b.same_drive && <span className="warn-text"><br />This is the same disk as your documents. If it breaks, both are gone: choose a USB drive or a synced folder.</span>}</>}>
        <div className="row"><button className="btn" onClick={() => { move.reset(); setMoving(!moving); }}>Change folder</button><button className="btn primary" disabled={make.isPending} onClick={() => make.mutate()}>{make.isPending ? "Working…" : "Back up now"}</button></div>
      </Row>
      {moving && (
        <form className="setting" onSubmit={(e: FormEvent<HTMLFormElement>) => { e.preventDefault(); move.mutate(String(new FormData(e.currentTarget).get("folder"))); }}>
          <div className="grow"><input className="input full-width" name="folder" defaultValue={b.folder} aria-label="Folder for backups" required /><ErrorText error={move.error} /></div><button className="btn primary" disabled={move.isPending}>Save</button>
        </form>
      )}
      <Row title="Take one with you" note="Everything as it is now, in one file."><a className="btn" href="/api/export/backup.zip" download><Icon name="download" />Download</a></Row>
    </div>
    <h2>Put a backup back</h2>
    <div className="card">
      {b.backups.map((x) => <Row key={x.name} title={`${day(x.at)}, ${clock(x.at)}`} note={fileSize(x.bytes)}><button className="btn" onClick={() => { restore.reset(); setChosen(x.name); }}>Put back</button></Row>)}
      {!b.backups.length && <Empty icon="refresh" title="No backups yet">The first one is made about a minute after DocuMind starts, once there is a document.</Empty>}
    </div>
    <p className="muted small">A backup holds the keys to your documents, so keep it somewhere safe. With DocuMind closed, <code>python manage.py restore FILE</code> puts any of them back.</p>
    {chosen && <Confirm title="Put this backup back?" text="Everything goes back to how it was then. What you have now is kept in a folder of its own, not deleted." button="Put back" busy={restore.isPending} error={restore.error} onYes={() => restore.mutate(chosen)} onClose={close} />}
  </>}</Load>;
}

/* ---------- reminders ---------- */
export function Reminders() {
  const saved = useQuery(m.reminders), client = useQueryClient();
  const save = useSave(m.reminders.queryKey, (v: { payment_days: number; contract_days: number }) => api("/reminders", "PUT", v), "Saved", false, () => void client.invalidateQueries({ predicate: (x) => ["payments", "today", "notices", "contracts"].includes(String(x.queryKey[0])) }));
  return <Load of={saved}>{(r) => {
    const days = (key: keyof typeof r, label: string, max: number) => (
      <label className="row days"><input className="input" type="number" min={1} max={max} defaultValue={r[key]} key={r[key]} aria-label={label} onBlur={(e) => { const n = Number(e.target.value); if (n !== r[key] && e.target.checkValidity() && n) save.mutate({ ...r, [key]: n }); else e.target.value = String(r[key]); }} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />days before</label>
    );
    return <>
      <h2>When to remind you</h2>
      <div className="card">
        <Row title="Payments" note="Before an invoice is due. Also decides what counts as due soon.">{days("payment_days", "Days before a payment is due", 60)}</Row>
        <Row title="Contracts" note="Before a contract ends, or before the last day to give notice if it renews by itself.">{days("contract_days", "Days before a contract ends", 180)}</Row>
      </div>
      <p className="muted small">Reminders appear behind the bell and on Home, each one once.</p>
    </>;
  }}</Load>;
}

/* ---------- email ---------- */
const SERVERS: [string, string][] = [["imap.gmail.com", "Gmail"], ["imap.mail.yahoo.com", "Yahoo"], ["imap.zoho.in", "Zoho (India)"], ["imap.mail.me.com", "iCloud"], ["", "Other"]];

export function EmailImport() {
  const box = useQuery({ ...m.mailbox, refetchInterval: 60_000 });
  return <Load of={box}>{(b) => (b.connected ? <Connected b={b} /> : <Connect />)}</Load>;
}

function Connected({ b }: { b: Mailbox }) {
  const client = useQueryClient(), toast = useToast();
  const [leaving, setLeaving] = useState(false);
  const stay = useCallback(() => setLeaving(false), []);
  const again = () => client.invalidateQueries({ queryKey: m.mailbox.queryKey });
  const check = useAction(() => api<{ added: number }>("/mailbox/check", "POST"), (r) => { toast(r.added ? `${plural(r.added, "document")} added` : "No new documents"); void again(); void client.invalidateQueries({ queryKey: q.docs.queryKey }); });
  const leave = useSave<void>(m.mailbox.queryKey, () => api("/mailbox", "DELETE"), "Disconnected. The password has been removed.", true, stay);
  return <>
    <h2>Email import</h2>
    {b.problem && <div className="notice bad">{b.problem}</div>}
    <div className="card">
      <Row title={b.username!} note={<>{b.checked ? `Checked ${dayInText(b.checked)} at ${clock(b.checked)}. ` : "Not checked yet. "}{plural(b.imported ?? 0, "document")} added so far.{b.only_from?.length ? <><br />Only from {b.only_from.join(", ")}</> : ""}</>}>
        <div className="row"><button className="btn" disabled={check.isPending} onClick={() => check.mutate()}><Icon name="refresh" />{check.isPending ? "Checking…" : "Check now"}</button><button className="btn danger" onClick={() => { leave.reset(); setLeaving(true); }}>Disconnect</button></div>
      </Row>
    </div>
    <p className="muted small">Attachments of new messages are read every five minutes. Nothing in your mailbox is changed.</p>
    {leaving && <Confirm title="Stop reading this mailbox?" text="Documents that were already added stay here." button="Disconnect" busy={leave.isPending} error={leave.error} onYes={() => leave.mutate()} onClose={stay} />}
  </>;
}

function Connect() {
  const [server, setServer] = useState(SERVERS[0][0]);
  const connect = useSave(m.mailbox.queryKey, (body: object) => api("/mailbox", "PUT", body), "Connected", true);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget), text = (k: string) => String(f.get(k) ?? "").trim();
    connect.mutate({ host: server || text("host"), username: text("username"), password: String(f.get("password")), folder: text("folder") || "INBOX", only_from: text("only_from").split(/[,;\s]+/).filter(Boolean) });
  };
  return <>
    <h2>Email import</h2>
    <p className="muted before-form">Invoices sent to your mailbox can be added by themselves. Only messages that arrive from now on are read, and nothing in your mailbox is changed.</p>
    <form className="card pad stack two" onSubmit={submit}>
      <label className={server ? "all-columns" : ""}>Mail service<select className="input" value={server} onChange={(e) => setServer(e.target.value)}>{SERVERS.map(([host, name]) => <option key={name} value={host}>{name}</option>)}</select></label>
      {!server && <label>Mail server (IMAP)<input className="input" name="host" placeholder="imap.example.com" required /></label>}
      <label>Email address<input className="input" name="username" autoComplete="off" required /></label>
      <label>App password<PasswordInput name="password" autoComplete="new-password" required aria-describedby="app-password" /></label>
      <p id="app-password" className="muted small all-columns">Make an app password in your mail account's security settings, and use it here instead of your normal one. It is stored encrypted on this computer. Outlook and Microsoft 365 don't allow this: forward invoices from there to another mailbox.</p>
      <label>Only from<input className="input" name="only_from" placeholder="sharma.in, billing@acme.com" /><span className="muted small">Addresses or company domains. Empty: from anyone</span></label>
      <label>Folder<input className="input" name="folder" placeholder="INBOX" /></label>
      <div className="all-columns"><ErrorText error={connect.error} /><button className="btn primary" disabled={connect.isPending}>{connect.isPending ? "Connecting…" : "Connect"}</button></div>
    </form>
  </>;
}

/* ---------- this computer ---------- */
const GB = 1_073_741_824, size = (bytes: number) => (bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : bytes ? fileSize(bytes) : "None");
const PARTS: [keyof Storage["used"], string][] = [["documents", "Documents"], ["database", "Database"], ["search", "Search index"], ["history", "Run history"], ["backups", "Backups"], ["models", "Language and reading models"]];

export function Computer() {
  const start = useQuery(m.autostart), space = useQuery(m.storage), toast = useToast();
  const turn = useSave(m.autostart.queryKey, (on: boolean) => api("/autostart", "PUT", { on }));
  const icon = useAction(() => api("/autostart/icon", "POST"), () => toast("There is a DocuMind icon on your desktop now"));
  return <>
    {start.data?.available && <>
      <h2>Starting</h2>
      <div className="card">
        <Row title="Start with Windows" note="Runs in the background from the moment you sign in, with an icon next to the clock and no extra windows."><Switch label="Start with Windows" on={start.data.on} disabled={turn.isPending} onChange={(v) => turn.mutate(v)} /></Row>
        <Row title="Icon on the desktop" note="Opens DocuMind, and starts it first if it isn't running."><button className="btn" disabled={icon.isPending} onClick={() => icon.mutate()}>Make an icon</button></Row>
      </div>
    </>}
    <h2>Space used</h2>
    <Load of={space}>{(s) => (
      <div className="card pad space">
        <p><b>{size(s.total)}</b> <span className="muted">used by DocuMind, {(s.free / GB).toFixed(0)} GB free on this disk</span></p>
        <div className="space-bar" aria-hidden="true">{PARTS.map(([k]) => <i key={k} className={k} style={{ flexGrow: s.used[k] }} />)}</div>
        <ul>{PARTS.map(([k, name]) => <li key={k}><i className={k} />{name}<span className="muted">{size(s.used[k])}</span></li>)}</ul>
      </div>
    )}</Load>
  </>;
}

/* ---------- problems ---------- */
export function ProblemLog() {
  return <Load of={useQuery(m.problems)}>{(p) => <>
    <h2>Problems</h2>
    {p.problems.length ? <div className="card">{p.problems.map((x, i) => (
      <details className="problem" key={i}><summary><Tag tone={x.level === "warning" ? "warn" : "bad"}>{x.level === "warning" ? "Warning" : "Error"}</Tag><span>{x.text}</span><span className="muted small nowrap">{day(x.at.replace(" ", "T"))}, {clock(x.at.replace(" ", "T"))}</span></summary><pre>{x.details}</pre></details>
    ))}</div> : <div className="card"><Empty icon="ok" title="No problems">Errors and warnings appear here, so you don't have to look in a terminal window.</Empty></div>}
    <p className="muted small">Kept in <code>{p.file}</code></p>
  </>}</Load>;
}

/* ---------- run history ---------- */
export function RunHistoryRow() {
  const { data } = useQuery(m.runHistory);
  const turn = useSave(m.runHistory.queryKey, (encrypted: boolean) => api("/run-history", "PUT", { encrypted }));
  if (!data) return null;
  return <>
    <h2>Run history files</h2>
    <div className="card">
      <Row title="Encrypt these files" note={<>{data.encrypted ? "Only DocuMind can open them now." : "They are readable JSON now, so anyone who can open the folder can read them."}<br /><code>{data.folder}</code></>}><Switch label="Encrypt the run history files" on={data.encrypted} disabled={turn.isPending} onChange={(v) => turn.mutate(v)} /></Row>
      <Row title="Readable copy" note="All of them as JSON in one zip file."><a className="btn" href="/api/export/run-history.zip" download><Icon name="download" />Download</a></Row>
    </div>
  </>;
}
