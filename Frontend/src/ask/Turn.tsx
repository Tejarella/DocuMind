import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { q } from "../api";
import { duration, join, plural } from "../format";
import { Hint, useAction, useToast } from "../overlays";
import type { Source, Span } from "../types";
import { Fold, Icon } from "../ui";
import { WidgetView } from "../widgets";
import { OldTable, oldChanges } from "../widgets/Old";
import { useAsk, useChat, type Turn } from "./state";

/** One question with its answer: what was done, the text with its sources, the widgets, and what to ask next. */
export function TurnView({ t, last }: { t: Turn; last: boolean }) {
  const { send, edit, busy } = useChat()!;
  const docs = useQuery(q.docs).data;
  const r = t.result, live = t.begun !== undefined;
  const lines = r?.lines?.length ? r.lines : t.lines, sources = r?.sources?.length ? r.sources : t.sources;
  const points = r?.layout === "points" || t.steps.some((s) => s.info?.route === "summary");
  const names = t.docIds.map((id) => docs?.find((d) => d.id === id)?.name).filter((x) => !!x) as string[];
  const about = names.every((n) => t.question.includes(n)) ? [] : names;             // no need to say it twice
  const widgets = r?.widgets ?? [];
  const old = r && !r.widgets ? oldChanges(r) : null;
  const again = () => send(t.question, t.docIds);
  return (
    <article className={`turn${live ? " live" : ""}`}>
      <div className="asked-row">
        <button className="icon-btn" aria-label="Change this question" title="Change this question" onClick={() => edit(t.question)}><Icon name="edit" /></button>
        <div className="asked"><h2>{t.question}</h2>{about.length > 0 && <p className="small">About {join(about)}</p>}</div>
      </div>
      <div className={`reply${r ? "" : " writing"}`}>
        <span className="reply-mark" aria-hidden="true"><Icon name="docs" /></span>
        <div className="reply-body" aria-live={live && last ? "polite" : undefined}>
          <Work t={t} />
          {lines.length > 0 && (points
            ? <ul className="answer points">{lines.map((l, i) => <Appear key={i} live={live} as="li"><Said line={l} sources={sources} /></Appear>)}</ul>
            : <p className="answer">{lines.map((l, i) => <Appear key={i} live={live} as="span"><Said line={l} sources={sources} />{" "}</Appear>)}</p>)}
          {r && r.kind !== "answer" && (
            <Appear live={live} as="div">
              <div className={r.kind === "blocked" || r.kind === "error" ? "notice bad" : "plain-reply"}>{r.kind === "blocked" && <Icon name="shield" />}<span>{r.text}</span></div>
            </Appear>
          )}
          {widgets.map((w, i) => <Appear key={i} live={live} as="div" wait={0.12 + i * 0.1}><WidgetView w={w} /></Appear>)}
          {old && <WidgetView w={old} />}
          {r?.table && !r.widgets && <OldTable table={r.table} />}
          {r?.note && <p className="muted small answer-note">{r.note}</p>}
          {sources.length > 0 && <Sources sources={sources} />}
          {r && <Tools t={t} text={lines.map((l) => l.text).join(points ? "\n" : " ")} />}
          {r && last && !busy && (
            <div className="next">
              {(r.kind === "error" || r.kind === "stopped") && <button onClick={again}><Icon name="refresh" />Ask again</button>}
              {r.widen && <button onClick={() => send(t.question)}><Icon name="search" />Look in all documents</button>}
              {r.next?.map((x) => <button key={x} onClick={() => send(x)}>{x}</button>)}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

/** New text fades in. Text from a saved chat is simply there. */
function Appear({ live, wait = 0, as, children }: { live: boolean; wait?: number; as: "li" | "span" | "div"; children: ReactNode }) {
  const M = motion[as];
  return <M initial={live ? { opacity: 0, y: as === "span" ? 0 : 6 } : false} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, delay: wait }}>{children}</M>;
}

/* ---------- the text and its sources ---------- */
function Said({ line, sources }: { line: { text: string; cite: number[] }; sources: Source[] }) {
  return <>{line.text}{line.cite.map((n) => sources[n - 1] && <Cite key={n} n={n} s={sources[n - 1]} />)}</>;
}

/** The small number after a sentence. Pointing at it shows the passage, a click opens the page. */
function Cite({ n, s, children }: { n: number; s: Source; children?: ReactNode }) {
  const { showSource } = useChat()!;
  const [at, setAt] = useState<DOMRect | null>(null);
  return (
    <>
      <button className={children ? "source-chip" : "cite"} aria-label={`Source ${n}: ${s.doc}, page ${s.page}`} onClick={() => { setAt(null); showSource(s); }}
        onPointerEnter={(e) => { if (e.pointerType === "mouse") setAt(e.currentTarget.getBoundingClientRect()); }} onPointerLeave={() => setAt(null)} onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) setAt(e.currentTarget.getBoundingClientRect()); }} onBlur={() => setAt(null)}>{children ?? n}</button>
      {at && <Hint at={at}><b>{s.doc}, page {s.page}</b><p>{s.text.length > 260 ? s.text.slice(0, 260).trimEnd() + "…" : s.text}</p></Hint>}
    </>
  );
}

const Sources = ({ sources }: { sources: Source[] }) => (
  <div className="sources" aria-label="Sources">
    {sources.map((s, i) => s && <Cite key={i} n={i + 1} s={s}><b>{i + 1}</b><span className="clip">{s.doc}</span><span className="muted">page {s.page}</span></Cite>)}
  </div>
);

/* ---------- what was done ---------- */
/** A step's details in words. */
function details(s: Span): string {
  const x = (s.info ?? {}) as Record<string, any>;
  if (x.error) return "didn't work";
  if (typeof x.documents === "number") return plural(x.documents, "document") + (x.passages_found != null ? `, ${plural(x.passages_found, "passage")}` : "");
  if (Array.isArray(x.documents)) return `${join(x.documents)}: ${plural(x.changes ?? 0, "difference")}`;
  if (Array.isArray(x.best)) return x.best[0] ? `closest is ${x.best[0].document}, page ${x.best[0].page}` : "nothing close";
  if (x.sentences_kept != null) return `${plural(x.sentences_kept, "sentence")} kept${x.sentences_removed ? `, ${x.sentences_removed} left out because no source supports ${x.sentences_removed === 1 ? "it" : "them"}` : ""}`;
  if (x.invoices != null) return plural(x.invoices, "invoice");
  if (x.risky_clauses != null) return plural(x.risky_clauses, "risky clause");
  if (x.read_by) return `read by ${x.read_by === "fixed rules" ? "fixed rules" : "the language model"}`;
  return x.result === "pass" ? "nothing suspicious" : x.result === "blocked" ? "not allowed" : "";
}

function Work({ t }: { t: Turn }) {
  const running = !t.result;
  const [open, setOpen] = useState(false);
  const traces = useQuery({ ...q.traces, enabled: open && !t.steps.length });
  const steps: (Span & { done?: boolean })[] = t.steps.length ? t.steps : traces.data?.find((x) => x.id === t.result?.trace_id)?.spans ?? [];
  const list = (
    <ol className="work">
      {steps.map((s, i) => (
        <motion.li key={i} initial={running ? { opacity: 0, y: 4 } : false} animate={{ opacity: 1, y: 0 }}>
          {s.done === false ? <i className="spinner" /> : <Icon name={s.info?.error || s.info?.result === "blocked" ? "close" : "ok"} />}
          <span>{s.name}</span><span className="muted">{s.done === false ? <Elapsed since={t.begun!} /> : details(s)}</span>{!running && s.ms != null && <span className="muted time">{duration(s.ms)}</span>}
        </motion.li>
      ))}
      {running && !steps.length && <li><i className="spinner" /><span>Sending your question</span></li>}
    </ol>
  );
  if (running) return list;
  const took = t.result!.seconds ?? 0, time = took < 0.1 ? "at once" : `in ${took} s`;
  const words = { answer: `Answered ${time}`, not_found: `Searched ${took < 0.1 ? "" : `for ${took} s`}`, blocked: "Not answered", stopped: "Stopped", error: "Not finished" }[t.result!.kind];
  return (
    <div className="work-done small">
      <button className="link-quiet" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="right" />{words}</button>
      <AnimatePresence initial={false}>
        {open && (
          <Fold>
            <div className="work-details">
              {list}
              {!steps.length && !traces.isFetching && <p className="muted">The steps of this answer are no longer kept.</p>}
              {t.result!.understood && <p><b>Understood as</b> {t.result!.understood}</p>}
              {t.result!.sql && <details><summary>The query that was run</summary><pre>{t.result!.sql}</pre></details>}
              {t.result!.trace_id && steps.length > 0 && <Link to={`/history/${t.result!.trace_id}`}>Open in History</Link>}
            </div>
          </Fold>
        )}
      </AnimatePresence>
    </div>
  );
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 100); return () => clearInterval(t); }, []);
  const s = (now - since) / 1000;
  return <>{s.toFixed(1)} s{s > 7 && ". The first question after a break takes longer, because the model has to load."}</>;
}

/* ---------- below the answer ---------- */
function Tools({ t, text }: { t: Turn; text: string }) {
  const { rate } = useAsk(), { chatId } = useChat()!;
  const toast = useToast();
  const vote = useAction((helpful: boolean) => rate(t, chatId, helpful), () => toast("Thanks. This is kept with the answer."));
  const rated = t.result!.rated;
  if (t.result!.kind !== "answer") return null;
  const copy = async () => {
    const from = t.sources.length || t.result!.sources?.length ? `\n\nSources: ${join([...new Set((t.result!.sources ?? t.sources).map((s) => `${s.doc}, page ${s.page}`))])}` : "";
    try { await navigator.clipboard.writeText(text + from); toast("Copied"); } catch { toast("Your browser didn't allow copying"); }
  };
  return (
    <div className="reply-tools">
      <button className="icon-btn" aria-label="Copy the answer" title="Copy" onClick={() => void copy()}><Icon name="copy" /></button>
      {t.id && chatId && <a className="icon-btn" aria-label="Save the answer as a Word file" title="Save as Word" href={`/api/chats/${chatId}/answers.docx?turn=${t.id}`} download><Icon name="download" /></a>}
      {t.id && <>
        <button className="icon-btn" aria-label="Helpful" title="Helpful" aria-pressed={rated === "helpful"} onClick={() => vote.mutate(true)}><Icon name="thumb" /></button>
        <button className="icon-btn" aria-label="Not helpful" title="Not helpful" aria-pressed={rated === "not helpful"} onClick={() => vote.mutate(false)}><Icon name="thumb" flip /></button>
      </>}
    </div>
  );
}
