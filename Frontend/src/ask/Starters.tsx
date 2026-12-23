import { useQuery } from "@tanstack/react-query";
import { motion } from "motion/react";
import type { ReactNode } from "react";
import { q } from "../api";
import { waiting } from "../format";
import type { Doc } from "../types";
import { Icon, Paper } from "../ui";
import { useUploads } from "../uploads";
import { useChat } from "./state";

interface Starter { question: string; note: string; picture: ReactNode; docIds?: number[] }

/** "Nimbus MSA v2" -> "nimbus msa", to find two versions of the same document. */
const family = (name: string) => name.toLowerCase().replace(/\bv(ersion)?[ .]?\d+(\.\d+)?\b/, "").trim();

/** Questions made from your own documents, each with a small picture of what comes back. */
function useStarters(): Starter[] | null {
  const docs = useQuery(q.docs).data, flags = useQuery(q.flags).data;
  const spend = useQuery(q.spend({ by: "month", measure: "amount", vendor: "", product: "", start: "", end: "" })).data;
  if (!docs || !flags) return null;
  const ready = docs.filter((d) => d.status === "ready" && !d.superseded);
  const list: Starter[] = [];
  const toDecide = waiting(docs, flags).total;
  if (toDecide) list.push({ question: "What needs my attention?", note: "Deal with it right in the chat", picture: <span className="mini-count">{toDecide}</span> });
  if (spend?.points.length) {
    const top = Math.max(...spend.points.map((p) => p.value), 1);
    list.push({ question: "Show spend by vendor", note: "A chart you can change", picture: <span className="mini-bars">{spend.points.slice(-6).map((p) => <i key={p.label} style={{ height: `${Math.max(6, (p.value / top) * 100)}%` }} />)}</span> });
  }
  const contracts = ready.filter((d) => d.kind === "contract"), texts = ready.filter((d) => d.kind !== "invoice");
  const pair = twoVersions(docs.filter((d) => d.status === "ready" && d.kind !== "invoice"));       // a replaced version is worth comparing too
  if (pair) list.push({ question: `Compare ${pair[0].name} and ${pair[1].name}`, note: "What changed, word by word", docIds: pair.map((d) => d.id), picture: <span className="mini-pair"><Paper kind="contract" /><Paper kind="contract" /></span> });
  const risky = contracts.find((d) => d.risks.high) ?? contracts[0];
  if (risky) list.push({ question: `What are the risks in ${risky.name}?`, note: "And what to ask for instead", docIds: [risky.id], picture: <span className="mini-risks">{(["high", "med", "low"] as const).flatMap((r) => Array.from({ length: Math.min(risky.risks[r], 3) }, (_, i) => <i key={r + i} className={r} />))}</span> });
  const policy = texts.find((d) => d.kind === "policy") ?? texts[0];
  if (policy) list.push({ question: `Summarise ${policy.name}`, note: "In a few lines, with sources", docIds: [policy.id], picture: <Paper kind={policy.kind} /> });
  const invoice = ready.find((d) => d.kind === "invoice" && d.invoice_no);
  if (invoice) list.push({ question: `Show ${invoice.invoice_no}`, note: `The invoice from ${invoice.vendor}`, picture: <Paper kind="invoice" /> });
  return list.slice(0, 5);
}

function twoVersions(docs: Doc[]): [Doc, Doc] | null {
  for (const group of Map.groupBy(docs, (d) => family(d.name)).values()) {
    if (group.length > 1) { const [a, b] = group.sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true })).slice(-2); return [a, b]; }
  }
  return null;
}

export function Starters() {
  const { send, busy } = useChat()!;
  const { open } = useUploads();
  const list = useStarters();
  if (!list) return null;
  return (
    <div className="starters">
      {list.map((s, i) => (
        <motion.button key={s.question} type="button" disabled={busy} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.05 + i * 0.05, duration: 0.3 }} onClick={() => send(s.question, s.docIds)}>
          <span className="starter-picture">{s.picture}</span><span><b>{s.question}</b><span className="muted small">{s.note}</span></span>
        </motion.button>
      ))}
      <motion.button type="button" className="add" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.05 + list.length * 0.05, duration: 0.3 }} onClick={open}>
        <span className="starter-picture"><Icon name="plus" /></span><span><b>{list.length ? "Add a document" : "Add your first document"}</b><span className="muted small">PDF, photo, scan or Word file</span></span>
      </motion.button>
    </div>
  );
}
