import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../api";
import { m } from "../more";
import { useAction } from "../overlays";
import { Icon } from "../ui";

/** Your own words on a document, to find it again. */
export function TagEditor({ docId }: { docId: number }) {
  const client = useQueryClient();
  const names = useQuery(m.tagsOf(docId)).data, known = useQuery(m.tags).data ?? [];
  const [adding, setAdding] = useState(false);
  const save = useAction((tags: string[]) => api<string[]>(`/documents/${docId}/tags`, "PUT", { tags }), (tags) => {
    client.setQueryData(m.tagsOf(docId).queryKey, tags);
    void client.invalidateQueries({ queryKey: m.tags.queryKey, exact: true });
    void client.invalidateQueries({ queryKey: ["library"] });
  });
  if (!names) return null;
  const add = (text: string) => { setAdding(false); if (text.trim()) save.mutate([...names, text]); };
  return (
    <div className="tag-editor">
      {names.map((n) => <span className="tag" key={n}>{n}<button aria-label={`Remove the tag ${n}`} title="Remove" onClick={() => save.mutate(names.filter((x) => x !== n))}><Icon name="close" /></button></span>)}
      {adding ? <>
        <input className="input" autoFocus maxLength={30} list="known-tags" aria-label="New tag" onBlur={(e) => add(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.currentTarget.value = ""; e.currentTarget.blur(); } }} />
        <datalist id="known-tags">{known.filter((t) => !names.includes(t.name)).map((t) => <option key={t.name} value={t.name} />)}</datalist>
      </> : <button className="link small" onClick={() => setAdding(true)}>{names.length ? "Add" : "Add a tag"}</button>}
    </div>
  );
}
