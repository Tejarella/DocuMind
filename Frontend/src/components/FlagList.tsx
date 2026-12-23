import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { Link } from "react-router";
import { api, q } from "../api";
import type { Flag } from "../types";
import { Tag, useAction, useMe, useToast } from "../ui";

/** Odd things about invoices, with the two decisions a manager can take. */
export function FlagList({ docId }: { docId?: number }) {
  const { data = [] } = useQuery(q.flags);
  const shown = docId ? data.filter((f) => f.doc_id === docId) : data;
  return <div className="flags"><AnimatePresence initial={false}>{shown.map((f) => <Row key={f.id} f={f} linked={!docId} />)}</AnimatePresence></div>;
}

function Row({ f, linked }: { f: Flag; linked: boolean }) {
  const { can } = useMe();
  const client = useQueryClient();
  const toast = useToast();
  const settle = useAction((status: "fine" | "held") => api(`/flags/${f.id}`, "POST", { status }), async (_, status) => {
    toast(status === "held" ? "Payment on hold" : "Marked as fine");
    await client.invalidateQueries({ predicate: (x) => ["flags", "docs", "overview", "doc"].includes(String(x.queryKey[0])) });
  });
  return (
    <motion.div className={`flag ${f.severity}`} exit={{ opacity: 0, x: 40 }} transition={{ duration: 0.2 }}>
      <div><b>{f.kind}{linked && <>: <Link to={`/documents/${f.doc_id}`}>{f.vendor}</Link></>}</b><p>{f.detail}</p></div>
      <div className="row">
        {f.status === "held" && <Tag tone="bad">On hold</Tag>}
        {can("resolve") && <button className="btn" disabled={settle.isPending} onClick={() => settle.mutate("fine")}>It's fine</button>}
        {can("resolve") && f.status === "open" && <button className="btn primary" disabled={settle.isPending} onClick={() => settle.mutate("held")}>Hold payment</button>}
      </div>
    </motion.div>
  );
}
