import { AnimatePresence } from "motion/react";
import { useToast } from "../overlays";
import type { Clause } from "../types";
import { Fold, Icon, Tag } from "../ui";

export const RISK = { high: ["High", "bad"], med: ["Medium", "warn"], low: ["Low", "plain"] } as const;

/** One risky clause. Opened, it says why it matters and what to ask for. */
export function RiskItem({ c, open, quote, onToggle, onSource }: { c: Clause; open: boolean; quote?: boolean; onToggle: () => void; onSource?: () => void }) {
  const toast = useToast();
  const [name, tone] = RISK[c.risk as keyof typeof RISK];
  const copy = async () => {
    try { await navigator.clipboard.writeText(`${c.number ? `Clause ${c.number}, ` : ""}${c.title}: ${c.fix}`); toast("Copied. You can paste it into an email."); } catch { toast("Your browser didn't allow copying"); }
  };
  return (
    <div className="risk">
      <button aria-expanded={open} onClick={onToggle}>
        <span><b>{c.title}</b><span className="muted small">{c.number && `Clause ${c.number}, `}page {c.page}</span></span><Tag tone={tone}>{name}</Tag><Icon name="down" flip={open} />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <Fold>
            <div className="risk-body">
              {quote && <blockquote>{c.text}</blockquote>}
              <p>{c.why}</p>
              <p><b>What to ask for:</b> {c.fix}</p>
              <div className="row wrap"><button className="btn small-btn" onClick={() => void copy()}><Icon name="copy" />Copy this request</button>{onSource && <button className="btn small-btn" onClick={onSource}>See the page</button>}</div>
            </div>
          </Fold>
        )}
      </AnimatePresence>
    </div>
  );
}
