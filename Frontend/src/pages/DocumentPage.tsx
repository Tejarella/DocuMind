import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { api, busy, q } from "../api";
import { ContractView } from "../components/ContractView";
import { FlagList } from "../components/FlagList";
import { InvoiceView } from "../components/InvoiceView";
import { dayInText, kindName } from "../format";
import { Confirm, Empty, Page, Problem, Skeleton, StatusTag, useAction, useMe, useToast } from "../ui";
import { Steps } from "../uploads";

export function DocumentPage() {
  const id = Number(useParams().id);
  const { can } = useMe();
  const toast = useToast();
  const go = useNavigate();
  const client = useQueryClient();
  const [params] = useSearchParams();
  const [asking, setAsking] = useState(false);
  const stopAsking = useCallback(() => setAsking(false), []);
  const list = useQuery(q.docs);
  const summary = list.data?.find((d) => d.id === id);
  const reading = !!summary && busy(summary);
  // While it's being read, the list already brings the live steps; load the rest once that is over.
  const full = useQuery({
    ...q.doc(id), queryKey: ["doc", id, summary?.status ?? ""], enabled: Number.isInteger(id) && !list.isPending && !reading,
    placeholderData: (old) => (old?.id === id ? old : undefined),          // stays on screen while a change is saved
  });
  const loaded = reading ? undefined : full.data;
  const d = loaded ?? summary;
  const refresh = () => client.invalidateQueries({ predicate: (x) => x.queryKey[0] !== "me" });

  const remove = useAction(() => api(`/documents/${id}`, "DELETE"), async () => {
    toast("Deleted");
    await go("/documents");
    void client.invalidateQueries({ predicate: (x) => ["docs", "overview", "flags"].includes(String(x.queryKey[0])) });
  }, true);
  const retry = useAction(() => api(`/documents/${id}/retry`, "POST"), refresh);
  const supersede = useAction((v: boolean) => api(`/documents/${id}/superseded`, "POST", { superseded: v }), refresh);

  const approved = async (fixed: number) => {
    toast(fixed ? `Approved, with ${fixed} correction${fixed > 1 ? "s" : ""} saved` : "Approved");
    const next = params.has("review") && list.data?.find((x) => x.status === "in_review" && x.id !== id);
    if (next) await go(`/documents/${next.id}?review`);
    else if (params.has("review")) await go("/review");
    await refresh();
  };

  if (!d) return <Page title="Document">{full.error || !Number.isInteger(id) ? <Empty title={full.error?.message ?? "Document not found."}><Link to="/documents">All documents</Link></Empty> : <Skeleton rows={6} />}</Page>;
  const shared = d.departments.includes("Everyone") ? "everyone" : d.departments.join(", ");
  return (
    <Page title={d.name}
      note={<><StatusTag doc={d} /> {kindName(d.kind)}, added {dayInText(d.created_at)}. Visible to {shared}{d.restricted && ", department heads only"}.</>}
      actions={!busy(d) && <>
        {can("review") && d.status === "ready" && d.kind !== "invoice" && <button className="btn" disabled={supersede.isPending} onClick={() => supersede.mutate(!d.superseded)}>{d.superseded ? "Mark as current" : "Mark as superseded"}</button>}
        {can("resolve") && <button className="btn danger" onClick={() => setAsking(true)}>Delete</button>}
      </>}>
      {busy(d) && <div className="card pad narrow"><h2>Reading this document</h2><p className="muted">You can leave this page. It carries on by itself.</p><Steps doc={d} /></div>}
      {d.status === "failed" && <div className="card pad narrow"><div className="notice bad">{d.error}</div><Steps doc={d} />{can("upload") && <button className="btn primary" disabled={retry.isPending} onClick={() => retry.mutate()}>Try again</button>}</div>}
      {full.error && <Problem error={full.error} retry={() => void full.refetch()} />}
      {!busy(d) && !loaded && !full.error && <Skeleton rows={6} />}
      {loaded && !busy(loaded) && loaded.status !== "failed" && <>
        {can("flags") && <FlagList docId={id} />}
        {loaded.invoice ? <InvoiceView key={loaded.status} d={loaded} onApproved={approved} />
          : loaded.clauses.length ? <ContractView clauses={loaded.clauses} />
          : <div className="card text-pages">{loaded.pages.map((p) => <section key={p.number}><p className="muted small">Page {p.number}</p><div className="doc-text">{p.text}</div></section>)}</div>}
      </>}
      {asking && <Confirm title="Delete this document?" text={`${d.name} and everything read from it will be removed for good.`} button="Delete" busy={remove.isPending} error={remove.error} onYes={() => remove.mutate()} onClose={stopAsking} />}
    </Page>
  );
}
