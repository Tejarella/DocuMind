import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { api, busy, q, useRefresh } from "../api";
import { useAsk } from "../ask/state";
import { dateText, day, describe, kindName, plural, rupees } from "../format";
import { Confirm, useAction, useToast } from "../overlays";
import { setPrefs, usePrefs } from "../prefs";
import type { Doc } from "../types";
import { Choices, Empty, Icon, Page, Problem, Skeleton, StatusTag, Thumb } from "../ui";
import { DropZone, useUploads } from "../uploads";

const ORDERS: Record<string, [string, (a: Doc, b: Doc) => number]> = {
  new: ["Newest first", (a, b) => b.id - a.id], old: ["Oldest first", (a, b) => a.id - b.id], name: ["By name", (a, b) => a.name.localeCompare(b.name)],
  total: ["Largest amount first", (a, b) => (b.total ?? -1) - (a.total ?? -1)],
};

export function Documents() {
  const { start } = useUploads();
  const { docView } = usePrefs();
  const { data, error, refetch } = useQuery(q.docs);
  // Filters live in the address, so Back and bookmarks keep them.
  const [params, setParams] = useSearchParams();
  const text = params.get("q") ?? "", kind = params.get("type") ?? "", order = ORDERS[params.get("sort") ?? ""] ? params.get("sort")! : "new";
  const set = (k: string, v: string) => setParams((p) => { if (v) p.set(k, v); else p.delete(k); return p; }, { replace: true });
  const [picked, setPicked] = useState<number[]>([]);
  const toggle = (id: number) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const has = (k: string) => (data ?? []).filter((d) => !k || d.kind === k).length;
  const shown = (data ?? []).filter((d) => (!kind || d.kind === kind) && `${d.name} ${d.filename}`.toLowerCase().includes(text.trim().toLowerCase())).sort(ORDERS[order][1]);
  const chosen = (data ?? []).filter((d) => picked.includes(d.id));
  const kinds: [string, string][] = [["", "All"], ["invoice", "Invoices"], ["contract", "Contracts"], ["policy", "Policies"], ["other", "Other"]];
  return (
    <Page title="Documents" note={data && plural(data.length, "document")}>
      {data && !data.length ? <><DropZone onFiles={(files) => start(files)} /><Empty title="No documents yet">Add invoices, contracts or policies, and they'll be read right away.</Empty></> : (
        <div className="toolbar">
          <Choices label="Type" value={kind} onChange={(v) => set("type", v)} options={kinds.filter(([k]) => !k || k === kind || has(k)).map(([k, name]) => [k, `${name} ${has(k)}`])} />
          <input className="input" type="search" placeholder="Filter by name" aria-label="Filter by name" value={text} onChange={(e) => set("q", e.target.value)} />
          <select className="input" aria-label="Order" value={order} onChange={(e) => set("sort", e.target.value === "new" ? "" : e.target.value)}>{Object.entries(ORDERS).map(([k, [name]]) => <option key={k} value={k}>{name}</option>)}</select>
          <div className="row view-switch">
            <button className="icon-btn" aria-label="Show as pictures" title="Show as pictures" aria-pressed={docView === "grid"} onClick={() => setPrefs({ docView: "grid" })}><Icon name="grid" /></button>
            <button className="icon-btn" aria-label="Show as a list" title="Show as a list" aria-pressed={docView === "list"} onClick={() => setPrefs({ docView: "list" })}><Icon name="list" /></button>
          </div>
        </div>
      )}
      {error && <Problem error={error} retry={() => void refetch()} />}
      {!data && !error && <Skeleton rows={6} />}
      {data && data.length > 0 && !shown.length && <Empty icon="search" title="No documents match"><button className="link" onClick={() => setParams({}, { replace: true })}>Show all documents</button></Empty>}
      {docView === "grid" ? (
        <div className={`doc-grid${picked.length ? " picking" : ""}`}><AnimatePresence initial={false}>
          {shown.map((d) => (
            <motion.div key={d.id} layout="position" className={`doc-card${picked.includes(d.id) ? " picked" : ""}`} initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.95 }} transition={{ duration: 0.2 }}>
              <Link to={`/documents/${d.id}`}>
                <Thumb doc={d} />
                <span className="doc-card-text"><b>{d.name}</b><span className="muted small">{describe(d)}</span><span className="row between"><StatusTag doc={d} /><span className="muted small">{day(d.created_at)}</span></span></span>
              </Link>
              <input type="checkbox" aria-label={`Choose ${d.name}`} checked={picked.includes(d.id)} onChange={() => toggle(d.id)} />
            </motion.div>
          ))}
        </AnimatePresence></div>
      ) : shown.length > 0 && (
        <div className="card scroll"><table>
          <thead><tr><th className="tick-column"><input type="checkbox" aria-label="Choose all" checked={shown.every((d) => picked.includes(d.id))} onChange={(e) => setPicked(e.target.checked ? shown.map((d) => d.id) : [])} /></th><th>Name</th><th className="wide">Type</th><th className="wide">Date</th><th className="num wide">Total</th><th className="wide">Added</th><th>Status</th></tr></thead>
          <tbody>{shown.map((d) => (
            <tr key={d.id} className={picked.includes(d.id) ? "picked" : ""}>
              <td className="tick-column"><input type="checkbox" aria-label={`Choose ${d.name}`} checked={picked.includes(d.id)} onChange={() => toggle(d.id)} /></td>
              <td><Link to={`/documents/${d.id}`}>{d.name}</Link></td><td className="muted wide">{kindName(d.kind)}</td><td className="muted wide nowrap">{dateText(d.invoice_date)}</td><td className="num wide">{rupees(d.total)}</td><td className="muted wide nowrap">{day(d.created_at)}</td><td><StatusTag doc={d} /></td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      <AnimatePresence>{chosen.length > 0 && <PickedBar docs={chosen} clear={() => setPicked([])} />}</AnimatePresence>
    </Page>
  );
}

/** What can be done with several documents at once. */
function PickedBar({ docs, clear }: { docs: Doc[]; clear: () => void }) {
  const go = useNavigate(), { ask } = useAsk(), refresh = useRefresh(), toast = useToast();
  const [asking, setAsking] = useState(false);
  const stopAsking = useCallback(() => setAsking(false), []);
  const readable = docs.filter((d) => d.status === "ready" || d.status === "in_review"), idle = docs.filter((d) => !busy(d));
  const pair = docs.length === 2 && readable.length === 2 && readable.every((d) => d.kind !== "invoice");
  const remove = useAction(async () => { for (const d of idle) await api(`/documents/${d.id}`, "DELETE"); }, async () => {
    toast(`${plural(idle.length, "document")} deleted`);
    setAsking(false);
    clear();
    await refresh();
  }, true);
  return (
    <motion.div className="picked-bar" role="toolbar" aria-label="Chosen documents" initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 30 }} transition={{ type: "spring", stiffness: 420, damping: 34 }}>
      <b>{docs.length} chosen</b>
      {readable.length > 0 && readable.length <= 20 && <button className="btn primary" onClick={() => void go(`/ask?${readable.map((d) => `doc=${d.id}`).join("&")}`)}><Icon name="ask" />Ask about {readable.length === 1 ? "it" : "them"}</button>}
      {pair && <button className="btn" onClick={() => { ask(`Compare ${docs[0].name} and ${docs[1].name}`, null, docs.map((d) => d.id)); void go("/ask"); }}><Icon name="compare" />Compare</button>}
      {idle.length > 0 && <button className="btn danger" onClick={() => { remove.reset(); setAsking(true); }}><Icon name="trash" />Delete</button>}
      <button className="icon-btn" aria-label="Choose none" title="Choose none" onClick={clear}><Icon name="close" /></button>
      {asking && <Confirm title={`Delete ${plural(idle.length, "document")}?`} text={`${idle.slice(0, 4).map((d) => d.name).join(", ")}${idle.length > 4 ? ` and ${idle.length - 4} more` : ""}, and everything read from ${idle.length === 1 ? "it" : "them"}, will be removed for good.`} button="Delete" busy={remove.isPending} error={remove.error} onYes={() => remove.mutate()} onClose={stopAsking} />}
    </motion.div>
  );
}
