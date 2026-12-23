import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { api, busy, q, useRefresh } from "../api";
import { useAsk } from "../ask/state";
import { dateText, day, describe, kindName, plural, rupees } from "../format";
import { m, type Filters, type Found } from "../more";
import { Confirm, Popover, useAction, useToast } from "../overlays";
import { setPrefs, usePrefs } from "../prefs";
import type { Doc, Kind } from "../types";
import { Choices, Empty, Icon, Page, Problem, Skeleton, StatusTag, Thumb } from "../ui";
import { DropZone, useUploads } from "../uploads";

const ORDERS: Record<string, string> = { new: "Newest first", old: "Oldest first", name: "By name", total: "Largest amount first" };
const KINDS: [string, string][] = [["", "All"], ["invoice", "Invoices"], ["contract", "Contracts"], ["policy", "Policies"], ["other", "Others"]];
const STATES: [string, string][] = [["", "Any status"], ["alert", "With an alert"], ["in_review", "Needs checking"], ["failed", "Couldn't be read"], ["ready", "Ready"]];

export function Documents() {
  const { start } = useUploads();
  const { docView } = usePrefs();
  const all = useQuery(q.docs).data;
  // Filters live in the address, so Back and bookmarks keep them.
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? "";
  const set = useCallback((k: string, v: string) => setParams((p) => { if (v) p.set(k, v); else p.delete(k); return p; }, { replace: true }), [setParams]);
  const filters = { q: get("q"), kind: get("type"), status: get("status"), vendor: get("vendor"), tag: get("tag"), start: get("start"), end: get("end"), sort: ORDERS[get("sort")] ? get("sort") : "new" };
  const { data, error, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } = useInfiniteQuery(m.library(filters));
  const [text, setText] = useState(filters.q);
  useEffect(() => {                                         // searches when the typing pauses
    if (text.trim() === filters.q) return;
    const t = setTimeout(() => set("q", text.trim()), 300);
    return () => clearTimeout(t);
  }, [text, filters.q, set]);
  const amount = all?.length;
  useEffect(() => { void refetch(); }, [amount, refetch]);  // a new document belongs in the list at once
  const [picked, setPicked] = useState<number[]>([]);
  const toggle = (id: number) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const live = new Map(all?.map((d) => [d.id, d])), first = data?.pages[0];
  const shown = (data?.pages.flatMap((p) => p.documents) ?? []).map((d) => ({ ...d, ...live.get(d.id) }));
  const chosen = (all ?? []).filter((d) => picked.includes(d.id));
  const has = (k: string) => (k ? first?.kinds[k as Kind] ?? 0 : Object.values(first?.kinds ?? {}).reduce((a, b) => a + b, 0));
  const none = all && !all.length, grid = docView === "grid" && !filters.q;          // what a search found reads better in full lines
  return (
    <Page title="Documents" note={all && plural(all.length, "document")} actions={<Link className="btn" to="/bin"><Icon name="trash" />Bin</Link>}>
      {none ? <><DropZone onFiles={(files) => start(files)} /><Empty title="No documents yet">Add invoices, contracts or policies, and they'll be read right away.</Empty></> : (
        <div className="toolbar">
          <Choices label="Type" value={filters.kind} onChange={(v) => set("type", v)} options={KINDS.filter(([k]) => !k || k === filters.kind || has(k)).map(([k, name]) => [k, `${name} ${has(k)}`])} />
          <input className="input" type="search" placeholder="Search inside documents" aria-label="Search inside documents" value={text} onChange={(e) => setText(e.target.value)} />
          <FilterButton filters={filters} set={set} vendors={[...new Set((all ?? []).map((d) => d.vendor).filter((v) => !!v))].sort() as string[]} />
          <select className="input" aria-label="Order" value={filters.sort} onChange={(e) => set("sort", e.target.value === "new" ? "" : e.target.value)}>{Object.entries(ORDERS).map(([k, name]) => <option key={k} value={k}>{name}</option>)}</select>
          {!filters.q && <div className="row view-switch">
            <button className="icon-btn" aria-label="Show as pictures" title="Show as pictures" aria-pressed={docView === "grid"} onClick={() => setPrefs({ docView: "grid" })}><Icon name="grid" /></button>
            <button className="icon-btn" aria-label="Show as a list" title="Show as a list" aria-pressed={docView === "list"} onClick={() => setPrefs({ docView: "list" })}><Icon name="list" /></button>
          </div>}
        </div>
      )}
      {error && <Problem error={error} retry={() => void refetch()} />}
      {!data && !error && <Skeleton rows={6} />}
      {data && !none && !shown.length && <Empty icon="search" title="No documents match"><button className="link" onClick={() => { setText(""); setParams({}, { replace: true }); }}>Show all documents</button></Empty>}
      {grid ? (
        <div className={`doc-grid${picked.length ? " picking" : ""}`}><AnimatePresence initial={false}>
          {shown.map((d) => (
            <motion.div key={d.id} layout="position" className={`doc-card${picked.includes(d.id) ? " picked" : ""}`} initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.95 }} transition={{ duration: 0.2 }}>
              <Link to={`/documents/${d.id}`}>
                <Thumb doc={d} />
                <span className="doc-card-text"><b>{d.name}</b><span className="muted small">{describe(d)}</span><Lines found={d.found} words={filters.q} /><Tags names={d.tags} /><span className="row between"><StatusTag doc={d} /><span className="muted small">{day(d.created_at)}</span></span></span>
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
              <td><Link to={`/documents/${d.id}`}>{d.name}</Link><Lines found={d.found} words={filters.q} /><Tags names={d.tags} /></td><td className="muted wide">{kindName(d.kind)}</td><td className="muted wide nowrap">{dateText(d.invoice_date)}</td><td className="num wide">{rupees(d.total)}</td><td className="muted wide nowrap">{day(d.created_at)}</td><td><StatusTag doc={d} /></td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {hasNextPage && <div className="show-more"><button className="btn" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>{isFetchingNextPage ? "Loading…" : `Show more of ${first?.total}`}</button></div>}
      <AnimatePresence>{chosen.length > 0 && <PickedBar docs={chosen} clear={() => setPicked([])} />}</AnimatePresence>
    </Page>
  );
}

function FilterButton({ filters, set, vendors }: { filters: Filters; set: (k: string, v: string) => void; vendors: string[] }) {
  const tags = useQuery(m.tags).data ?? [];
  const on = [filters.status, filters.vendor, filters.tag, filters.start, filters.end].filter(Boolean).length;
  return (
    <Popover label={on ? `Filters, ${on} on` : "Filters"} side="right" className={`btn${on ? " on" : ""}`} boxClass="filters" button={<><Icon name="lines" />Filters{on > 0 && <em>{on}</em>}</>}>
      {() => (
        <div className="stack">
          <label>Status<select className="input" value={filters.status} onChange={(e) => set("status", e.target.value)}>{STATES.map(([k, name]) => <option key={k} value={k}>{name}</option>)}</select></label>
          {vendors.length > 0 && <label>Vendor<select className="input" value={filters.vendor} onChange={(e) => set("vendor", e.target.value)}><option value="">Any vendor</option>{[...new Set([...vendors, ...(filters.vendor ? [filters.vendor] : [])])].map((v) => <option key={v}>{v}</option>)}</select></label>}
          {tags.length > 0 && <label>Tag<select className="input" value={filters.tag} onChange={(e) => set("tag", e.target.value)}><option value="">Any tag</option>{tags.map((t) => <option key={t.name} value={t.name}>{t.name} ({t.documents})</option>)}</select></label>}
          <label>From<input className="input" type="date" value={filters.start} max={filters.end || undefined} onChange={(e) => set("start", e.target.value)} /></label>
          <label>Until<input className="input" type="date" value={filters.end} min={filters.start || undefined} onChange={(e) => set("end", e.target.value)} /></label>
          <p className="muted small">An invoice counts by its own date, other documents by the day they were added.</p>
          {on > 0 && <button type="button" className="btn" onClick={() => ["status", "vendor", "tag", "start", "end"].forEach((k) => set(k, ""))}>Clear filters</button>}
        </div>
      )}
    </Popover>
  );
}

/** Where the searched words are in a document. */
function Lines({ found, words }: { found?: Found[]; words: string }) {
  const parts = words.split(/[\s,;]+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!found?.length || !parts.length) return null;
  const split = new RegExp(`(${parts.join("|")})`, "gi");
  return <>{found.map((f, i) => <span className="found-line small" key={i}>{f.text.split(split).map((x, n) => (n % 2 ? <mark key={n}>{x}</mark> : x))}<span className="muted"> page {f.page}</span></span>)}</>;
}
const Tags = ({ names }: { names?: string[] }) => (names?.length ? <span className="tags">{names.map((n) => <span className="tag" key={n}>{n}</span>)}</span> : null);

/** What can be done with several documents at once. */
function PickedBar({ docs, clear }: { docs: Doc[]; clear: () => void }) {
  const go = useNavigate(), { ask } = useAsk(), refresh = useRefresh(), toast = useToast();
  const [asking, setAsking] = useState(false);
  const stopAsking = useCallback(() => setAsking(false), []);
  const readable = docs.filter((d) => d.status === "ready" || d.status === "in_review"), idle = docs.filter((d) => !busy(d));
  const pair = docs.length === 2 && readable.length === 2 && readable.every((d) => d.kind !== "invoice");
  const undo = useAction(async (bins: number[]) => { for (const b of bins) await api(`/bin/${b}/restore`, "POST"); }, async () => { toast("Put back"); await refresh(); });
  const remove = useAction(async () => { const bins: number[] = []; for (const d of idle) bins.push((await api<{ bin_id: number }>(`/documents/${d.id}`, "DELETE")).bin_id); return bins; }, async (bins) => {
    toast(`${plural(bins.length, "document")} moved to the bin`, { text: "Undo", run: () => undo.mutate(bins) });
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
      {asking && <Confirm title={`Delete ${plural(idle.length, "document")}?`} text={`${idle.slice(0, 4).map((d) => d.name).join(", ")}${idle.length > 4 ? ` and ${idle.length - 4} more` : ""} ${idle.length === 1 ? "moves" : "move"} to the bin, where you can put ${idle.length === 1 ? "it" : "them"} back for 30 days.`} button="Delete" busy={remove.isPending} error={remove.error} onYes={() => remove.mutate()} onClose={stopAsking} />}
    </motion.div>
  );
}
