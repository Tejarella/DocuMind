import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { q } from "../api";
import { useAsk } from "../ask/state";
import { count, day, describe, join, plural, rupees, waiting } from "../format";
import type { Doc, Me } from "../types";
import { m, type Today } from "../more";
import { Empty, Icon, Page, Paper, Problem, Skeleton, StatusTag } from "../ui";
import { DropZone, useUploads } from "../uploads";
import { barQuestion } from "../widgets";
import { CountUp } from "../widgets/Figure";
import { SpendChart } from "../widgets/SpendChart";

export function Home({ me }: { me: Me }) {
  const go = useNavigate(), { ask } = useAsk(), { start } = useUploads();
  const overview = useQuery(q.overview), docs = useQuery(q.docs), flags = useQuery(q.flags), health = useQuery(q.health);
  const hour = new Date().getHours();
  const askNow = (question: string) => { ask(question, null); void go("/ask"); };
  const o = overview.data, error = overview.error ?? docs.error;
  const soon = useQuery(m.today).data?.items ?? [];
  const both = soon.filter((x) => x.kind === "payment" || x.kind === "contract"), near = both.filter((x) => x.tone !== "plain");

  const all = docs.data ?? [];
  const look = all.filter((d) => d.status === "in_review" || d.status === "failed" || d.flags.length > 0 || d.on_hold || (d.risks.high > 0 && !d.superseded));
  const month = (n: number) => new Date(new Date().getFullYear(), new Date().getMonth() + n, 1).toLocaleDateString("en-IN", { month: "long" });
  // The two lists next to each other are equally long. What comes later fills the first one.
  const rows = Math.min(5, Math.max(3, look.length, near.length));
  const dates = [...near.filter((x) => x.kind === "contract").slice(0, 2), ...near.filter((x) => x.kind === "payment"), ...both.filter((x) => x.tone === "plain").sort((a, b) => a.on!.localeCompare(b.on!))].slice(0, rows);
  const w = waiting(all, flags.data);
  const parts = [w.check && plural(w.check, "invoice to check", "invoices to check"), w.alerts && plural(w.alerts, "alert")].filter((x) => !!x) as string[];
  const risky = w.risky ? `${plural(w.risky, "contract has", "contracts have")} high risks` : "";
  const greeting = `Good ${hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening"}, ${me.name.split(" ")[0]}`;

  if (docs.data && !all.length) {
    return (
      <Page title={greeting} note="Add your first document to see what DocuMind can do.">
        <DropZone onFiles={(files) => start(files)} />
        <ol className="first-steps">
          <li><b>Add a document</b><span className="muted">An invoice, a contract or a policy. The samples folder of DocuMind has some to try.</span></li>
          <li><b>Watch it being read</b><span className="muted">Fields, amounts and risky clauses are found and checked on this computer.</span></li>
          <li><b>Ask about it</b><span className="muted">Every answer shows the page it came from.</span></li>
        </ol>
      </Page>
    );
  }
  return (
    <Page title={greeting} note={!docs.data ? "\u00a0" : parts.length ? `Waiting for you: ${join(parts)}.` : "Nothing is waiting for you."}>
      {health.data && !health.data.model_ready && <div className="notice warn">The language model isn't running, so new invoices and questions about text will fail. Restart the backend window to start it.</div>}
      {error && <Problem error={error} retry={() => { void overview.refetch(); void docs.refetch(); }} />}
      <AskBar onAsk={askNow} />
      {o ? (
        <div className="figures">
          <Stat label={`Invoices dated ${month(0)}`} value={<CountUp value={o.spent_this_month} write={rupees} />} note={`${rupees(o.spent_last_month)} in ${month(-1)}`} />
          <Stat label="Waiting for you" value={count(w.total)} note={parts.join(", ") || risky || "All done"} to="/review" />
          <Stat label="Documents" value={count(o.documents)} note={o.this_week ? `${o.this_week} added in the last 7 days` : "None added in the last 7 days"} to="/documents" />
          <Stat label="Questions, last 7 days" value={count(o.questions)} note={o.answer_seconds != null ? `Answered in ${o.answer_seconds} s on average` : "None yet"} to="/history" />
        </div>
      ) : !error && <div className="figures wait" role="status" aria-label="Loading"><i /><i /><i /><i /></div>}
      {o && o.kinds.invoice > 0 && (
        <div className="home-charts">
          <SpendChart by="month" fixed onPick={(label, by) => askNow(barQuestion(label, by))} />
          <SpendChart by="vendor" fixed onPick={(label, by) => askNow(barQuestion(label, by))} />
        </div>
      )}
      <div className={`home-lists${dates.length ? " three" : ""}`}>
        {dates.length > 0 && <ComingUp items={dates} />}
        <DocList title="Needs a look" to="/review" link="Review all" docs={look.slice(0, dates.length ? rows : 5)} loading={!docs.data} empty={<Empty icon="ok" title="You're all caught up">Doubtful fields, unusual invoices and risky contracts appear here.</Empty>} />
        <DocList title="Recently added" to="/documents" link="All documents" docs={all.slice(0, 5)} loading={!docs.data} dated empty={<Empty title="No documents yet" />} />
      </div>
    </Page>
  );
}

/** Payments that are due and contracts that end or renew soon. */
const ComingUp = ({ items }: { items: Today["items"] }) => (
  <section>
    <div className="section-head"><h2>Payments and contracts</h2><Link to="/payments">All payments</Link></div>
    <div className="card">
      {items.map((x) => (
        <Link key={x.kind + x.doc_id} className="item" to={`/documents/${x.doc_id}`}>
          <span className={`event-icon ${x.tone}`}><Icon name={x.kind === "payment" ? "rupee" : "contract"} /></span><div><b className="clip">{x.title}</b><p className="muted small">{x.text}</p></div>
        </Link>
      ))}
    </div>
  </section>
);

function AskBar({ onAsk }: { onAsk: (question: string) => void }) {
  const [text, setText] = useState("");
  return (
    <form className="ask-bar" onSubmit={(e) => { e.preventDefault(); if (text.trim().length > 1) onAsk(text.trim()); }}>
      <Icon name="ask" />
      <input value={text} onChange={(e) => setText(e.target.value)} maxLength={500} placeholder="Ask about your documents, for example: what did we spend last month?" aria-label="Question" autoComplete="off" />
      <button className="send" aria-label="Ask" disabled={text.trim().length < 2}><Icon name="send" /></button>
    </form>
  );
}

function Stat({ label, value, note, to }: { label: string; value: ReactNode; note: string; to?: string }) {
  const inside = <><span className="muted small">{label}</span><b>{value}</b><span className="muted small">{note}</span></>;
  return to ? <Link className="stat" to={to}>{inside}</Link> : <div className="stat">{inside}</div>;
}

function DocList({ title, to, link, docs, loading, dated, empty }: { title: string; to: string; link: string; docs: Doc[]; loading: boolean; dated?: boolean; empty: ReactNode }) {
  return (
    <section>
      <div className="section-head"><h2>{title}</h2><Link to={to}>{link}</Link></div>
      {loading ? <Skeleton rows={3} /> : (
        <div className="card">
          {docs.map((d) => (
            <Link key={d.id} className="item" to={`/documents/${d.id}${!dated && d.status === "in_review" ? "?review" : ""}`}>
              <Paper kind={d.kind} /><div><b className="clip">{d.name}</b><p className="muted small">{describe(d)}</p></div>
              {dated ? <span className="muted small nowrap">{day(d.created_at)}</span> : <StatusTag doc={d} />}
            </Link>
          ))}
          {!docs.length && empty}
        </div>
      )}
    </section>
  );
}
