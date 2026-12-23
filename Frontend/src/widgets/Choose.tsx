import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { q } from "../api";
import { useChat } from "../ask/state";
import { describe } from "../format";
import type { Doc } from "../types";
import { Icon, Paper, Skeleton } from "../ui";

/** "Which one do you mean?" */
export function Choose({ options }: { options: { doc_id: number; question: string }[] }) {
  const { send, busy } = useChat()!;
  const { data } = useQuery(q.docs);
  if (!data) return <Skeleton rows={2} />;
  return (
    <ul className="widget picker">
      {options.map((o) => {
        const d = data.find((x) => x.id === o.doc_id);
        return d && (
          <li key={o.doc_id}><button disabled={busy} onClick={() => send(o.question, [o.doc_id])}>
            <Paper kind={d.kind} /><span><b>{d.name}</b><span className="muted small">{describe(d)}</span></span><Icon name="right" />
          </button></li>
        );
      })}
    </ul>
  );
}

export function ChooseTwo({ ids }: { ids: number[] }) {
  const { send, busy } = useChat()!;
  const { data } = useQuery(q.docs);
  const [picked, setPicked] = useState<number[]>([]);
  if (!data) return <Skeleton rows={2} />;
  const docs = ids.map((id) => data.find((d) => d.id === id)).filter((d): d is Doc => !!d);
  const toggle = (id: number) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p.slice(p.length > 1 ? 1 : 0), id]));
  const names = picked.map((id) => docs.find((d) => d.id === id)!.name);
  return (
    <section className="widget">
      <ul className="picker">
        {docs.map((d) => (
          <li key={d.id}><button aria-pressed={picked.includes(d.id)} onClick={() => toggle(d.id)}>
            <Paper kind={d.kind} /><span><b>{d.name}</b><span className="muted small">{describe(d)}</span></span><span className="tick">{picked.includes(d.id) && <Icon name="ok" />}</span>
          </button></li>
        ))}
      </ul>
      <div className="row end widget-foot"><button className="btn primary" disabled={picked.length < 2 || busy} onClick={() => send(`Compare ${names[0]} and ${names[1]}`, picked)}>Compare these two</button></div>
    </section>
  );
}
