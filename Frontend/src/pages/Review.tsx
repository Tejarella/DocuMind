import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { q } from "../api";
import { FlagList } from "../components/FlagList";
import { reasonFor } from "../format";
import type { Doc } from "../types";
import { Empty, Page, Paper, Problem, Skeleton, StatusTag, useMe } from "../ui";

export function Review() {
  const { can } = useMe();
  const docs = useQuery(q.docs);
  const flags = useQuery({ ...q.flags, enabled: can("flags") });
  const check = can("review") ? (docs.data ?? []).filter((d) => d.status === "in_review") : [];
  const risky = (docs.data ?? []).filter((d) => d.kind === "contract" && d.status === "ready" && !d.superseded && d.high_risk > 0);
  const odd = flags.data?.length ?? 0;
  const loading = docs.isPending || (can("flags") && flags.isPending);
  const error = docs.error ?? flags.error;
  return (
    <Page title="To review" note="Doubtful fields, unusual invoices and risky clauses.">
      {error ? <Problem error={error} retry={() => { void docs.refetch(); void flags.refetch(); }} /> : loading ? <Skeleton /> : <>
        {check.length > 0 && <Section title="Fields to check" note="Your corrections are saved to improve reading later."><Rows docs={check} suffix="?review" /></Section>}
        {odd > 0 && <Section title="Unusual invoices" note="These don't fit the usual pattern for the vendor."><FlagList /></Section>}
        {risky.length > 0 && <Section title="Contracts with high risks" note="They stay here until a newer version replaces them."><Rows docs={risky} /></Section>}
        {!check.length && !odd && !risky.length && <Empty title="Nothing left to review">New items appear here as documents are read.</Empty>}
      </>}
    </Page>
  );
}
const Section = ({ title, note, children }: { title: string; note: string; children: ReactNode }) => <section className="block"><h2>{title}</h2><p className="muted">{note}</p>{children}</section>;
const Rows = ({ docs, suffix = "" }: { docs: Doc[]; suffix?: string }) => (
  <div className="card"><AnimatePresence initial={false}>
    {docs.map((d) => <motion.div key={d.id} exit={{ opacity: 0, x: 40 }}><Link className="item" to={`/documents/${d.id}${suffix}`}><Paper kind={d.kind} /><div><b>{d.name}</b><p className="muted">{reasonFor(d)}</p></div><StatusTag doc={d} /></Link></motion.div>)}
  </AnimatePresence></div>
);
