import { useRef, useState } from "react";
import { isStill } from "../prefs";
import type { Clause } from "../types";
import { Empty } from "../ui";
import { RiskItem } from "./RiskItem";

/** The risky clauses on one side, the whole contract on the other. Opening a risk shows its place in the text. */
export function ContractView({ clauses }: { clauses: Clause[] }) {
  const order = ["high", "med", "low"];
  const risky = clauses.filter((c) => c.risk).sort((a, b) => order.indexOf(a.risk) - order.indexOf(b.risk));
  const [open, setOpen] = useState<number | null>(risky[0]?.id ?? null);
  const text = useRef<HTMLDivElement>(null);
  const show = (id: number) => {
    if (open === id) return setOpen(null);
    setOpen(id);
    const clause = text.current?.querySelector(`[data-clause="${id}"]`);
    clause?.scrollIntoView({ behavior: isStill() ? "auto" : "smooth", block: "center" });
    if (!isStill()) clause?.animate([{ opacity: 1 }, { opacity: 0.35 }, { opacity: 1 }], { duration: 500, delay: 250 });
  };
  return (
    <div className="contract-view">
      <div>
        <h2>Risky clauses</h2>
        <p className="muted small">Found by fixed rules, which can miss things. A lawyer should still read the contract.</p>
        <div className="card">
          {risky.map((c) => <RiskItem key={c.id} c={c} open={open === c.id} onToggle={() => show(c.id)} />)}
          {!risky.length && <Empty icon="ok" title="No risky clauses found" />}
        </div>
      </div>
      <div className="card contract-text" ref={text}>
        {clauses.map((c) => (
          <p key={c.id} data-clause={c.id} className={`clause ${c.risk}${open === c.id ? " open" : ""}`}>
            <span className="muted">{c.number}</span><span><mark onClick={c.risk ? () => setOpen(c.id) : undefined}>{c.text}</mark></span>
          </p>
        ))}
      </div>
    </div>
  );
}
