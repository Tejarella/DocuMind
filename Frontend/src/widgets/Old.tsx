import { capital, rupees } from "../format";
import type { Result, Widget } from "../types";

/** Answers saved by older versions of DocuMind have no widgets. These two show what they hold instead. */
export function OldTable({ table }: { table: NonNullable<Result["table"]> }) {
  const isNumber = (column: number) => typeof table.rows[0]?.[column] === "number";
  const show = (v: string | number | null, column: string) => (typeof v === "number" ? (/amount|tax|average/i.test(column) ? rupees(v) : v.toLocaleString("en-IN")) : v);
  return (
    <div className="widget scroll"><table>
      <thead><tr>{table.columns.map((c, i) => <th key={c} className={isNumber(i) ? "num" : ""}>{capital(c).replaceAll("_", " ")}</th>)}</tr></thead>
      <tbody>{table.rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j} className={isNumber(j) ? "num" : ""}>{show(v, table.columns[j])}</td>)}</tr>)}</tbody>
    </table></div>
  );
}

export function oldChanges(r: Result): Widget | null {
  if (!r.changes?.length || !r.sources) return null;
  const source = (side?: { cite: number }) => side && r.sources![side.cite - 1];
  const named = (which: "old" | "new") => { const s = source(r.changes!.find((c) => c[which])?.[which]); return { id: s?.doc_id ?? 0, name: s?.doc ?? "The other version" }; };
  return {
    type: "changes", old: named("old"), new: named("new"),
    changes: r.changes.map((c) => ({
      change: c.change,
      old: c.old ? { number: "", page: source(c.old)?.page ?? 1, text: c.old.text, risk: c.old.risk } : null,
      new: c.new ? { number: "", page: source(c.new)?.page ?? 1, text: c.new.text, risk: c.new.risk } : null,
    })),
  };
}
