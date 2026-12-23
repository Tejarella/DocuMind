import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { q } from "../api";
import { useChat } from "../ask/state";
import { describe } from "../format";
import type { Doc } from "../types";
import { Skeleton, StatusTag, Thumb } from "../ui";

const FEW = 6;

export function DocumentCards({ ids, title }: { ids: number[]; title?: string }) {
  const chat = useChat();
  const { data } = useQuery(q.docs);
  const [all, setAll] = useState(false);
  if (!data) return <Skeleton rows={2} />;
  const docs = ids.map((id) => data.find((d) => d.id === id)).filter((d): d is Doc => !!d);
  if (!docs.length) return <p className="muted">{ids.length === 1 ? "This document has" : "These documents have"} been deleted since.</p>;
  return (
    <section className="document-cards" aria-label={title ?? "Documents"}>
      {title && <h3>{title}</h3>}
      <ul>
        {(all ? docs : docs.slice(0, FEW)).map((d) => (
          <li key={d.id} className="widget">
            <Thumb doc={d} />
            <div>
              <Link to={`/documents/${d.id}`}><b>{d.name}</b></Link><p className="muted small">{describe(d)}</p>
              <div className="row wrap"><StatusTag doc={d} /><button className="link small" onClick={() => chat?.attach([d.id])}>Ask about it</button></div>
            </div>
          </li>
        ))}
      </ul>
      {docs.length > FEW && <button className="link small" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${docs.length}`}</button>}
    </section>
  );
}
