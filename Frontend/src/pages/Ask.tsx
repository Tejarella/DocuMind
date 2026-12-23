import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { api, q } from "../api";
import { rupees } from "../format";
import type { Answer, Source } from "../types";
import { Icon, Modal, Page, Problem, Skeleton, Tag, useAction } from "../ui";

interface Turn { id: number; question: string; answer?: Answer; error?: string; rated?: boolean }
interface Chat { turns: Turn[]; ask: (question: string) => void; rate: (id: number) => void; clear: () => void }
const ChatContext = createContext<Chat | null>(null);

/** Lives above the pages, so an answer still arrives if you look at something else while waiting. */
export function AskProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const [turns, setTurns] = useState<Turn[]>([]);
  const nextId = useRef(1);
  const patch = useCallback((id: number, change: Partial<Turn>) => setTurns((all) => all.map((t) => (t.id === id ? { ...t, ...change } : t))), []);
  const chat = useMemo<Chat>(() => ({
    turns,
    ask: (question) => {
      const id = nextId.current++;
      setTurns((all) => [...all, { id, question }]);
      // The first question of an empty chat starts a new session in the saved history too.
      api<Answer>("/ask", "POST", { question, new_session: !turns.length }).then((answer) => patch(id, { answer }), (e: Error) => patch(id, { error: e.message }))
        .finally(() => void client.invalidateQueries({ queryKey: q.traces.queryKey }));
    },
    rate: (id) => patch(id, { rated: true }),
    clear: () => setTurns([]),
  }), [turns, patch, client]);
  return <ChatContext value={chat}>{children}</ChatContext>;
}

const EXAMPLES = ["What are the payment terms with Nimbus Cloud?", "What is our total spend with Sharma Office Supplies?", "Compare Nimbus MSA v1 and v2", "How many days of earned leave do employees get?"];

export function Ask() {
  const { turns, ask, clear } = useContext(ChatContext)!;
  const [text, setText] = useState("");
  const [source, setSource] = useState<Source | null>(null);
  const closeSource = useCallback(() => setSource(null), []);
  const end = useRef<HTMLDivElement>(null);
  const waiting = turns.some((t) => !t.answer && !t.error);
  useEffect(() => { if (turns.length) end.current?.scrollIntoView({ block: "end" }); }, [turns.length, waiting]);
  return (
    <Page title="Ask" note="Answers come only from documents you can open, with the page they came from." actions={turns.length > 0 && !waiting && <button className="btn" onClick={clear}>Start over</button>}>
      <div className="chat">
        {!turns.length && <div className="examples"><h2>Try one of these</h2>{EXAMPLES.map((x) => <button key={x} onClick={() => ask(x)}>{x}</button>)}</div>}
        <div aria-live="polite">{turns.map((t) => (
          <div key={t.id} className="turn">
            <p className="asked">{t.question}</p>
            {t.answer ? <Reply t={t} a={t.answer} onSource={setSource} /> : t.error ? <div className="notice bad">{t.error}</div>
              : <p className="muted thinking"><i /><i /><i />Reading your documents. This can take up to a minute.</p>}
          </div>
        ))}</div>
        <form className="composer" onSubmit={(e) => { e.preventDefault(); const v = text.trim(); if (v.length > 1 && !waiting) { ask(v); setText(""); } }}>
          <input value={text} onChange={(e) => setText(e.target.value)} maxLength={500} placeholder="Ask about your documents" aria-label="Question" autoComplete="off" autoFocus />
          <button className="btn primary" disabled={waiting || text.trim().length < 2}>Ask</button>
        </form>
        <div ref={end} />
      </div>
      {source && <SourcePanel source={source} onClose={closeSource} />}
    </Page>
  );
}

function Reply({ t, a, onSource }: { t: Turn; a: Answer; onSource: (s: Source) => void }) {
  const { rate } = useContext(ChatContext)!;
  const [sql, setSql] = useState(false);
  const query = useRef<HTMLPreElement>(null);
  useEffect(() => { if (sql) query.current?.scrollIntoView({ block: "nearest" }); }, [sql]);      // it opens below, where the question box is
  const save = useAction((helpful: boolean) => api("/rate", "POST", { trace_id: a.trace_id, helpful }), () => rate(t.id));
  const cite = (n: number) => { const s = a.sources?.[n - 1]; return s && <button key={n} className="cite" aria-label={`Source ${n}: ${s.doc}, page ${s.page}`} onClick={() => onSource(s)}>{n}</button>; };
  const money = (col: string) => /amount|tax|average/i.test(col);
  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}>
      {a.kind === "answer" ? <p className="answer">{a.lines?.map((l, i) => <motion.span key={i} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: i * 0.15 }}>{l.text}{l.cite.map(cite)} </motion.span>)}</p>
        : <div className={`notice ${a.kind === "blocked" ? "bad" : "warn"}`}>{a.text}</div>}
      {a.table && <div className="card scroll"><table><thead><tr>{a.table.columns.map((c, i) => <th key={c} className={typeof a.table!.rows[0]?.[i] === "number" ? "num" : ""}>{(c[0].toUpperCase() + c.slice(1)).replaceAll("_", " ")}</th>)}</tr></thead>
        <tbody>{a.table.rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j} className={typeof v === "number" ? "num" : ""}>{typeof v === "number" ? money(a.table!.columns[j]) ? rupees(v) : v.toLocaleString("en-IN") : v}</td>)}</tr>)}</tbody></table></div>}
      {!!a.changes?.length && <div className="card scroll"><table className="changes"><thead><tr><th>Change</th><th>Before</th><th>After</th></tr></thead>
        <tbody>{a.changes.map((c, i) => <tr key={i}><td><b>{c.change}</b>{c.new?.risk === "high" && <div><Tag tone="bad">High risk</Tag></div>}</td>{[c.old, c.new].map((x, j) => <td key={j}>{x && <>{x.text}{cite(x.cite)}</>}</td>)}</tr>)}</tbody></table></div>}
      {!!a.sources?.length && !a.changes && <div className="sources">{a.sources.map((s, i) => <button key={i} className="btn" onClick={() => onSource(s)}><Icon name="docs" />{s.doc}, page {s.page}</button>)}</div>}
      <div className="reply-tools small">
        <span>{a.seconds || "Under 0.1"} s</span>
        {a.sql && <button className="link" aria-expanded={sql} onClick={() => setSql(!sql)}>{sql ? "Hide" : "Show"} the query</button>}
        <Link to={`/history/${a.trace_id}`}>See the steps</Link>
        {a.kind === "answer" && (t.rated ? <span>Thanks, saved</span> : <><button className="link" onClick={() => save.mutate(true)}>Helpful</button><button className="link" onClick={() => save.mutate(false)}>Not helpful</button></>)}
      </div>
      {sql && <pre ref={query}>{a.sql}</pre>}
    </motion.div>
  );
}

function SourcePanel({ source, onClose }: { source: Source; onClose: () => void }) {
  const { data, error } = useQuery(q.doc(source.doc_id));
  const first = useRef<HTMLElement>(null);
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  const wanted = flat(source.text);
  const lines = (data?.pages.find((p) => p.number === source.page)?.text ?? source.text).split("\n");
  const hit = lines.map((l) => flat(l).length > 2 && wanted.includes(flat(l)));
  const start = hit.indexOf(true);
  useEffect(() => { first.current?.scrollIntoView({ block: "center" }); }, [data]);
  return (
    <Modal side title={`${source.doc}, page ${source.page}`} onClose={onClose}>
      {error ? <Problem error={error} /> : !data ? <Skeleton /> : <>
        <Link to={`/documents/${source.doc_id}`}>Open the document</Link>
        <div className="doc-text">{lines.map((l, i) => <div key={i}>{hit[i] ? <mark ref={i === start ? first : undefined}>{l}</mark> : l || "\u00a0"}</div>)}</div>
      </>}
    </Modal>
  );
}
