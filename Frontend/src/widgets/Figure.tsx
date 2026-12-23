import { useQuery } from "@tanstack/react-query";
import { animate, AnimatePresence } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { q } from "../api";
import { count, plural, rupees } from "../format";
import { isStill } from "../prefs";
import type { Doc, Unit } from "../types";
import { Fold } from "../ui";
import { InvoiceTable } from "./Invoices";

/** One number, and the invoices it was added up from. */
export function Figure({ label, value, unit, ids }: { label: string; value: number; unit: Unit; ids: number[] }) {
  const docs = useQuery(q.docs).data ?? [];
  const [open, setOpen] = useState(false);
  const used = ids.map((id) => docs.find((d) => d.id === id)).filter((d): d is Doc => !!d);
  return (
    <section className="widget figure" aria-label={label}>
      <p className="muted">{label}</p>
      <p className="figure-value"><CountUp value={value} write={unit === "money" ? rupees : count} /></p>
      {used.length > 0 && <button className="link small" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"} the {plural(used.length, "invoice")} behind it</button>}
      <AnimatePresence initial={false}>{open && <Fold><InvoiceTable docs={used} /></Fold>}</AnimatePresence>
    </section>
  );
}

/** Counts up to the number the first time it is seen. */
export function CountUp({ value, write }: { value: number; write: (n: number) => string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (isStill() || !value) return;
    const run = animate(0, value, { duration: 0.8, ease: [0.2, 0.8, 0.2, 1], onUpdate: (n) => { if (ref.current) ref.current.textContent = write(n === value ? value : Math.round(n)); } });
    return () => { run.stop(); if (ref.current) ref.current.textContent = write(value); };
  }, [value, write]);
  return <span ref={ref}>{write(value)}</span>;
}
