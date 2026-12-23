import { useState } from "react";
import { useChat } from "../ask/state";
import type { Doc } from "../types";
import { DropZone, UploadList, useUploads } from "../uploads";

/** What to ask about a document that has just been read. */
function questions(d: Doc): [string, string][] {
  if (d.status === "in_review") return [["Check its fields", "What needs my attention?"]];
  if (d.kind === "invoice") return [...(d.invoice_no ? [["Show it", `Show ${d.invoice_no}`] as [string, string]] : []), ...(d.vendor ? [["All spend with this vendor", `Total spend with ${d.vendor}`] as [string, string]] : [])];
  return [...(d.kind === "contract" ? [["Find the risks", `What are the risks in ${d.name}?`] as [string, string]] : []), ["Summarise it", `Summarise ${d.name}`]];
}

export function UploadWidget() {
  const { items, start } = useUploads(), { send, busy } = useChat()!;
  const [keys, setKeys] = useState<number[]>([]);
  const mine = items.filter((x) => keys.includes(x.key));
  return (
    <section className="widget upload-widget">
      <DropZone small={mine.length > 0} onFiles={(files) => setKeys((k) => [...start(files, true), ...k])} />
      {mine.length > 0 && <UploadList items={mine} actions={(d) => questions(d).map(([text, question]) => (
        // Spend is worked out from all invoices, so only the other questions are limited to this file.
        <button key={text} className="btn small-btn" disabled={busy} onClick={() => send(question, question.startsWith("Summarise") || question.startsWith("What are") ? [d.id] : [])}>{text}</button>
      ))} />}
    </section>
  );
}
