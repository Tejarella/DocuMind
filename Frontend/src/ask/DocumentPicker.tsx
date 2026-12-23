import { useState } from "react";
import { describe } from "../format";
import { Modal } from "../overlays";
import type { Doc } from "../types";
import { Empty, Icon, Paper } from "../ui";

/** Choose between `min` and `max` documents. */
export function DocumentPicker({ title, button, min, max, docs, done, onClose }: {
  title: string; button: string; min: number; max: number; docs: Doc[]; done: (docs: Doc[]) => void; onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<number[]>([]);
  const shown = docs.filter((d) => `${d.name} ${d.filename}`.toLowerCase().includes(text.trim().toLowerCase()));
  const finish = (ids: number[]) => { onClose(); done(ids.map((id) => docs.find((d) => d.id === id)!)); };
  const toggle = (id: number) => {
    if (max === 1) return finish([id]);                            // nothing more to choose
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p.slice(p.length >= max ? 1 : 0), id]));
  };
  return (
    <Modal title={title} onClose={onClose}>
      {docs.length > 5 && <input data-first className="input" type="search" placeholder="Filter by name" aria-label="Filter by name" value={text} onChange={(e) => setText(e.target.value)} />}
      <ul className="picker">
        {shown.map((d) => (
          <li key={d.id}>
            <button type="button" aria-pressed={picked.includes(d.id)} onClick={() => toggle(d.id)}>
              <Paper kind={d.kind} /><span><b>{d.name}</b><span className="muted small">{describe(d)}</span></span>
              {max > 1 ? <span className="tick">{picked.includes(d.id) && <Icon name="ok" />}</span> : <Icon name="right" />}
            </button>
          </li>
        ))}
      </ul>
      {!shown.length && <Empty title={docs.length ? "No document has this name" : "There are no documents of this kind yet"} />}
      {max > 1 && <div className="row end"><button className="btn primary" disabled={picked.length < min} onClick={() => finish(picked)}>{button}{picked.length > 1 && max > 2 ? ` (${picked.length})` : ""}</button></div>}
    </Modal>
  );
}
