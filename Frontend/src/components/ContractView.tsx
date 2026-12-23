import { AnimatePresence, motion } from "motion/react";
import { useRef, useState } from "react";
import { usePrefs } from "../prefs";
import type { Clause } from "../types";
import { Empty, Tag } from "../ui";

const RISK = { high: ["High", "bad"], med: ["Medium", "warn"], low: ["Low", "plain"] } as const;

export function ContractView({ clauses }: { clauses: Clause[] }) {
  const { reduceMotion } = usePrefs();
  const order = ["high", "med", "low"];
  const risky = clauses.filter((c) => c.risk).sort((a, b) => order.indexOf(a.risk) - order.indexOf(b.risk));
  const [open, setOpen] = useState<number | null>(risky[0]?.id ?? null);
  const text = useRef<HTMLDivElement>(null);
  const show = (id: number) => {
    setOpen(id);
    const still = reduceMotion || matchMedia("(prefers-reduced-motion: reduce)").matches;
    const clause = text.current?.querySelector(`[data-clause="${id}"]`);
    clause?.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "center" });
    if (!still) clause?.animate([{ opacity: 1 }, { opacity: 0.35 }, { opacity: 1 }], { duration: 500, delay: 250 });
  };
  return (
    <div className="contract-view">
      <div>
        <h2>Risky clauses</h2>
        <p className="muted small">Found by fixed rules, which can miss things. A lawyer should still read the contract.</p>
        <div className="card">
          {risky.map((c) => {
            const [name, tone] = RISK[c.risk as keyof typeof RISK];
            return (
              <div key={c.id} className="risk">
                <button aria-expanded={open === c.id} onClick={() => show(c.id)}><span><b>{c.title}</b><span className="muted small">{c.number && `Clause ${c.number}, `}page {c.page}</span></span><Tag tone={tone}>{name}</Tag></button>
                <AnimatePresence initial={false}>
                  {open === c.id && <motion.div className="reveal" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}><p>{c.why}</p><p><b>What to ask for:</b> {c.fix}</p></motion.div>}
                </AnimatePresence>
              </div>
            );
          })}
          {!risky.length && <Empty title="No risky clauses found" />}
        </div>
      </div>
      <div className="card contract-text" ref={text}>
        {clauses.map((c) => <p key={c.id} data-clause={c.id} className={`clause ${c.risk}${open === c.id ? " open" : ""}`}><span className="muted">{c.number}</span><span><mark onClick={c.risk ? () => setOpen(c.id) : undefined}>{c.text}</mark></span></p>)}
      </div>
    </div>
  );
}
