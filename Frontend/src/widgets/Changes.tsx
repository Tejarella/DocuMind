import { motion } from "motion/react";
import { useMemo, useState } from "react";
import { useChat } from "../ask/state";
import { RISK } from "../components/RiskItem";
import { plural } from "../format";
import type { Change, ChangeSide } from "../types";
import { Choices, Tag } from "../ui";
import { diffWords } from "./diff";

interface Named { id: number; name: string }
const TONE = { Changed: "info", Added: "good", Removed: "bad" } as const;

/** Two versions of a document next to each other, with every changed word marked. */
export function Changes({ older, newer, changes }: { older: Named; newer: Named; changes: Change[] }) {
  const [kind, setKind] = useState("");
  const [view, setView] = useState<"one" | "two">("one");
  const kinds = [...new Set(changes.map((c) => c.change))];
  const shown = changes.filter((c) => !kind || c.change === kind);
  return (
    <section className="widget changes">
      <div className="controls between">
        {kinds.length > 1 ? <Choices label="Show" value={kind} onChange={setKind} options={[["", `All ${changes.length}`], ...kinds.map((k) => [k, `${k} ${changes.filter((c) => c.change === k).length}`] as [string, string])]} /> : <b>{plural(changes.length, "difference")}</b>}
        <Choices label="Layout" value={view} onChange={setView} options={[["one", "Together"], ["two", "Side by side"]]} />
      </div>
      {shown.map((c, i) => <OneChange key={kind + i} c={c} older={older} newer={newer} sides={view === "two"} first={c === changes[0]} wait={i} />)}
    </section>
  );
}

function OneChange({ c, older, newer, sides, first, wait }: { c: Change; older: Named; newer: Named; sides: boolean; first: boolean; wait: number }) {
  const pieces = useMemo(() => diffWords(c.old?.text ?? "", c.new?.text ?? ""), [c]);
  const number = c.new?.number || c.old?.number, risk = c.new?.risk;
  const text = (leave: "in" | "out" | "") => pieces.filter((p) => p.kind !== leave).map((p, i) => (p.kind === "same" ? <span key={i}>{p.text}</span> : <span key={i}>{p.kind === "out" ? <del>{p.text.trimEnd()}</del> : <ins>{p.text.trimEnd()}</ins>} </span>));
  return (
    <motion.article initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(wait, 6) * 0.05 }}>
      <header><b>{number ? `Clause ${number}` : first ? "Opening lines" : "Unnumbered text"}</b><Tag tone={TONE[c.change as keyof typeof TONE] ?? "plain"}>{c.change}</Tag>{risk && risk !== "low" && <Tag tone={RISK[risk][1]}>{RISK[risk][0]} risk</Tag>}<span className="push" />
        {!sides && <span className="places">{c.old && <Where side={c.old} doc={older} />}{c.new && <Where side={c.new} doc={newer} />}</span>}</header>
      {sides
        ? <div className="two-sides"><div>{c.old ? <><Where side={c.old} doc={older} /><p>{text("in")}</p></> : <p className="muted">Not in {older.name}</p>}</div><div>{c.new ? <><Where side={c.new} doc={newer} /><p>{text("out")}</p></> : <p className="muted">Not in {newer.name}</p>}</div></div>
        : <p>{text("")}</p>}
    </motion.article>
  );
}

function Where({ side, doc }: { side: ChangeSide; doc: Named }) {
  const { showSource } = useChat()!;
  return <button className="link small" onClick={() => showSource({ doc_id: doc.id, doc: doc.name, page: side.page, text: side.text })}>{doc.name}, page {side.page}</button>;
}
