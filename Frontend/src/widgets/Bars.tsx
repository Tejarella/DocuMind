import { motion } from "motion/react";
import { useState, type ReactNode } from "react";
import { amount, monthText, plural, short, ticks } from "../format";
import { Hint } from "../overlays";
import type { Point, Unit } from "../types";

interface BarsProps { points: Point[]; unit: Unit; hint?: string; onPick?: (label: string) => void }
const GROW = { duration: 0.55, ease: [0.2, 0.8, 0.2, 1] } as const;

/** One place on a chart. Pointing at it or reaching it with the keyboard shows the details, a click picks it. */
function Spot({ p, name, unit, total, hint, className, onPick, children }: { p: Point; name: string; unit: Unit; total: number; hint?: string; className: string; onPick?: (label: string) => void; children: ReactNode }) {
  const [at, setAt] = useState<DOMRect | null>(null);
  const show = (el: Element) => setAt((el.querySelector("[data-bar]") ?? el).getBoundingClientRect());
  const events = {
    onPointerEnter: (e: React.PointerEvent) => show(e.currentTarget), onPointerLeave: () => setAt(null),
    onFocus: (e: React.FocusEvent) => { if (e.currentTarget.matches(":focus-visible")) show(e.currentTarget); }, onBlur: () => setAt(null),
  };
  const label = `${name}: ${amount(p.value, unit)}, ${plural(p.invoices, "invoice")}`;
  return (
    <>
      {onPick && p.invoices > 0
        ? <button type="button" className={className} aria-label={label} onClick={() => { setAt(null); onPick(p.label); }} {...events}>{children}</button>
        : <div className={className} role="img" aria-label={label} tabIndex={0} {...events}>{children}</div>}
      {at && (
        <Hint at={at}>
          <b className="hint-value">{amount(p.value, unit)}</b><p>{name}</p>
          <p className="muted small">{unit !== "invoices" && plural(p.invoices, "invoice")}{total > 0 && p.value > 0 && `${unit !== "invoices" ? ", " : ""}${Math.round((p.value / total) * 100)}% of the total`}</p>
          {onPick && p.invoices > 0 && hint && <p className="small hint-more">{hint}</p>}
        </Hint>
      )}
    </>
  );
}

/** Lying bars, one for each name. The value stands at the end of the bar. */
export function NameBars({ points, unit, hint, onPick }: BarsProps) {
  const top = Math.max(...points.map((p) => p.value), 0) || 1, total = points.reduce((n, p) => n + p.value, 0);
  return (
    <div className="name-bars">
      {points.map((p, i) => (
        <Spot key={p.label} p={p} name={p.label} unit={unit} total={total} hint={hint} className="name-bar" onPick={onPick}>
          <span className="clip">{p.label}</span>
          <span className="track">
            <motion.i data-bar style={{ width: `calc((100% - 110px) * ${Math.max(0, p.value) / top})` }} initial={{ scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ ...GROW, delay: i * 0.04 }} />
            <span>{unit === "money" ? amount(p.value, unit) : p.value.toLocaleString("en-IN")}</span>
          </span>
        </Spot>
      ))}
    </div>
  );
}

/** Standing bars, one for each month in order of time. Only the highest one has its value written on it. */
export function MonthBars({ points, unit, hint, onPick }: BarsProps) {
  const top = Math.max(...points.map((p) => p.value), 0), lines = ticks(top || 1, unit !== "money"), ceiling = lines.at(-1)!;
  const total = points.reduce((n, p) => n + p.value, 0), highest = points.findIndex((p) => p.value === top);
  const every = Math.ceil(points.length / 12), columns = { gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))` };
  return (
    <div className="month-bars">
      <div className="axis" aria-hidden="true">{lines.map((n) => <span key={n} style={{ bottom: `${(n / ceiling) * 100}%` }}>{short(n, unit, ceiling)}</span>)}</div>
      <div className="plot">
        {lines.map((n) => <hr key={n} style={{ bottom: `${(n / ceiling) * 100}%` }} />)}
        <div className="columns" style={columns}>
          {points.map((p, i) => {
            const part = `${(Math.max(0, p.value) / ceiling) * 100}%`;
            return (
              <Spot key={p.label} p={p} name={monthText(p.label)} unit={unit} total={total} hint={hint} className="column" onPick={onPick}>
                <motion.i data-bar style={{ height: part }} initial={{ scaleY: 0 }} animate={{ scaleY: 1 }} transition={{ ...GROW, delay: i * 0.03 }} />
                {i === highest && top > 0 && <span style={{ bottom: part }}>{amount(p.value, unit)}</span>}
              </Spot>
            );
          })}
        </div>
      </div>
      <div className="month-names" style={columns} aria-hidden="true">
        {points.map((p, i) => <span key={p.label}>{i % every === 0 && <>{monthText(p.label, "short")}{(i === 0 || p.label.endsWith("-01")) && <b>{p.label.slice(0, 4)}</b>}</>}</span>)}
      </div>
    </div>
  );
}
