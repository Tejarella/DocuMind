import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { monthText, plural, rupees } from "../format";
import { m, query, type Report } from "../more";
import { Choices, Empty, Icon, Page, Problem, Skeleton } from "../ui";
import { periods, SpendChart } from "../widgets/SpendChart";

export function Reports() {
  const known = periods();
  const [id, setId] = useState("fy");
  const { start, end, text } = known.find((p) => p.id === id)!;
  const { data: r, error, refetch } = useQuery(m.report(start, end));
  const twice = r?.possible_duplicates;
  return (
    <Page title="Reports" note="Checked invoices, by the date on them."
      actions={<>
        <select className="input" aria-label="Period" value={id} onChange={(e) => setId(e.target.value)}>{known.map((p) => <option key={p.id} value={p.id}>{p.text}</option>)}</select>
        <a className="btn" href={`/api/reports/invoices.xlsx?${query({ start, end })}`} download><Icon name="download" />Excel</a>
      </>}>
      {error ? <Problem error={error} retry={() => void refetch()} /> : !r ? <Skeleton rows={5} /> : !r.invoices ? <Empty icon="chart" title={`No checked invoices: ${text.toLowerCase()}`}>Choose another period, or upload invoices.</Empty> : <>
        <div className="figures three">
          <Figure name="Spend, with GST" value={rupees(r.total)} note={plural(r.invoices, "invoice")} />
          <Figure name="GST" value={rupees(r.tax)} note={`${rupees(Math.round((r.total - r.tax) * 100) / 100)} before tax`} />
          <Figure name="May be counted twice" value={twice!.invoices ? rupees(twice!.total) : "None"} note={twice!.invoices ? `${plural(twice!.invoices, "possible duplicate")}, included above` : "No possible duplicates"} />
        </div>
        <div className="home-charts" key={id}><SpendChart by="month" start={start} end={end} fixed /><SpendChart by="vendor" start={start} end={end} fixed /></div>
        <section className="part">
          <div className="section-head"><h2>Unusual increases</h2></div>
          <div className="card">
            {r.rises.map((x) => (
              <Link key={x.vendor + x.month} className="item" to={`/documents?type=invoice&vendor=${encodeURIComponent(x.vendor)}&start=${x.month}-01&end=${x.month}-31`}>
                <span className="rise">{x.times}×</span><div><b>{x.vendor}, {monthText(x.month)}</b><p className="muted small">{rupees(x.total)}, where {rupees(x.usual)} a month is usual</p></div><Icon name="right" />
              </Link>
            ))}
            {!r.rises.length && <Empty icon="ok" title="Nothing unusual">A vendor shows up here when a month costs over one and a half times the usual. That needs three earlier months.</Empty>}
          </div>
        </section>
        <Gst rows={r.gst} />
      </>}
    </Page>
  );
}

const Figure = ({ name, value, note }: { name: string; value: string; note: string }) => <div className="stat"><span className="muted small">{name}</span><b>{value}</b><span className="muted small">{note}</span></div>;

function Gst({ rows }: { rows: Report["gst"] }) {
  const [by, setBy] = useState<"month" | "vendor">("month");
  const months = [...Map.groupBy(rows, (r) => r.month)].map(([month, x]) => ({
    month, vendor: "", gstin: null, unclear: x.flatMap((r) => r.unclear), invoices: x.reduce((n, r) => n + r.invoices, 0),
    before_tax: x.reduce((n, r) => n + r.before_tax, 0), tax: x.reduce((n, r) => n + r.tax, 0), total: x.reduce((n, r) => n + r.total, 0),
  }));
  const shown = by === "month" ? months : rows, sum = (k: "before_tax" | "tax" | "total") => rupees(Math.round(rows.reduce((n, r) => n + r[k], 0) * 100) / 100);
  const money = (n: number) => rupees(Math.round(n * 100) / 100);
  return (
    <section className="part">
      <div className="section-head"><h2>GST totals</h2><Choices label="Show" value={by} onChange={setBy} options={[["month", "By month"], ["vendor", "By vendor"]]} /></div>
      <div className="card scroll"><table>
        <thead><tr><th>Month</th>{by === "vendor" && <th>Vendor</th>}<th className="num wide">Invoices</th><th className="num wide">Before tax</th><th className="num">GST</th><th className="num">Total</th></tr></thead>
        <tbody>{shown.map((r) => (
          <tr key={r.month + r.vendor}>
            <td>{monthText(r.month)}{by === "month" && r.unclear.length > 0 && <Unclear names={r.unclear} />}</td>
            {by === "vendor" && <td>{r.vendor}{r.gstin && <div className="muted small">{r.gstin}</div>}{r.unclear.length > 0 && <Unclear names={r.unclear} />}</td>}
            <td className="num wide">{r.invoices}</td><td className="num wide">{money(r.before_tax)}</td><td className="num">{money(r.tax)}</td><td className="num">{money(r.total)}</td>
          </tr>
        ))}</tbody>
        <tfoot><tr><td>Total</td>{by === "vendor" && <td />}<td className="num wide">{rows.reduce((n, r) => n + r.invoices, 0)}</td><td className="num wide">{sum("before_tax")}</td><td className="num">{sum("tax")}</td><td className="num">{sum("total")}</td></tr></tfoot>
      </table></div>
    </section>
  );
}
const Unclear = ({ names }: { names: string[] }) => <div className="small warn-text">Check {names.slice(0, 3).join(", ")}{names.length > 3 ? ` and ${names.length - 3} more` : ""}: no GST shown, or a possible duplicate</div>;
