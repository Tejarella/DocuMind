import { motion } from "motion/react";
import { useState, type FormEvent } from "react";
import { api } from "../api";
import { dayFirst, doubtful, FIELDS, rupees } from "../format";
import type { FieldName, FullDoc } from "../types";
import { ErrorText, Icon, useAction, useMe } from "../ui";

/** The page on one side, what was read on the other. Pointing at a field shows where it came from. */
export function InvoiceView({ d, onApproved }: { d: FullDoc; onApproved: (fixed: number) => unknown }) {
  const { can } = useMe();
  const inv = d.invoice!;
  const low = doubtful(d, inv);
  const editable = d.status === "in_review" && can("review");
  const [hot, setHot] = useState<FieldName | null>(null);
  const [page, setPage] = useState(inv.boxes[low[0]]?.page ?? 1);
  const [noPicture, setNoPicture] = useState(!can("originals"));
  const [ready, setReady] = useState(false);
  const approve = useAction((body: Record<string, string>) => api<{ fixed: number }>(`/documents/${d.id}/approve`, "POST", body), (r) => onApproved(r.fixed), true);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    approve.mutate(Object.fromEntries([...new FormData(e.currentTarget)].map(([k, v]) => [k, String(v)])));
  };
  const point = (f: FieldName | null) => { setHot(f); const on = f && inv.boxes[f]?.page; if (on) turn(on); };
  const turn = (n: number) => { if (n !== page) { setReady(false); setPage(n); } };
  const why = (f: FieldName) => inv.checks.find((c) => !c.ok && c.fields.includes(f))?.detail
    ?? (inv[f] == null ? "not found on the page" : inv.boxes[f] ? "the text was hard to read" : "couldn't be matched to the page");
  return (
    <div className="invoice-view">
      <div>
        <div className="sheet">
          {noPicture ? <div className="doc-text pad">{d.pages.find((p) => p.number === page)?.text}</div> : (
            <div className="sheet-page">
              <img key={page} src={`/api/documents/${d.id}/pages/${page}`} alt={`Page ${page} of ${d.name}`} onLoad={() => setReady(true)} onError={() => setNoPicture(true)} />
              {ready && FIELDS.map(([f], i) => {
                const at = inv.boxes[f];
                if (at?.page !== page) return null;
                const [l, t, r, b] = at.box;
                return <motion.span key={f} className={`box${low.includes(f) ? " low" : ""}${hot === f ? " hot" : ""}`} style={{ left: `${l * 100}%`, top: `${t * 100}%`, width: `${(r - l) * 100}%`, height: `${(b - t) * 100}%`, transformOrigin: "left" }}
                  initial={{ scaleX: 0, opacity: 0 }} animate={{ scaleX: 1, opacity: 1 }} transition={{ delay: 0.15 + i * 0.12, duration: 0.3 }} />;
              })}
            </div>
          )}
        </div>
        {d.pages.length > 1 && <div className="row pager"><button className="btn" disabled={page === 1} onClick={() => turn(page - 1)}>Previous</button><span className="muted">Page {page} of {d.pages.length}</span><button className="btn" disabled={page === d.pages.length} onClick={() => turn(page + 1)}>Next</button></div>}
      </div>
      <form onSubmit={submit}>
        <div className="section-head"><h2>Read from the page</h2><span className="muted small">Confidence</span></div>
        {FIELDS.map(([f, label], i) => {
          const v = f === "invoice_date" ? dayFirst(inv[f]) : inv[f], doubt = low.includes(f);
          return (
            <motion.div key={f} className={`field${doubt ? " low" : ""}`} initial={{ opacity: 0, x: 10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.1 + i * 0.07 }}
              onMouseEnter={() => point(f)} onMouseLeave={() => setHot(null)} onFocus={() => point(f)} onBlur={() => setHot(null)}>
              <label htmlFor={`f-${f}`}>{label}</label>
              {editable ? <input id={`f-${f}`} name={f} className="input" defaultValue={v ?? ""} required={f !== "gstin"} aria-describedby={doubt ? `w-${f}` : undefined} />
                : <output id={`f-${f}`} className={v == null ? "muted" : ""}>{f === "total" && v != null ? rupees(inv.total) : v ?? "Missing"}</output>}
              <span className="muted small">{inv.confidence[f].toFixed(2)}</span>
              {doubt && <p id={`w-${f}`}>Please check: {why(f)}.</p>}
            </motion.div>
          );
        })}
        {editable && <ErrorText error={approve.error} />}
        {editable && <button className="btn primary wide" disabled={approve.isPending}>{approve.isPending ? "Saving…" : "Approve"}</button>}
        <h2>Checks</h2>
        <ul className="checks">
          {inv.checks.map((c) => <li key={c.name} className={c.ok ? "good-text" : "bad-text"}><Icon name={c.ok ? "ok" : "warn"} /><span>{c.name}{!c.ok && <>: no, {c.detail}</>}</span></li>)}
        </ul>
        {inv.account_last4 && <p className="muted">Pay to the account ending <b>{inv.account_last4}</b></p>}
        {inv.items.length > 0 && <div className="scroll"><table className="compact">
          <thead><tr><th>Item</th><th className="num">Qty</th><th className="num">Amount</th></tr></thead>
          <tbody>{inv.items.map((x, i) => <tr key={i}><td>{x.description}</td><td className="num">{x.qty}</td><td className="num">{rupees(x.amount)}</td></tr>)}</tbody>
          <tfoot>{inv.subtotal != null && <tr><td colSpan={2}>Subtotal</td><td className="num">{rupees(inv.subtotal)}</td></tr>}{inv.tax != null && <tr><td colSpan={2}>Tax</td><td className="num">{rupees(inv.tax)}</td></tr>}</tfoot>
        </table></div>}
      </form>
    </div>
  );
}
