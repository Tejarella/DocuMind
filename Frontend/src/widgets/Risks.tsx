import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { q } from "../api";
import { useChat } from "../ask/state";
import { RISK, RiskItem } from "../components/RiskItem";
import type { Risk } from "../types";
import { Choices, Problem, Skeleton } from "../ui";

/** The risky clauses of a contract: why each matters, and what to ask the other side for. */
export function Risks({ id }: { id: number }) {
  const { showSource } = useChat()!;
  const { data: d, error } = useQuery(q.doc(id));
  const [level, setLevel] = useState<Risk>("");
  const [open, setOpen] = useState<number | null | undefined>(undefined);
  if (error) return error.message.includes("not found") ? <p className="muted">This contract has been deleted since.</p> : <Problem error={error} />;
  if (!d) return <Skeleton rows={3} />;
  const order = ["high", "med", "low"];
  const risky = d.clauses.filter((c) => c.risk).sort((a, b) => order.indexOf(a.risk) - order.indexOf(b.risk));
  const levels = (["high", "med", "low"] as const).filter((r) => d.risks[r]);
  const shown = risky.filter((c) => !level || c.risk === level), now = open === undefined ? shown[0]?.id : open;
  return (
    <section className="widget risks">
      {levels.length > 1 && <div className="controls"><Choices label="Show" value={level} onChange={(v) => { setLevel(v); setOpen(undefined); }} options={[["", `All ${risky.length}`], ...levels.map((r) => [r, `${RISK[r][0]} ${d.risks[r]}`] as [Risk, string])]} /></div>}
      {shown.map((c) => <RiskItem key={c.id} c={c} quote open={now === c.id} onToggle={() => setOpen(now === c.id ? null : c.id)} onSource={() => showSource({ doc_id: d.id, doc: d.name, page: c.page, text: c.text })} />)}
      <p className="muted small widget-foot">Found by fixed rules, which can miss things. A lawyer should still read the contract.</p>
    </section>
  );
}
