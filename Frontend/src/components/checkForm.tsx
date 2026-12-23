import { useMemo, useRef, useState, type FormEvent } from "react";
import { api } from "../api";
import { dayFirst, doubt, doubtful, FIELDS, rupees } from "../format";
import { useAction } from "../overlays";
import type { FieldName, FullDoc, Invoice } from "../types";
import { ErrorText, Icon } from "../ui";

/** A field the way it is written in a form. */
export const fieldValue = (inv: Invoice, f: FieldName) => String((f === "invoice_date" ? dayFirst(inv[f]) : inv[f]) ?? "");

const number = (text: string) => { const t = text.replace(/[₹,\s]/g, ""), n = Number(t); return t && Number.isFinite(n) ? n : null; };
const cents = (n: number) => Math.round(n * 100) / 100;

/** What the form holds now, as the server wants it. The rows are in it only if they are on the screen. */
function read(form: HTMLFormElement, inv: Invoice) {
  const f = new FormData(form), text = (k: string) => String(f.get(k) ?? "").trim();
  const main = Object.fromEntries(FIELDS.map(([k]) => [k, text(k)])) as Record<FieldName, string>;
  if (!f.has("subtotal")) return main;
  const items = f.getAll("row").map((id) => {
    const old = inv.items[Number(id)], qty = number(text(`qty-${id}`)), amount = number(text(`amount-${id}`));
    return { description: text(`item-${id}`), qty, amount, rate: old?.qty === qty && old.amount === amount ? old.rate : null };
  });
  return { ...main, subtotal: number(text("subtotal")), tax: number(text("tax")), items };
}

/** What doesn't add up, in words, or nothing. */
function mismatch({ items, subtotal, tax, total }: Pick<Invoice, "subtotal" | "tax" | "total"> & { items: { amount: number | null }[] }): string {
  const rows = cents(items.reduce((n, x) => n + (x.amount ?? 0), 0));
  if (items.length && subtotal != null && Math.abs(rows - subtotal) > 1) return `The rows add up to ${rupees(rows)}, but the subtotal is ${rupees(subtotal)}.`;
  if (subtotal != null && tax != null && total != null && Math.abs(subtotal + tax - total) > 1) return `Subtotal and tax come to ${rupees(cents(subtotal + tax))}, but the total is ${rupees(total)}.`;
  return "";
}

/** A form in which a person checks an invoice: it says at once whether the numbers add up, and sends what was corrected. */
export function useCheckForm(d: FullDoc, inv: Invoice, done: (fixed: number) => unknown) {
  const low = doubtful(d, inv);
  const start = useMemo(() => mismatch(inv), [inv]);
  const [problem, setProblem] = useState(start);
  const approve = useAction((body: object) => api<{ fixed: number }>(`/documents/${d.id}/approve`, "POST", body), (r) => done(r.fixed), true);
  return {
    form: {
      onSubmit: (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); approve.mutate(read(e.currentTarget, inv)); },
      onInput: (e: FormEvent<HTMLFormElement>) => { const now = read(e.currentTarget, inv); setProblem(mismatch({ ...inv, ...now, total: number(now.total) })); },
    },
    /** The numbers didn't add up when the invoice was read, so its rows have to be looked at. */
    checkRows: start !== "",
    /** Why a field has to be looked at. Empty if it doesn't, or once the numbers add up. */
    why: (f: FieldName) => (!low.includes(f) ? "" : f !== "total" || !start ? doubt(inv, f) : problem ? "the amounts below don't add up" : ""),
    sums: <p className={`sums small ${problem ? "warn-text" : "good-text"}`} role="status"><Icon name={problem ? "warn" : "ok"} />{problem || "The numbers add up."}</p>,
    error: <ErrorText error={approve.error} />,
    button: (className: string) => <button className={`btn primary ${className}`} disabled={approve.isPending}>{approve.isPending ? "Saving…" : problem ? "Approve anyway" : "Approve"}</button>,
  };
}

const asText = (n: number | null | undefined) => (n == null ? "" : String(n));
const NUMBER = { className: "input", inputMode: "decimal", pattern: "[₹\\d,.\\s\\-]+", title: "A number, such as 1,250.50", autoComplete: "off" } as const;

/** The rows of an invoice and their sums. While it waits for a check, they can be corrected. */
export function LineItems({ inv, edit }: { inv: Invoice; edit: boolean }) {
  const [rows, setRows] = useState(() => inv.items.map((_, i) => i));
  const table = useRef<HTMLTableElement>(null);
  // The form hears about typing by itself, but not about a row that came or went.
  const change = (next: number[]) => { setRows(next); setTimeout(() => table.current?.dispatchEvent(new Event("input", { bubbles: true }))); };
  if (!edit) {
    return inv.items.length > 0 && (
      <div className="scroll"><table className="compact lines">
        <thead><tr><th>Item</th><th className="num">Qty</th><th className="num">Amount</th></tr></thead>
        <tbody>{inv.items.map((x, i) => <tr key={i}><td>{x.description}</td><td className="num">{x.qty}</td><td className="num">{rupees(x.amount)}</td></tr>)}</tbody>
        <tfoot>{inv.subtotal != null && <tr><td colSpan={2}>Subtotal</td><td className="num">{rupees(inv.subtotal)}</td></tr>}{inv.tax != null && <tr><td colSpan={2}>Tax</td><td className="num">{rupees(inv.tax)}</td></tr>}</tfoot>
      </table></div>
    );
  }
  return (
    <div className="scroll"><table className="compact lines editing" ref={table}>
      <thead><tr><th>Item</th><th className="qty">Qty</th><th className="sum">Amount</th><th className="remove" /></tr></thead>
      <tbody>
        {rows.map((id) => {
          const x = inv.items[id];
          return (
            <tr key={id}>
              <td><input type="hidden" name="row" value={id} /><input className="input" name={`item-${id}`} aria-label="Item" defaultValue={x?.description} required maxLength={300} autoFocus={!x} autoComplete="off" /></td>
              <td><input {...NUMBER} name={`qty-${id}`} aria-label={`Quantity of ${x?.description ?? "the new row"}`} defaultValue={asText(x?.qty)} /></td>
              <td><input {...NUMBER} name={`amount-${id}`} aria-label={`Amount of ${x?.description ?? "the new row"}`} defaultValue={asText(x?.amount)} required /></td>
              <td><button type="button" className="icon-btn" aria-label={`Remove ${x?.description ?? "the new row"}`} title="Remove this row" onClick={() => change(rows.filter((r) => r !== id))}><Icon name="close" /></button></td>
            </tr>
          );
        })}
        <tr><td colSpan={4}><button type="button" className="link small" onClick={() => change([...rows, Math.max(inv.items.length - 1, ...rows) + 1])}>Add a row</button></td></tr>
      </tbody>
      <tfoot>
        <tr><td colSpan={2}>Subtotal</td><td><input {...NUMBER} name="subtotal" aria-label="Subtotal" defaultValue={asText(inv.subtotal)} /></td><td /></tr>
        <tr><td colSpan={2}>Tax</td><td><input {...NUMBER} name="tax" aria-label="Tax" defaultValue={asText(inv.tax)} /></td><td /></tr>
      </tfoot>
    </table></div>
  );
}
