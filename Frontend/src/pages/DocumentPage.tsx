import { useQuery } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { api, busy, q, useRefresh } from "../api";
import { ContractView } from "../components/ContractView";
import { FlagList } from "../components/FlagList";
import { InvoiceView } from "../components/InvoiceView";
import { TagEditor } from "../components/TagEditor";
import { dayInText, kindName, plural } from "../format";
import { Confirm, Menu, useAction, useToast } from "../overlays";
import type { FullDoc } from "../types";
import { Choices, Empty, Icon, Page, Paper, Problem, Skeleton, StatusTag } from "../ui";
import { Steps } from "../uploads";
import { ContractTerms } from "./Contracts";
import { PaymentLine } from "./Payments";

export function DocumentPage() {
  const id = Number(useParams().id);
  const toast = useToast(), go = useNavigate(), refresh = useRefresh();
  const [params] = useSearchParams();
  const [asking, setAsking] = useState(false);
  const [view, setView] = useState<"read" | "original">("read");
  const stopAsking = useCallback(() => setAsking(false), []);
  const list = useQuery(q.docs);
  const summary = list.data?.find((d) => d.id === id);
  const reading = !!summary && busy(summary);
  // While it's being read, the list already brings the live steps. The rest is loaded once that is over.
  const full = useQuery({
    ...q.doc(id), queryKey: ["doc", id, summary?.status ?? ""], enabled: Number.isInteger(id) && !list.isPending && !reading,
    placeholderData: (old) => (old?.id === id ? old : undefined),          // stays on screen while a change is saved
  });
  const loaded = reading ? undefined : full.data;
  const d = loaded ?? summary;

  const undo = useAction((bin: number) => api(`/bin/${bin}/restore`, "POST"), async () => { toast("Put back"); await refresh(); });
  const remove = useAction(() => api<{ bin_id: number }>(`/documents/${id}`, "DELETE"), async (r) => {
    toast("Moved to the bin", { text: "Undo", run: () => undo.mutate(r.bin_id) });
    await go("/documents");
    void refresh();
  }, true);
  const retry = useAction(() => api(`/documents/${id}/retry`, "POST"), refresh);
  const supersede = useAction((v: boolean) => api(`/documents/${id}/superseded`, "POST", { superseded: v }), async (_, v) => {
    toast(v ? "Marked as replaced. Answers no longer use it." : "Marked as current");
    await refresh();
  });
  const approved = async (fixed: number) => {
    toast(fixed ? `Approved, with ${plural(fixed, "correction")} saved` : "Approved");
    const next = params.has("review") && list.data?.find((x) => x.status === "in_review" && x.id !== id);
    if (next) await go(`/documents/${next.id}?review`);
    else if (params.has("review")) await go("/review");
    await refresh();
  };

  if (!d) return <Page title="Document">{full.error || !Number.isInteger(id) ? <Empty title={full.error?.message ?? "Document not found."}><Link to="/documents">All documents</Link></Empty> : <Skeleton rows={6} />}</Page>;
  const usable = d.status === "ready" || d.status === "in_review";
  return (
    <Page title={d.name}
      note={<><StatusTag doc={d} /> {kindName(d.kind)}{d.pages > 0 && `, ${plural(d.pages, "page")}`}, added {dayInText(d.created_at)}.</>}
      actions={!busy(d) && <>
        {usable && <Link className="btn primary" to={`/ask?doc=${id}`}><Icon name="ask" />Ask about it</Link>}
        <Menu label="More" side="right" className="btn icon-only" groups={[
          d.status === "ready" && d.kind !== "invoice" ? [{ text: d.superseded ? "Mark as current" : "Mark as replaced", note: d.superseded ? "Answers use it again" : "Answers stop using it", icon: "refresh", onClick: () => supersede.mutate(!d.superseded) }] : [],
          [{ text: "Download the original", icon: "download", onClick: () => location.assign(`/api/documents/${id}/original`) }], [{ text: "Delete", icon: "trash", danger: true, onClick: () => { remove.reset(); setAsking(true); } }],
        ]} />
      </>}>
      {busy(d) && (
        <div className="card pad being-read">
          <span className="upload-paper large reading"><Paper kind={d.kind} /></span>
          <div><h2>Reading this document</h2><p className="muted">You can leave this page. It carries on by itself.</p><Steps doc={d} /></div>
        </div>
      )}
      {d.status === "failed" && <div className="card pad"><div className="notice bad">{d.error}</div><Steps doc={d} /><button className="btn primary" disabled={retry.isPending} onClick={() => retry.mutate()}>Try again</button></div>}
      {full.error && <Problem error={full.error} retry={() => void full.refetch()} />}
      {!busy(d) && !loaded && !full.error && <Skeleton rows={6} />}
      {usable && <TagEditor docId={id} />}
      {loaded && !busy(loaded) && loaded.status !== "failed" && <>
        <FlagList docId={id} />
        {loaded.kind === "invoice" && loaded.status === "ready" && <PaymentLine docId={id} />}
        {loaded.kind === "contract" && loaded.status === "ready" && <ContractTerms docId={id} />}
        {loaded.invoice ? <InvoiceView key={loaded.status} d={loaded} onApproved={approved} /> : <>
          <div className="toolbar"><Choices label="Show" value={view} onChange={setView} options={[["read", loaded.clauses.length ? "Clauses and risks" : "Text"], ["original", "Original pages"]]} /></div>
          {view === "original" ? <Pages d={loaded} />
            : loaded.clauses.length ? <ContractView clauses={loaded.clauses} />
            : <div className="card text-pages">{loaded.text.map((p) => <section key={p.number}><p className="muted small">Page {p.number}</p><div className="doc-text">{p.text}</div></section>)}</div>}
        </>}
      </>}
      {asking && <Confirm title="Delete this document?" text={`${d.name} moves to the bin. You can put it back for 30 days.`} button="Delete" busy={remove.isPending} error={remove.error} onYes={() => remove.mutate()} onClose={stopAsking} />}
    </Page>
  );
}

/** Pictures of the real pages. Word files have none. */
function Pages({ d }: { d: FullDoc }) {
  const [none, setNone] = useState(false);
  if (none) return <div className="card"><Empty title="There are no pictures of these pages">Word files are read as text only.</Empty></div>;
  return <div className="original">{d.text.map((p) => <img key={p.number} className="card" src={`/api/documents/${d.id}/pages/${p.number}`} alt={`Page ${p.number}`} loading="lazy" onError={() => setNone(true)} />)}</div>;
}
