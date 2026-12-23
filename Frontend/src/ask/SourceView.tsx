import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { q } from "../api";
import type { Source } from "../types";
import { Choices, Icon, Problem, Skeleton } from "../ui";
import { useChat } from "./state";

const flat = (s: string) => s.replace(/\s+/g, " ").trim();

/** The passage an answer came from, and the page it stands on. */
export function SourceView({ source, onClose }: { source: Source; onClose?: () => void }) {
  const chat = useChat();
  const { data, error } = useQuery(q.doc(source.doc_id));
  const [view, setView] = useState<"page" | "text">("page");
  const [picture, setPicture] = useState<"loading" | "there" | "none">("loading");
  const first = useRef<HTMLElement>(null);
  const shown = picture === "none" ? "text" : view;
  const wanted = flat(source.text);
  const lines = (data?.text.find((p) => p.number === source.page)?.text ?? source.text).split("\n");
  const hit = lines.map((l) => flat(l).length > 2 && wanted.includes(flat(l)));
  const start = hit.indexOf(true);
  useEffect(() => { if (shown === "text") first.current?.scrollIntoView({ block: "center" }); }, [data, shown]);
  return (
    <div className="source-view">
      <header>
        <div><h2>{source.doc}</h2><p className="muted small">Page {source.page}{data && data.text.length > 1 && ` of ${data.text.length}`}</p></div>
        {onClose && <button className="icon-btn" aria-label="Close the source" onClick={onClose}><Icon name="close" /></button>}
      </header>
      <blockquote>{source.text}</blockquote>
      <div className="row between">
        {picture !== "none" ? <Choices label="Show" value={view} onChange={setView} options={[["page", "Page"], ["text", "Text"]]} /> : <span />}
        <span className="row"><button className="btn small-btn" onClick={() => chat?.attach([source.doc_id])}>Ask about it</button><Link className="btn small-btn" to={`/documents/${source.doc_id}`}>Open</Link></span>
      </div>
      {error && <Problem error={error} />}
      {picture !== "none" && <div className={`source-page${shown === "page" ? "" : " away"}`}><img src={`/api/documents/${source.doc_id}/pages/${source.page}`} alt={`Page ${source.page} of ${source.doc}`} onLoad={() => setPicture("there")} onError={() => setPicture("none")} /></div>}
      {shown === "text" && (data
        ? <div className="doc-text">{lines.map((l, i) => <div key={i}>{hit[i] ? <mark ref={i === start ? first : undefined}>{l}</mark> : l || "\u00a0"}</div>)}</div>
        : !error && <Skeleton />)}
    </div>
  );
}
