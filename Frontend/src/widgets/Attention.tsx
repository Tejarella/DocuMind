import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { q } from "../api";
import { useChat } from "../ask/state";
import { FlagList } from "../components/FlagList";
import { QuickCheck } from "../components/QuickCheck";
import { describe, plural } from "../format";
import type { Doc } from "../types";
import { Empty, Fold, Icon, Paper, Problem, Skeleton, StatusTag } from "../ui";

/** Everything that waits for a person, with the decision right there. In the chat, and on the "To review" page. */
export function Attention() {
  const docs = useQuery(q.docs), flags = useQuery(q.flags);
  const [open, setOpen] = useState<number | null>(null);
  const error = docs.error ?? flags.error;
  if (error) return <Problem error={error} retry={() => { void docs.refetch(); void flags.refetch(); }} />;
  if (!docs.data || !flags.data) return <Skeleton rows={3} />;
  const check = docs.data.filter((d) => d.status === "in_review");
  const risky = docs.data.filter((d) => d.kind === "contract" && d.status === "ready" && !d.superseded && d.risks.high > 0);
  if (!check.length && !flags.data.length && !risky.length) return <div className="card"><Empty icon="ok" title="Nothing is waiting for you">Doubtful fields, unusual invoices and risky contracts appear here.</Empty></div>;
  return (
    <div className="attention">
      {check.length > 0 && (
        <Group title="Fields to check" note="The picture shows what the page says. Correct the field if it's different.">
          <div className="card"><AnimatePresence initial={false}>
            {check.map((d) => (
              <motion.div key={d.id} exit={{ opacity: 0, height: 0 }}>
                <button className="item" aria-expanded={open === d.id} onClick={() => setOpen(open === d.id ? null : d.id)}>
                  <Paper kind={d.kind} /><div><b>{d.name}</b><p className="muted small">{describe(d)}</p></div><Icon name="down" flip={open === d.id} />
                </button>
                <AnimatePresence initial={false}>{open === d.id && <Fold><div className="item-body"><QuickCheck id={d.id} onDone={() => setOpen(null)} /></div></Fold>}</AnimatePresence>
              </motion.div>
            ))}
          </AnimatePresence></div>
        </Group>
      )}
      {flags.data.length > 0 && <Group title="Unusual invoices" note="They don't fit the usual pattern of the vendor."><FlagList /></Group>}
      {risky.length > 0 && (
        <Group title="Contracts with high risks" note="They stay here until a newer version replaces them.">
          <div className="card">{risky.map((d) => <RiskyContract key={d.id} d={d} />)}</div>
        </Group>
      )}
    </div>
  );
}

const Group = ({ title, note, children }: { title: string; note: string; children: ReactNode }) => <section><h3>{title}</h3><p className="muted small">{note}</p>{children}</section>;

function RiskyContract({ d }: { d: Doc }) {
  const chat = useChat();
  const inside = <><Paper kind={d.kind} /><div><b>{d.name}</b><p className="muted small">{plural(d.risks.high, "clause")} that could cost you</p></div><StatusTag doc={d} /></>;
  return chat
    ? <button className="item" disabled={chat.busy} onClick={() => chat.send(`What are the risks in ${d.name}?`, [d.id])}>{inside}</button>
    : <Link className="item" to={`/documents/${d.id}`}>{inside}</Link>;
}
