import { useQuery } from "@tanstack/react-query";
import { AnimatePresence } from "motion/react";
import { Fragment, useState } from "react";
import { Link } from "react-router";
import { q } from "../api";
import { useChat } from "../ask/state";
import { FlagList } from "../components/FlagList";
import { QuickCheck } from "../components/QuickCheck";
import { dateText, downloadCsv, rupees, statusOf } from "../format";
import type { Doc } from "../types";
import { Fold, Icon, Skeleton, StatusTag, Thumb } from "../ui";

export function Invoices({ ids }: { ids: number[] }) {
  const { data } = useQuery(q.docs);
  if (!data) return <Skeleton rows={2} />;
  const docs = ids.map((id) => data.find((d) => d.id === id)).filter((d): d is Doc => !!d);
  if (!docs.length) return <p className="muted">{ids.length === 1 ? "This invoice has" : "These invoices have"} been deleted since.</p>;
  return docs.length === 1 ? <section className="widget"><InvoiceCard doc={docs[0]} /></section> : <section className="widget"><InvoiceTable docs={docs} /></section>;
}

const FEW = 6;
type Column = "vendor" | "invoice_date" | "total";

/** Invoices in a table. A click on a row opens the invoice below it. */
export function InvoiceTable({ docs }: { docs: Doc[] }) {
  const [by, setBy] = useState<Column>("invoice_date");
  const [up, setUp] = useState(false);
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const sorted = [...docs].sort((a, b) => (up ? 1 : -1) * (by === "total" ? (a.total ?? 0) - (b.total ?? 0) : String(a[by] ?? "").localeCompare(String(b[by] ?? ""))));
  const sum = docs.reduce((n, d) => n + (d.total ?? 0), 0);
  const head = (column: Column, text: string, className = "") => (
    <th className={className} aria-sort={by === column ? (up ? "ascending" : "descending") : undefined}>
      <button className={by === column ? "sorted" : ""} onClick={() => { setBy(column); setUp(by === column ? !up : column === "vendor"); }}>{text}<Icon name="down" flip={by === column && up} /></button>
    </th>
  );
  const save = () => downloadCsv("invoices", [["Vendor", "Invoice no.", "Date", "Total", "Status"], ...sorted.map((d) => [d.vendor, d.invoice_no, d.invoice_date, d.total, statusOf(d)[0]])]);
  return (
    <>
      <div className="scroll"><table className="invoice-table">
        <thead><tr>{head("vendor", "Vendor")}<th className="wide">Invoice no.</th>{head("invoice_date", "Date")}{head("total", "Total", "num")}<th className="wide" /></tr></thead>
        <tbody>
          {(all ? sorted : sorted.slice(0, FEW)).map((d) => (
            <Fragment key={d.id}>
              <tr className={open === d.id ? "open" : ""} onClick={() => setOpen(open === d.id ? null : d.id)}>
                <td><button className="row-button" aria-expanded={open === d.id}>{d.vendor ?? d.name}</button></td>
                <td className="wide muted">{d.invoice_no}</td><td className="nowrap">{dateText(d.invoice_date)}</td><td className="num">{rupees(d.total)}</td>
                <td className="wide num">{statusOf(d)[0] !== "Ready" && <StatusTag doc={d} />}</td>
              </tr>
              <AnimatePresence initial={false}>{open === d.id && <tr className="detail"><td colSpan={5}><Fold><InvoiceCard doc={d} /></Fold></td></tr>}</AnimatePresence>
            </Fragment>
          ))}
        </tbody>
        <tfoot><tr><td>Total</td><td className="wide" /><td /><td className="num">{rupees(sum)}</td><td className="wide" /></tr></tfoot>
      </table></div>
      <div className="row between widget-foot">
        {docs.length > FEW ? <button className="link small" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${docs.length}`}</button> : <span />}
        <button className="link small" onClick={save}>Save as a spreadsheet</button>
      </div>
    </>
  );
}

/** One invoice with its picture, its lines, and the decisions it needs. */
export function InvoiceCard({ doc }: { doc: Doc }) {
  const chat = useChat();
  const inv = useQuery(q.doc(doc.id)).data?.invoice;
  const [all, setAll] = useState(false);
  const [checking, setChecking] = useState(false);
  const items = inv?.items ?? [];
  return (
    <div className="invoice-card">
      <Link to={`/documents/${doc.id}`} className="picture" aria-label={`Open ${doc.name}`}><Thumb doc={doc} /></Link>
      <div>
        <div className="row between top"><div><h3>{doc.vendor ?? doc.name}</h3><p className="muted small">{[doc.invoice_no, dateText(doc.invoice_date)].filter(Boolean).join(", ")}</p></div><StatusTag doc={doc} /></div>
        <p className="invoice-total">{rupees(doc.total) || "No total"}{inv?.tax != null && <span className="muted small"> with {rupees(inv.tax)} GST</span>}</p>
        {items.length > 0 && (
          <ul className="invoice-items">
            {(all ? items : items.slice(0, 3)).map((x, i) => <li key={i}><span>{x.description}{x.qty != null && <span className="muted"> × {x.qty}</span>}</span><span>{rupees(x.amount)}</span></li>)}
            {items.length > 3 && <li><button className="link small" onClick={() => setAll(!all)}>{all ? "Show fewer lines" : `Show all ${items.length} lines`}</button></li>}
          </ul>
        )}
        <FlagList docId={doc.id} />
        <AnimatePresence initial={false}>{checking && doc.status === "in_review" && <Fold><QuickCheck id={doc.id} onDone={() => setChecking(false)} /></Fold>}</AnimatePresence>
        <div className="row wrap">
          {doc.status === "in_review" && !checking && <button className="btn primary small-btn" onClick={() => setChecking(true)}>Check the fields</button>}
          <Link className="btn small-btn" to={`/documents/${doc.id}`}>Open</Link>
          {chat ? <button className="btn small-btn" onClick={() => chat.attach([doc.id])}>Ask about it</button> : <Link className="btn small-btn" to={`/ask?doc=${doc.id}`}>Ask about it</Link>}
        </div>
      </div>
    </div>
  );
}
