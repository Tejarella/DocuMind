import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { q } from "../api";
import { clock, day, duration, type Tone } from "../format";
import type { Trace } from "../types";
import { Choices, Empty, Icon, Page, Problem, Skeleton, Tag, useMe } from "../ui";

const OUTCOME: Record<Trace["outcome"], [string, Tone]> = { ok: ["Done", "good"], blocked: ["Blocked", "bad"], not_found: ["Not found", "warn"], error: ["Failed", "bad"] };
const KIND = { guard: "Safety check", search: "Search", llm: "Language model", other: "Other" };

export function History() {
  const { can } = useMe();
  const go = useNavigate();
  const openId = Number(useParams().id) || null;
  const { data, error, refetch } = useQuery(q.traces);
  const [kind, setKind] = useState<"" | Trace["kind"]>("");
  const shown = (data ?? []).filter((t) => !kind || t.kind === kind || t.id === openId);
  const days = Map.groupBy(shown, (t) => day(t.created_at));
  // Arriving from an answer: bring its entry into view, once.
  const target = useRef<HTMLDivElement>(null), found = useRef(false);
  useEffect(() => {
    if (!data || found.current) return;
    found.current = true;
    target.current?.scrollIntoView({ block: "nearest" });
  }, [data]);
  return (
    <Page title="History" note={can("admin") ? "The latest 50 questions and uploads from everyone, step by step." : "Your latest 50 questions and uploads, step by step."}>
      <div className="toolbar"><Choices label="Show" value={kind} onChange={setKind} options={[["", "All"], ["question", "Questions"], ["document", "Uploads"]]} /></div>
      {error && <Problem error={error} retry={() => void refetch()} />}
      {!data && !error && <Skeleton rows={6} />}
      {data && !shown.length && <Empty title="Nothing here yet">Ask a question or upload a document, and it shows up here.</Empty>}
      {[...days].map(([name, list]) => (
        <section key={name} className="day"><h2>{name}</h2><div className="card">
          {list.map((t) => {
            const open = t.id === openId, [text, tone] = OUTCOME[t.outcome];
            return (
              <div key={t.id} className="event" ref={open ? target : undefined}>
                <button className="item" aria-expanded={open} onClick={() => void go(open ? "/history" : `/history/${t.id}`, { replace: true })}>
                  <span className={`event-icon ${t.kind}`}><Icon name={t.kind === "question" ? "ask" : "upload"} /></span><div>{t.title.replace(/^Process /, "Read ")}</div>
                  <Tag tone={tone}>{text}</Tag><span className="muted small time">{clock(t.created_at)}</span>
                </button>
                <AnimatePresence initial={false}>{open && <motion.div className="reveal" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}><Timeline t={t} /></motion.div>}</AnimatePresence>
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
      <div className="legend small">{Object.entries(KIND).map(([k, v]) => <span key={k}><i className={k} />{v}</span>)}<span>Total {duration(t.total_ms)}</span></div>
      {t.spans.map((s, i) => (
        <details key={i}>
          <summary><span>{s.name}</span><span className="track" aria-hidden="true"><motion.i className={s.kind} style={{ left: `${Math.min(98, (s.start / total) * 100)}%`, width: `${Math.max(1.2, Math.min(100 - (s.start / total) * 100, (s.ms / total) * 100))}%`, transformOrigin: "left" }} initial={{ scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ delay: i * 0.05 }} /></span><span className="muted small">{duration(s.ms)}</span></summary>
          {Object.keys(s.info).length ? <dl>{Object.entries(s.info).map(([k, v]) => <div key={k}><dt>{(k[0].toUpperCase() + k.slice(1)).replaceAll("_", " ")}</dt><dd>{typeof v === "object" ? <pre>{JSON.stringify(v, null, 2)}</pre> : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v)}</dd></div>)}</dl> : <p className="muted small">No further details.</p>}
        </details>
      ))}
    </div>
  );
}
