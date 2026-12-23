import { motion } from "motion/react";
import { useRef, useState } from "react";
import { doubtful, FIELDS, rupees } from "../format";
import { isStill } from "../prefs";
import type { FieldName, FullDoc } from "../types";
import { Icon } from "../ui";
import { fieldValue, LineItems, useCheckForm } from "./checkForm";

const ZOOM = [1, 1.5, 2, 3];

/** The page on one side, what was read on the other. Pointing at a field shows where it came from. */
export function InvoiceView({ d, onApproved }: { d: FullDoc; onApproved: (fixed: number) => unknown }) {
  const inv = d.invoice!, low = doubtful(d, inv), editable = d.status === "in_review";
  const [hot, setHot] = useState<FieldName | null>(null);
  const [page, setPage] = useState(inv.boxes[low[0]]?.page ?? 1);
  const [noPicture, setNoPicture] = useState(false);
  const [ready, setReady] = useState(false);
  const [zoom, setZoom] = useState(0);
  const sheet = useRef<HTMLDivElement>(null);
  const check = useCheckForm(d, inv, onApproved);
  const turn = (n: number) => { if (n !== page) { setReady(false); setPage(n); } };
  const point = (f: FieldName) => {
    setHot(f);
    const at = inv.boxes[f], el = sheet.current;
    if (!at || !el) return;
    turn(at.page);
    // Brings the field into view inside the sheet, without moving the page itself.
    const [l, t] = at.box;
    el.scrollTo({ top: t * el.scrollHeight - el.clientHeight / 3, left: l * el.scrollWidth - el.clientWidth / 4, behavior: isStill() ? "auto" : "smooth" });
  };
  return (
    <div className="invoice-view">
      <div>
        <div className="sheet" ref={sheet}>
          {noPicture ? <div className="doc-text pad">{d.text.find((p) => p.number === page)?.text}</div> : (
            <div className="sheet-page" style={{ width: `${ZOOM[zoom] * 100}%` }}>
              <img key={page} src={`/api/documents/${d.id}/pages/${page}`} alt={`Page ${page} of ${d.name}`} onLoad={() => setReady(true)} onError={() => setNoPicture(true)} />
              {ready && FIELDS.map(([f], i) => {
                const at = inv.boxes[f];
                if (at?.page !== page) return null;
                const [l, t, r, b] = at.box;
                return (
                  <motion.span key={f} className={`box${low.includes(f) ? " low" : ""}${hot === f ? " hot" : ""}`} style={{ left: `${l * 100}%`, top: `${t * 100}%`, width: `${(r - l) * 100}%`, height: `${(b - t) * 100}%`, transformOrigin: "left" }}
                    initial={{ scaleX: 0, opacity: 0 }} animate={{ scaleX: 1, opacity: 1 }} transition={{ delay: 0.15 + i * 0.12, duration: 0.3 }} />
                );
              })}
            </div>
          )}
        </div>
        <div className="row pager">
          {!noPicture && <span className="row"><button className="icon-btn" aria-label="Smaller" title="Smaller" disabled={!zoom} onClick={() => setZoom(zoom - 1)}><Icon name="minus" /></button><span className="muted small">{ZOOM[zoom] * 100}%</span><button className="icon-btn" aria-label="Larger" title="Larger" disabled={zoom === ZOOM.length - 1} onClick={() => setZoom(zoom + 1)}><Icon name="plus" /></button></span>}
          {d.text.length > 1 && <span className="row"><button className="btn small-btn" disabled={page === 1} onClick={() => turn(page - 1)}>Previous</button><span className="muted small">Page {page} of {d.text.length}</span><button className="btn small-btn" disabled={page === d.text.length} onClick={() => turn(page + 1)}>Next</button></span>}
        </div>
      </div>
      <form {...check.form}>
        <div className="section-head"><h2>Read from the page</h2><span className="muted small">Confidence</span></div>
        {FIELDS.map(([f, label], i) => {
          const v = fieldValue(inv, f), why = check.why(f), sure = Math.round(inv.confidence[f] * 100);
          return (
            <motion.div key={f} className={`field${why ? " low" : ""}`} initial={{ opacity: 0, x: 10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.1 + i * 0.07 }}
              onMouseEnter={() => point(f)} onMouseLeave={() => setHot(null)} onFocus={() => point(f)} onBlur={() => setHot(null)}>
              <label htmlFor={`f-${f}`}>{label}</label>
              {editable ? <input id={`f-${f}`} name={f} className="input" defaultValue={v} required={f !== "gstin"} aria-describedby={why ? `w-${f}` : undefined} />
                : <output id={`f-${f}`} className={v ? "" : "muted"}>{f === "total" && v ? rupees(inv.total) : v || "Missing"}</output>}
              <span className="muted small">{sure}%</span>
              {why && <p id={`w-${f}`}>Please check: {why}.</p>}
            </motion.div>
          );
        })}
        <LineItems inv={inv} edit={editable} />
        {inv.account_last4 && <p className="muted small pay-to">Pay to the account ending <b>{inv.account_last4}</b></p>}
        {editable ? <>{check.sums}{check.error}{check.button("wide-btn")}</> : <>
          <h2>Checks</h2>
          <ul className="checks">
            {inv.checks.map((c) => <li key={c.name} className={c.ok ? "good-text" : "bad-text"}><Icon name={c.ok ? "ok" : "warn"} /><span>{c.name}{!c.ok && <>: no, {c.detail}</>}</span></li>)}
          </ul>
        </>}
      </form>
    </div>
  );
}
