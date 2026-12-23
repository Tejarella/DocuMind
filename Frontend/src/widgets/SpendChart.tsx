import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { q } from "../api";
import { amount, capital, dateText, downloadCsv, monthText, plural } from "../format";
import type { ChartBy, ChartData, ChartSettings, Measure, Point, Unit } from "../types";
import { Choices, Empty, Icon, Problem } from "../ui";
import { MonthBars, NameBars } from "./Bars";
import { CountUp } from "./Figure";

const MEASURES: Record<Measure, string> = { amount: "Spend", tax: "GST", invoices: "Number of invoices", average: "Average invoice", quantity: "Units bought" };
const MOST = 9;                                    // more bars than this are hard to compare

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** Periods people ask for. A financial year in India runs from April to March. */
export function periods(now = new Date()): { id: string; text: string; start: string; end: string }[] {
  const y = now.getFullYear(), m = now.getMonth(), quarter = m - (m % 3), fy = m >= 3 ? y : y - 1;
  const months = (id: string, text: string, first: number, n: number, year = y) => ({ id, text, start: iso(new Date(year, first, 1)), end: iso(new Date(year, first + n, 0)) });
  return [
    { id: "all", text: "All time", start: "", end: "" }, months("month", "This month", m, 1), months("last", "Last month", m - 1, 1), months("quarter", "This quarter", quarter, 3),
    months("12", "Last 12 months", m - 11, 12), months("fy", `FY ${fy}-${(fy + 1) % 100}`, 3, 12, fy), months("fy1", `FY ${fy - 1}-${fy % 100}`, 3, 12, fy - 1),
  ];
}

const settingsOf = (c: ChartData): ChartSettings => ({
  by: c.by, vendor: c.vendor ?? "", product: c.product, start: c.start ?? "", end: c.end ?? "",
  measure: c.about === "product quantity" ? "quantity" : c.about === "tax" ? "tax" : c.action === "average" ? "average" : c.action === "count" ? "invoices" : "amount",
});

/**
 * A chart of what was spent, with its own controls. `first` is what the assistant worked out: it stays as it was
 * until someone changes a setting, and from then on the numbers come straight from the server.
 */
export function SpendChart({ first, by = "vendor", start = "", end = "", fixed, onPick }: { first?: ChartData; by?: ChartBy; start?: string; end?: string; fixed?: boolean; onPick?: (label: string, by: ChartBy) => void }) {
  const begin = useMemo<ChartSettings>(() => (first ? settingsOf(first) : { by, measure: "amount", vendor: "", product: "", start, end }), [first, by, start, end]);
  const [set, setSet] = useState(begin);
  const [view, setView] = useState<"chart" | "table">("chart");
  const [custom, setCustom] = useState(false);
  const asked = !first || set !== begin;
  const { data, error, refetch, isPlaceholderData } = useQuery({ ...q.spend(set), enabled: asked, placeholderData: keepPreviousData });
  const docs = useQuery(q.docs).data ?? [];
  const chart = asked ? data : first;
  const change = (c: Partial<ChartSettings>) => setSet((old) => ({ ...old, ...c }));

  const vendors = [...new Set(docs.filter((d) => d.status === "ready" && d.vendor).map((d) => d.vendor!))].sort();
  const known = periods(), period = custom ? undefined : known.find((p) => p.start === set.start && p.end === set.end);
  const product = set.by === "product" || !!set.product;
  const title = `${set.measure === "amount" && product ? "Spend before tax" : MEASURES[set.measure]} by ${set.by}`;
  const limits = [set.product && `“${set.product}”`, set.vendor, !period || period.id !== "all" ? period?.text ?? (set.start && set.end ? `${dateText(set.start)} to ${dateText(set.end)}` : "") : ""].filter(Boolean).join(", ");
  const name = (p: Point) => (set.by === "month" ? monthText(p.label) : p.label);
  const save = () => chart && downloadCsv(title.toLowerCase().replaceAll(" ", "-"), [[capital(set.by), MEASURES[set.measure], "Invoices"], ...chart.points.map((p) => [name(p), p.value, p.invoices])]);
  const Bars = set.by === "month" ? MonthBars : NameBars;
  const pick = onPick && ((label: string) => { if (label !== OTHERS) onPick(label, set.by); });
  const only = chart?.points.length === 1 ? chart.points[0] : undefined;
  return (
    <section className="widget chart" aria-label={title}>
      <header className="widget-head">
        <div><h3>{title}</h3>{limits && <p className="muted small">{limits}</p>}</div>
        <div className="row">
          <button className="icon-btn" aria-label={view === "chart" ? "Show as a table" : "Show as a chart"} title={view === "chart" ? "Show as a table" : "Show as a chart"} onClick={() => setView(view === "chart" ? "table" : "chart")}><Icon name={view === "chart" ? "table" : "chart"} /></button>
          <button className="icon-btn" aria-label="Save as a spreadsheet" title="Save as a spreadsheet" disabled={!chart?.points.length} onClick={save}><Icon name="download" /></button>
        </div>
      </header>
      {!fixed && (
        <div className="controls">
          <Choices label="Group by" value={set.by} onChange={(v) => change({ by: v })} options={[["vendor", "Vendor"], ["month", "Month"], ["product", "Product"]]} />
          <select className="input" aria-label="What to add up" value={set.measure} onChange={(e) => change({ measure: e.target.value as Measure })}>{Object.entries(MEASURES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <select className="input" aria-label="Period" value={period?.id ?? "custom"} onChange={(e) => { const p = known.find((x) => x.id === e.target.value); setCustom(!p); if (p) change({ start: p.start, end: p.end }); }}>
            {known.map((p) => <option key={p.id} value={p.id}>{p.text}</option>)}<option value="custom">Other dates</option>
          </select>
          {vendors.length > 1 && <select className="input" aria-label="Vendor" value={set.vendor} onChange={(e) => change({ vendor: e.target.value })}><option value="">All vendors</option>{vendors.map((v) => <option key={v}>{v}</option>)}</select>}
          {!period && <span className="row dates"><input type="date" className="input" aria-label="From" value={set.start} max={set.end || undefined} onChange={(e) => change({ start: e.target.value })} />to<input type="date" className="input" aria-label="Until" value={set.end} min={set.start || undefined} onChange={(e) => change({ end: e.target.value })} /></span>}
        </div>
      )}
      {error ? <Problem error={error} retry={() => void refetch()} /> : !chart ? <div className="chart-wait" role="status" aria-label="Loading" />
        : !chart.points.length ? <Empty title="No saved invoices here">Try another period or vendor.</Empty>
        : <div className={asked && isPlaceholderData ? "chart-body old" : "chart-body"}>
            {view === "table" ? <PointTable chart={chart} name={name} measure={set.measure} />
              : only ? <OnePoint p={only} name={name(only)} chart={chart} onPick={pick} />
              : <Bars key={JSON.stringify(set)} points={shown(chart)} unit={chart.unit} onPick={pick} hint="Click to see them" />}
          </div>}
      {set.product && !fixed && <button className="link small" onClick={() => change({ product: "" })}>Show all products</button>}
    </section>
  );
}

const OTHERS = "All others";
/** The largest ones, and the rest together. The table still has every one of them. */
function shown(c: ChartData): Point[] {
  if (c.by === "month" || c.points.length <= MOST + 1) return c.points;
  const rest = c.points.slice(MOST);
  if (c.action === "average") return c.points.slice(0, MOST);                 // averages can't be added up
  return [...c.points.slice(0, MOST), { label: OTHERS, value: rest.reduce((n, p) => n + p.value, 0), invoices: rest.reduce((n, p) => n + p.invoices, 0) }];
}

/** One bar has nothing to be compared with, so the number stands on its own. */
function OnePoint({ p, name, chart, onPick }: { p: Point; name: string; chart: ChartData; onPick?: (label: string) => void }) {
  return (
    <div className="one-point">
      <p className="figure-value"><CountUp value={p.value} write={WRITE[chart.unit]} /></p>
      <p>{name}{chart.unit !== "invoices" && <span className="muted">, {plural(p.invoices, "invoice")}</span>}</p>
      {onPick && p.invoices > 0 && <button className="link small" onClick={() => onPick(p.label)}>{p.invoices === 1 ? "See the invoice" : "See the invoices"}</button>}
    </div>
  );
}
const WRITE: Record<Unit, (n: number) => string> = { money: (n) => amount(n, "money"), units: (n) => amount(n, "units"), invoices: (n) => amount(n, "invoices") };

function PointTable({ chart, name, measure }: { chart: ChartData; name: (p: Point) => string; measure: Measure }) {
  const total = chart.points.reduce((n, p) => n + p.value, 0), invoices = chart.points.reduce((n, p) => n + p.invoices, 0);
  return (
    <div className="scroll"><table className="compact">
      <thead><tr><th>{capital(chart.by)}</th><th className="num">{MEASURES[measure]}</th>{chart.unit !== "invoices" && <th className="num">Invoices</th>}</tr></thead>
      <tbody>{chart.points.map((p) => <tr key={p.label}><td>{name(p)}</td><td className="num">{amount(p.value, chart.unit)}</td>{chart.unit !== "invoices" && <td className="num">{p.invoices}</td>}</tr>)}</tbody>
      {measure !== "average" && chart.points.length > 1 && <tfoot><tr><td>Total</td><td className="num">{amount(total, chart.unit)}</td>{chart.unit !== "invoices" && <td className="num">{chart.by === "product" ? "" : invoices}</td>}</tr></tfoot>}
    </table>{chart.points.length > MOST && <p className="muted small">{plural(chart.points.length, chart.by)}</p>}</div>
  );
}
