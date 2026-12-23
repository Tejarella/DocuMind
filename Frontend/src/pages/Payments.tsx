import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useCallback, useDeferredValue, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { api, useRefresh } from "../api";
import { dateText, plural, rupees } from "../format";
import { DUE_FROM, m, payState, today, type Payment, type PayState } from "../more";
import { Menu, Modal, useAction, useToast } from "../overlays";
import { Choices, Empty, ErrorText, Icon, Page, Problem, Skeleton, Tag } from "../ui";

const FIGURES: [PayState, string][] = [["overdue", "Overdue"], ["due_soon", "Due soon"], ["later", "Not due yet"], ["on_hold", "On hold"]];

export function Payments() {
  const [params, setParams] = useSearchParams();
  const show = params.get("show") === "paid" ? "paid" : "open";
  const [text, setText] = useState("");
  const vendor = useDeferredValue(text.trim());
  const list = useInfiniteQuery(m.payments(show, vendor));
  const rows = list.data?.pages.flatMap((p) => p.payments) ?? [], first = list.data?.pages[0];
  return (
    <Page title="Payments" note="When each invoice has to be paid, worked out from the invoice or its contract."
      actions={<a className="btn" href="/api/reports/invoices.xlsx" download><Icon name="download" />Excel</a>}>
      {first && (
        <div className="figures">
          {FIGURES.map(([k, name]) => <div className="stat" key={k}><span className="muted small">{name}</span><b className={k === "overdue" && first.totals[k].count ? "bad-text" : ""}>{rupees(first.totals[k].total)}</b><span className="muted small">{first.totals[k].count ? plural(first.totals[k].count, "invoice") : "None"}</span></div>)}
        </div>
      )}
      {first && first.old.count > 1 && show === "open" && <OldOnes count={first.old.count} total={first.old.total} />}
      <div className="toolbar">
        <Choices label="Show" value={show} onChange={(v) => setParams(v === "paid" ? { show: v } : {}, { replace: true })} options={[["open", "To pay"], ["paid", "Paid"]]} />
        <input className="input" type="search" placeholder="Find a vendor" aria-label="Find a vendor" value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {list.error ? <Problem error={list.error} retry={() => void list.refetch()} /> : !first ? <Skeleton rows={6} /> : !rows.length ? (
        <Empty icon="ok" title={vendor ? "No invoices from this vendor here" : show === "paid" ? "Nothing has been marked as paid yet" : "Nothing to pay"}>{!vendor && show === "open" && "Checked invoices appear here with their due date."}</Empty>
      ) : <>
        <div className="card scroll"><table>
          <thead><tr><th>Vendor</th><th className="wide">Invoice</th><th className="wide">Due</th><th className="num">Total</th><th className="wide">Status</th><th><span className="unseen">Actions</span></th></tr></thead>
          <tbody>{rows.map((p) => {
            const [words, tone] = payState(p);
            return (
              <tr key={p.doc_id}>
                <td><Link to={`/documents/${p.doc_id}`}>{p.vendor ?? "Unknown vendor"}</Link>{p.alerts.length > 0 && <div className="small bad-text">{p.alerts.join(", ")}</div>}<div className="phone small"><span className="muted">{p.invoice_no}</span><br /><Tag tone={tone}>{words}</Tag></div></td>
                <td className="wide">{p.invoice_no}<div className="muted small">{dateText(p.invoice_date)}</div></td>
                <td className="nowrap wide">{dateText(p.due_on)}{p.due_from && p.due_from !== "invoice" && <div className="muted small">{p.due_from === "guess" ? "Estimated" : DUE_FROM[p.due_from]}</div>}</td>
                <td className="num">{rupees(p.total)}</td><td className="wide"><Tag tone={tone}>{words}</Tag></td>
                <td><PaymentButtons p={p} /></td>
              </tr>
            );
          })}</tbody>
        </table></div>
        {list.hasNextPage && <div className="show-more"><button className="btn" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{list.isFetchingNextPage ? "Loading…" : `Show more of ${first.total}`}</button></div>}
      </>}
    </Page>
  );
}

/** Someone who adds last year's invoices shouldn't have to tick each of them off. */
function OldOnes({ count, total }: { count: number; total: number }) {
  const refresh = useRefresh(), toast = useToast();
  const undo = useAction((doc_ids: number[]) => api("/payments/not-paid", "POST", { doc_ids }), refresh);
  const settle = useAction(() => api<{ doc_ids: number[] }>("/payments/old-ones-paid", "POST"), async ({ doc_ids }) => {
    toast(`${plural(doc_ids.length, "invoice")} marked as paid`, { text: "Undo", run: () => undo.mutate(doc_ids) });
    await refresh();
  });
  return (
    <div className="notice warn">
      <span>{plural(count, "invoice")}, {rupees(total)} together, {count === 1 ? "was" : "were"} already more than a month late when you added {count === 1 ? "it" : "them"}, so you get no reminders about {count === 1 ? "it" : "them"}. If {count === 1 ? "it has" : "they have"} been paid, mark {count === 1 ? "it" : "them all"} here. The due date is saved as the payment date.</span>
      <button className="btn" disabled={settle.isPending} onClick={() => settle.mutate()}>Mark as paid</button>
    </div>
  );
}

/** Marks an invoice as paid, or changes one of its dates. Used in the list and on the invoice itself. */
export function PaymentButtons({ p }: { p: Payment }) {
  const refresh = useRefresh(), toast = useToast();
  const [asking, setAsking] = useState<"paid" | "due" | null>(null);
  const close = useCallback(() => setAsking(null), []);
  const now = { paid_on: p.paid_on, due_on: p.due_from === "you" ? p.due_on : null };
  const save = useAction((change: Partial<typeof now>) => api(`/payments/${p.doc_id}`, "PUT", { ...now, ...change }), async (_, change) => {
    close();
    toast(change.paid_on ? "Marked as paid" : "paid_on" in change ? "Marked as not paid" : "Due date saved", change.paid_on ? { text: "Undo", run: () => save.mutate({ paid_on: null }) } : undefined);
    await refresh();
  }, !!asking);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const date = String(new FormData(e.currentTarget).get("date"));
    save.mutate(asking === "paid" ? { paid_on: date } : { due_on: date });
  };
  const open = (what: "paid" | "due") => { save.reset(); setAsking(what); };
  return (
    <div className="row end-row">
      {p.state !== "paid" && p.state !== "on_hold" && <button className="btn small-btn" disabled={save.isPending} onClick={() => save.mutate({ paid_on: today() })}><Icon name="ok" />Paid</button>}
      <Menu label={`More for ${p.vendor ?? "this invoice"}`} side="right" groups={[[
        ...(p.state === "paid" ? [{ text: "Not paid after all", icon: "refresh" as const, onClick: () => save.mutate({ paid_on: null }) }] : []),
        ...(p.state !== "on_hold" ? [{ text: p.state === "paid" ? "Change the payment date" : "Paid on another day", icon: "ok" as const, onClick: () => open("paid") }] : []),
        { text: "Change the due date", icon: "edit" as const, onClick: () => open("due") },
        ...(p.due_from === "you" ? [{ text: "Use the date from the documents", icon: "docs" as const, onClick: () => save.mutate({ due_on: null }) }] : []),
      ]]} />
      {asking && (
        <Modal title={asking === "paid" ? "When was it paid?" : "When is it due?"} onClose={close}>
          <form className="stack" onSubmit={submit}>
            <p className="muted">{[p.vendor, p.invoice_no, rupees(p.total)].filter(Boolean).join(", ")}</p>
            <input className="input" type="date" name="date" aria-label="Date" data-first required max={asking === "paid" ? today() : undefined} defaultValue={(asking === "paid" ? p.paid_on ?? today() : p.due_on) ?? ""} />
            <ErrorText error={save.error} />
            <div className="row end"><button type="button" className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={save.isPending}>Save</button></div>
          </form>
        </Modal>
      )}
    </div>
  );
}

/** One line above an invoice: when it is due, and whether it is paid. */
export function PaymentLine({ docId }: { docId: number }) {
  const { data: p } = useQuery(m.payment(docId));
  if (!p) return null;
  const [words, tone] = payState(p);
  return (
    <div className="card pay-line">
      <Tag tone={tone}>{words}</Tag>
      <span>{p.due_on ? <>Due on <b>{dateText(p.due_on)}</b></> : "No due date was found"}{p.due_from && <span className="muted small"> {DUE_FROM[p.due_from]}</span>}</span>
      <PaymentButtons p={p} />
    </div>
  );
}
