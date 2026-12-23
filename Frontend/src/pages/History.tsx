import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { q } from "../api";
import { capital, clock, day, duration, type Tone } from "../format";
import type { Trace } from "../types";
import { Choices, Empty, Fold, Icon, Page, Problem, Skeleton, Tag } from "../ui";

const OUTCOME: Record<Trace["outcome"], [string, Tone]> = { ok: ["Done", "good"], blocked: ["Blocked", "bad"], not_found: ["Not found", "warn"], stopped: ["Stopped", "plain"], error: ["Failed", "bad"] };
const KIND = { guard: "Safety check", search: "Search", llm: "Language model", other: "Other" };
const nameOf = (t: Trace) => t.title.replace(/^Process /, "Read ");

export function History() {
  const go = useNavigate();
  const openId = Number(useParams().id) || null;
  const { data, error, refetch } = useQuery(q.traces);
  const [kind, setKind] = useState<"" | Trace["kind"]>("");
  const [text, setText] = useState("");
  const shown = (data ?? []).filter((t) => (!kind || t.kind === kind) && nameOf(t).toLowerCase().includes(text.trim().toLowerCase()));
  // Arriving from an answer: bring its entry into view, once.
  const target = useRef<HTMLDivElement>(null), found = useRef(false);
  useEffect(() => {
    if (!data || found.current) return;
    found.current = true;
    target.current?.scrollIntoView({ block: "center" });
  }, [data]);
  return (
    <Page title="History" note="Your latest 100 questions and uploads, step by step." actions={<a className="btn" href="/api/export/history.csv" download><Icon name="download" />Save as a spreadsheet</a>}>
      <div className="toolbar">
        <Choices label="Show" value={kind} onChange={setKind} options={[["", "All"], ["question", "Questions"], ["document", "Uploads"]]} />
        <input className="input" type="search" placeholder="Search the history" aria-label="Search the history" value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {error && <Problem error={error} retry={() => void refetch()} />}
      {!data && !error && <Skeleton rows={6} />}
      {data && !shown.length && (data.length ? <Empty icon="search" title="Nothing matches" /> : <Empty icon="history" title="Nothing here yet">Ask a question or upload a document, and it shows up here.</Empty>)}
      {[...Map.groupBy(shown, (t) => day(t.created_at))].map(([name, list]) => (
        <section key={name} className="day"><h2>{name}</h2><div className="card">
          {list.map((t) => {
            const open = t.id === openId, [word, tone] = OUTCOME[t.outcome];
            return (
              <div key={t.id} className="event" ref={open ? target : undefined}>
                <button className="item" aria-expanded={open} onClick={() => void go(open ? "/history" : `/history/${t.id}`, { replace: true })}>
                  <span className={`event-icon ${t.kind}`}><Icon name={t.kind === "question" ? "ask" : "upload"} /></span><div>{nameOf(t)}</div>
                  <Tag tone={tone}>{word}</Tag><span className="muted small time">{clock(t.created_at)}</span>
                </button>
                <AnimatePresence initial={false}>{open && <Fold><Timeline t={t} /></Fold>}</AnimatePresence>
              </div>
            );
          })}
        </div></section>
      ))}
    </Page>
  );
}

function Timeline({ t }: { t: Trace }) {
  const total = Math.max(1, t.total_ms);
  return (
    <div className="timeline">
      <div className="legend small">{Object.entries(KIND).filter(([k]) => t.spans.some((s) => s.kind === k)).map(([k, v]) => <span key={k}><i className={k} />{v}</span>)}<span>Total {duration(t.total_ms)}</span></div>
      {t.spans.map((s, i) => {
        const begin = s.start ?? 0, ms = s.ms ?? 0, info = Object.entries(s.info ?? {});
        return (
          <details key={i}>
            <summary><span>{s.name}</span><span className="track" aria-hidden="true"><motion.i className={s.kind} style={{ left: `${Math.min(98, (begin / total) * 100)}%`, width: `${Math.max(1.2, Math.min(100 - (begin / total) * 100, (ms / total) * 100))}%`, transformOrigin: "left" }} initial={{ scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ delay: i * 0.05 }} /></span><span className="muted small">{duration(ms)}</span></summary>
            {info.length ? <dl>{info.map(([k, v]) => <div key={k}><dt>{capital(k).replaceAll("_", " ")}</dt><dd>{typeof v === "object" ? <pre>{JSON.stringify(v, null, 2)}</pre> : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v)}</dd></div>)}</dl> : <p className="muted small">No further details.</p>}
          </details>
        );
      })}
    </div>
  );
}
