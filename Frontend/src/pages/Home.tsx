import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { q } from "../api";
import { day, reasonFor } from "../format";
import { Empty, Icon, Page, Paper, Problem, Skeleton, StatusTag, useMe } from "../ui";
import { useUpload } from "../uploads";

export function Home() {
  const { me, can } = useMe();
  const upload = useUpload();
  const { data: o, error, refetch } = useQuery(q.overview);
  const health = useQuery(q.health);
  const hour = new Date().getHours();
  const reader = can("read");
  const n = o?.attention.length ?? 0;
  const note = !reader ? "You manage people and settings, not documents." : !o ? "\u00a0" : n ? `${n === 8 ? "At least 8 documents need" : n === 1 ? "1 document needs" : `${n} documents need`} a look.` : "Nothing needs you right now.";
  return (
    <Page title={`Good ${hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening"}, ${me.name.split(" ")[0]}`} note={note}>
      {health.data && !health.data.model_ready && <div className="notice warn">The language model isn't running, so new invoices and questions will fail. Restart DocuMind to start it.</div>}
      {can("upload") && (
        <button className="drop-strip" onClick={() => upload()}>
          <Icon name="upload" /><span><b>Drop documents anywhere</b><span className="muted">PDFs, photos, scans or Word files. Keep working while they are read.</span></span><span className="btn primary">Choose files</span>
        </button>
      )}
      {error && <Problem error={error} retry={() => void refetch()} />}
      {!o && !error && <Skeleton />}
      {o && reader && (
        <div className="split">
          <section>
            <div className="section-head"><h2>Needs attention</h2><Link to="/review">See all</Link></div>
            <div className="card">
              {o.attention.map((d) => <Link key={d.id} className="item" to={`/documents/${d.id}`}><Paper kind={d.kind} /><div><b>{d.name}</b><p className="muted">{reasonFor(d)}</p></div><StatusTag doc={d} /></Link>)}
              {!n && <Empty title="You're all caught up">Doubtful fields, odd invoices and risky clauses appear here.</Empty>}
            </div>
          </section>
          <aside>
            <div className="section-head"><h2>Recently added</h2><Link to="/documents">All documents</Link></div>
            {o.recent.map((d) => <Link key={d.id} className="mini" to={`/documents/${d.id}`}><Paper kind={d.kind} /><div><span className="clip">{d.name}</span><p className="muted small">{day(d.created_at)}</p></div></Link>)}
            {!o.recent.length && <p className="muted">No documents yet.</p>}
            <dl className="facts">
              <div><dt>Documents you can open</dt><dd>{o.documents}</dd></div>
              <div><dt>Added this week</dt><dd>{o.this_week}</dd></div>
              {o.confidence != null && <div><dt>Average lowest confidence</dt><dd>{o.confidence.toFixed(2)}</dd></div>}
              {o.answer_seconds != null && <div><dt>Average answer time</dt><dd>{o.answer_seconds} s</dd></div>}
              <div><dt>Blocked questions, 7 days</dt><dd>{o.blocked}</dd></div>
            </dl>
          </aside>
        </div>
      )}
      {o && !reader && (
        <div className="split">
          <div className="card">
            {[["people", "People", "Add or remove accounts"], ["departments", "Departments and roles", "Who belongs where, and what they may do"], ["ai", "Reading and AI", "When invoices go to a person"], ["audit", "Audit log", "The latest changes"]].map(([to, t, p]) => <Link key={to} className="item" to={`/settings/${to}`}><div><b>{t}</b><p className="muted">{p}</p></div></Link>)}
          </div>
          <dl className="facts">
            <div><dt>Language model</dt><dd>{health.data ? health.data.model_ready ? "Running" : "Not running" : "…"}</dd></div>
            <div><dt>Files waiting to be read</dt><dd>{health.data?.waiting ?? "…"}</dd></div>
            {o.answer_seconds != null && <div><dt>Average answer time</dt><dd>{o.answer_seconds} s</dd></div>}
            <div><dt>Blocked questions, 7 days</dt><dd>{o.blocked}</dd></div>
          </dl>
        </div>
      )}
    </Page>
  );
}
