import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { Link } from "react-router";
import { api, q, useRefresh } from "../api";
import { useAction, useToast } from "../overlays";
import type { Flag } from "../types";
import { Icon, Tag } from "../ui";

/** Odd things about invoices, with the two decisions someone can take. */
export function FlagList({ docId }: { docId?: number }) {
  const { data = [] } = useQuery(q.flags);
  const shown = docId ? data.filter((f) => f.doc_id === docId) : data;
  return <div className="flags"><AnimatePresence initial={false}>{shown.map((f) => <Row key={f.id} f={f} linked={!docId} />)}</AnimatePresence></div>;
}

function Row({ f, linked }: { f: Flag; linked: boolean }) {
  const refresh = useRefresh(), toast = useToast();
  const settle = useAction((status: "fine" | "held") => api(`/flags/${f.id}`, "POST", { status }), async (_, status) => {
    toast(status === "held" ? "Payment on hold" : "Marked as fine");
    await refresh();
  });
  return (
    <motion.div className={`flag ${f.severity}`} exit={{ opacity: 0, x: 40 }} transition={{ duration: 0.2 }}>
      <Icon name="warn" />
      <div><b>{f.kind}{linked && <>: <Link to={`/documents/${f.doc_id}`}>{f.vendor}</Link></>}</b><p className="small">{f.detail}</p></div>
      <div className="row">
        {f.status === "held" && <Tag tone="bad">On hold</Tag>}
        <button className="btn small-btn" disabled={settle.isPending} onClick={() => settle.mutate("fine")}>It's fine</button>
        {f.status === "open" && <button className="btn small-btn danger" disabled={settle.isPending} onClick={() => settle.mutate("held")}><Icon name="pause" />Hold payment</button>}
      </div>
    </motion.div>
  );
}
