import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { busy, q } from "../api";
import { day, dayInText, kindName, plural } from "../format";
import { setPrefs, usePrefs } from "../prefs";
import type { Doc } from "../types";
import { Choices, Empty, Icon, Page, Paper, Problem, Skeleton, StatusTag, useMe } from "../ui";
import { useUpload } from "../uploads";

export function Documents() {
  const { can } = useMe();
  const upload = useUpload();
  const { docView } = usePrefs();
  const { data, error, refetch } = useQuery(q.docs);
  // Filters live in the address, so Back and shared links keep them.
  const [params, setParams] = useSearchParams();
  const text = params.get("q") ?? "", kind = params.get("type") ?? "", sort = params.get("sort") ?? "new";
  const set = (k: string, v: string) => setParams((p) => { if (v) p.set(k, v); else p.delete(k); return p; }, { replace: true });
  const shown = (data ?? []).filter((d) => (!kind || d.kind === kind) && `${d.name} ${d.filename}`.toLowerCase().includes(text.trim().toLowerCase()));
  if (sort === "name") shown.sort((a, b) => a.name.localeCompare(b.name));
  if (sort === "old") shown.reverse();
  return (
    <Page title="Documents" note={data && `${plural(data.length, "document")} you can open.`}>
      <div className="toolbar">
        <Choices label="Type" value={kind} onChange={(v) => set("type", v)} options={[["", "All"], ["invoice", "Invoices"], ["contract", "Contracts"], ["policy", "Policies"], ["other", "Other"]]} />
        <input className="input" type="search" placeholder="Filter by name" aria-label="Filter by name" value={text} onChange={(e) => set("q", e.target.value)} />
        <select className="input" aria-label="Order" value={sort} onChange={(e) => set("sort", e.target.value === "new" ? "" : e.target.value)}><option value="new">Newest first</option><option value="old">Oldest first</option><option value="name">By name</option></select>
        <div className="row view-switch">
          <button className="icon-btn" aria-label="Show as pictures" aria-pressed={docView === "grid"} onClick={() => setPrefs({ docView: "grid" })}><Icon name="grid" /></button>
          <button className="icon-btn" aria-label="Show as a list" aria-pressed={docView === "list"} onClick={() => setPrefs({ docView: "list" })}><Icon name="list" /></button>
        </div>
      </div>
      {error && <Problem error={error} retry={() => void refetch()} />}
      {!data && !error && <Skeleton rows={6} />}
      {data && !shown.length && (data.length
        ? <Empty title="No documents match">Try another name or type.</Empty>
        : <Empty title="No documents yet">{can("upload") && <button className="btn primary" onClick={() => upload()}>Upload the first one</button>}</Empty>)}
      {docView === "grid" ? <div className="grid">{shown.map((d) => <DocCard key={d.id} d={d} />)}</div> : shown.length > 0 && (
        <div className="card scroll"><table>
          <thead><tr><th>Name</th><th className="wide">Type</th><th className="wide">Visible to</th><th className="wide">Added</th><th>Status</th></tr></thead>
          <tbody>{shown.map((d) => <tr key={d.id}><td><Link to={`/documents/${d.id}`}>{d.name}</Link>{d.restricted && <span className="muted small"> Restricted</span>}</td><td className="muted wide">{kindName(d.kind)}</td><td className="muted wide">{d.departments.join(", ")}</td><td className="muted wide">{day(d.created_at)}</td><td><StatusTag doc={d} /></td></tr>)}</tbody>
        </table></div>
      )}
    </Page>
  );
}

function DocCard({ d }: { d: Doc }) {
  const { can } = useMe();
  const [noPicture, setNoPicture] = useState(false);
  const picture = can("originals") && !busy(d) && d.status !== "failed" && !noPicture;
  return (
    <Link className="doc-card" to={`/documents/${d.id}`}>
      <div className={`preview${d.status === "processing" ? " reading" : ""}`}>{picture ? <img src={`/api/documents/${d.id}/pages/1`} alt="" loading="lazy" onError={() => setNoPicture(true)} /> : <Paper kind={d.kind} />}</div>
      <div className="doc-card-text"><b className="clip" title={d.name}>{d.name}</b><p className="muted small">{kindName(d.kind)}, {dayInText(d.created_at)}{d.restricted && ", restricted"}</p><StatusTag doc={d} /></div>
    </Link>
  );
}
