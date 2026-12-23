import { useQuery } from "@tanstack/react-query";
import { useCallback, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api, useRefresh } from "../api";
import { dateText, plural, rupees } from "../format";
import { contractState, m, type Contract } from "../more";
import { Modal, useAction, useToast } from "../overlays";
import { Empty, ErrorText, Icon, Page, Problem, Skeleton, Tag } from "../ui";

const period = (c: Contract) => (c.start || c.end ? [c.start ? dateText(c.start) : "?", c.end ? dateText(c.end) : "?"].join(" to ") : "Not found");
const renewal = (c: Contract) => (c.renews_months ? `By itself, for ${c.renews_months % 12 ? plural(c.renews_months, "month") : plural(c.renews_months / 12, "year")}` : "No");

export function Contracts() {
  const { data, error, refetch } = useQuery(m.contracts);
  const near = useQuery(m.reminders).data?.contract_days;
  const running = data?.filter((c) => !c.superseded && c.state !== "ended").length ?? 0;
  return (
    <Page title="Contracts" note={data?.length ? `${running} running. Dates are read from each contract, so check them once.` : "When each contract ends, and when you have to act."}>
      {error ? <Problem error={error} retry={() => void refetch()} /> : !data ? <Skeleton rows={4} /> : !data.length ? <Empty icon="docs" title="No contracts yet">Upload one, and its dates appear here.</Empty> : (
        <div className="card scroll"><table>
          <thead><tr><th>Contract</th><th className="wide">Period</th><th className="wide">Renews</th><th className="wide">Give notice by</th><th>Status</th><th><span className="unseen">Actions</span></th></tr></thead>
          <tbody>{data.map((c) => {
            const [words, tone] = contractState(c, near);
            return (
              <tr key={c.doc_id}>
                <td><Link to={`/documents/${c.doc_id}`}>{c.name}</Link>{c.vendor && <div className="muted small">{c.vendor}</div>}<div className="muted small phone">{period(c)}</div></td>
                <td className="wide">{period(c)}</td><td className="wide">{renewal(c)}</td><td className="wide nowrap">{dateText(c.cancel_by)}</td><td><Tag tone={tone}>{words}</Tag></td><td><CorrectTerms c={c} /></td>
              </tr>
            );
          })}</tbody>
        </table></div>
      )}
    </Page>
  );
}

/** What was read from one contract, above its text. */
export function ContractTerms({ docId }: { docId: number }) {
  const { data: c } = useQuery(m.contract(docId));
  const [all, setAll] = useState(false);
  if (!c) return null;
  const [words, tone] = contractState(c);
  const rows: [string, string][] = [["With", c.vendor ?? "Not found"], ["Period", period(c)], ["Renews", renewal(c)], ["Notice", c.notice_days != null ? `${plural(c.notice_days, "day")}${c.cancel_by ? `, so by ${dateText(c.cancel_by)}` : ""}` : "Not found"],
    ["Payment", c.payment_days != null ? `Within ${plural(c.payment_days, "day")}` : "Not found"], ["Price rises", c.max_increase != null ? `At most ${c.max_increase}% a year` : "No limit found"]];
  const prices = c.prices ?? [], shown = all ? prices : prices.slice(0, 4);
  return (
    <section className="card pad terms" aria-label="Terms">
      <div className="section-head"><h2>Terms <Tag tone={tone}>{words}</Tag></h2><CorrectTerms c={c} /></div>
      <dl>{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className={v === "Not found" ? "muted" : ""}>{v}</dd></div>)}</dl>
      {prices.length > 0 && <p className="small"><span className="muted">Invoices are checked against these prices:</span> {shown.map((p) => `${p.what} ${rupees(p.price)}`).join("; ")}{prices.length > 4 && <> <button className="link" onClick={() => setAll(!all)}>{all ? "Fewer" : `and ${prices.length - 4} more`}</button></>}</p>}
    </section>
  );
}

const FIELDS: { key: keyof Contract; label: string; type: "text" | "date" | "number"; note?: string; max?: number; min?: number }[] = [
  { key: "vendor", label: "Company", type: "text", note: "Written as on its invoices" }, { key: "start", label: "Starts", type: "date" }, { key: "end", label: "First end date", type: "date" },
  { key: "renews_months", label: "Renews by itself, in months", type: "number", note: "Empty: it simply ends", min: 1, max: 120 }, { key: "notice_days", label: "Notice, in days", type: "number", max: 730 },
  { key: "payment_days", label: "Pay within, in days", type: "number", max: 365 }, { key: "max_increase", label: "Largest price rise, in %", type: "number", max: 1000 },
];

function CorrectTerms({ c }: { c: Contract }) {
  const refresh = useRefresh(), toast = useToast();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const save = useAction((body: Record<string, string | number | null>) => api(`/contracts/${c.doc_id}`, "PUT", body), async () => { close(); toast("Terms saved"); await refresh(); }, true);
  const before = (k: keyof Contract) => String((k === "end" ? c.first_end : c[k]) ?? "");
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const changed = FIELDS.map((x) => [x, String(f.get(x.key)).trim()] as const).filter(([x, v]) => v !== before(x.key)).map(([x, v]) => [x.key, v === "" ? null : x.type === "number" ? Number(v) : v]);
    if (changed.length) save.mutate(Object.fromEntries(changed)); else close();
  };
  return (
    <>
      <button className="btn small-btn" aria-label={`Correct the terms of ${c.name}`} onClick={() => { save.reset(); setOpen(true); }}><Icon name="edit" /><span className="wide">Correct</span></button>
      {open && (
        <Modal title={`Terms of ${c.name}`} onClose={close}>
          <form className="stack two" onSubmit={submit}>
            {FIELDS.map((x) => <label key={x.key} className={x.key === "vendor" ? "all-columns" : ""}>{x.label}<input className="input" name={x.key} type={x.type} step="any" min={x.type === "number" ? x.min ?? 0 : undefined} max={x.max} defaultValue={before(x.key)} />{x.note && <span className="muted small">{x.note}</span>}</label>)}
            <div className="all-columns"><ErrorText error={save.error} /><div className="row end"><button type="button" className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={save.isPending}>Save</button></div></div>
          </form>
        </Modal>
      )}
    </>
  );
}
