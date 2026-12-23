import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { q } from "../api";
import { Menu } from "../overlays";
import type { Doc } from "../types";
import { Icon, Paper } from "../ui";
import { ACCEPT, uploadState, useUploads } from "../uploads";
import { DocumentPicker } from "./DocumentPicker";
import { useAsk, useChat, type Turn } from "./state";

/** Things to start from the + menu that need a document first. */
type Tool = { title: string; button: string; min: number; max: number; fits: (d: Doc) => boolean; done: (docs: Doc[]) => void };
const isText = (d: Doc) => d.kind !== "invoice" && d.kind !== "";

export function Composer({ chatId, box, running, last }: { chatId: string | null; box: RefObject<HTMLTextAreaElement | null>; running?: Turn & { stop: () => void }; last?: string }) {
  const { draftOf, setDraft } = useAsk(), { send } = useChat()!;
  const { text, docIds, uploads } = draftOf(chatId);
  const { items, start } = useUploads();
  const docs = useQuery(q.docs).data ?? [];
  const files = useRef<HTMLInputElement>(null);
  const [tool, setTool] = useState<Tool | null>(null);
  const change = (c: Parameters<typeof setDraft>[1]) => setDraft(chatId, c);

  // The box grows with the text.
  useLayoutEffect(() => { const el = box.current!; el.style.height = "0"; el.style.height = `${Math.min(el.scrollHeight, 200)}px`; }, [text, box]);
  useEffect(() => { box.current?.focus({ preventScroll: true }); }, [chatId, box]);

  const sent = uploads.map((key) => items.find((x) => x.key === key)).filter((x) => !!x).map((it) => ({ it, doc: docs.find((d) => d.id === it.docId) }));
  const reading = sent.filter(({ it, doc }) => uploadState(it, doc, true).state === "busy");
  // Once a file has been read, it counts as a chosen document.
  const read = sent.filter(({ doc, it }) => doc && uploadState(it, doc, true).state === "done");
  useEffect(() => {
    if (read.length) change({ uploads: uploads.filter((k) => !read.some(({ it }) => it.key === k)), docIds: [...new Set([...docIds, ...read.map(({ doc }) => doc!.id)])] });
  });

  const ready = text.trim().length > 1 && !running && !reading.length;
  const submit = () => {
    if (!ready) return;
    send(text.trim(), docIds);
    change({ text: "" });
  };
  const closeTool = useCallback(() => setTool(null), []);
  const about = (d: Doc[]) => d.map((x) => x.id);
  const tools = [
    { text: "Show spending", note: "By vendor, month or product", icon: "chart" as const, onClick: () => send("Show spend by vendor") },
    { text: "What needs my attention?", note: "Fields to check and odd invoices", icon: "bell" as const, onClick: () => send("What needs my attention?") },
    { text: "Find risks in a contract", note: "With what to ask for instead", icon: "shield" as const, onClick: () => setTool({ title: "Find risks in which contract?", button: "Find risks", min: 1, max: 1, fits: (d) => d.kind === "contract", done: (d) => send(`What are the risks in ${d[0].name}?`, about(d)) }) },
    { text: "Compare two documents", note: "Word by word", icon: "compare" as const, onClick: () => setTool({ title: "Compare which two?", button: "Compare", min: 2, max: 2, fits: isText, done: (d) => send(`Compare ${d[0].name} and ${d[1].name}`, about(d)) }) },
    { text: "Summarise a document", note: "In a few lines", icon: "lines" as const, onClick: () => setTool({ title: "Summarise which document?", button: "Summarise", min: 1, max: 1, fits: isText, done: (d) => send(`Summarise ${d[0].name}`, about(d)) }) },
  ];
  return (
    <div className="composer-area">
      <form className="composer" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <AnimatePresence initial={false}>
          {docIds.length + sent.length > 0 && (
            <motion.ul className="chips" aria-label="Looks only in" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}>
              {docIds.map((id) => {
                const d = docs.find((x) => x.id === id);
                return <li key={id}><Paper kind={d?.kind ?? ""} /><span className="clip">{d?.name ?? "Deleted document"}</span><button type="button" className="icon-btn" aria-label={`Don't limit to ${d?.name}`} onClick={() => change({ docIds: docIds.filter((x) => x !== id) })}><Icon name="close" /></button></li>;
              })}
              {sent.map(({ it, doc }) => {
                const s = uploadState(it, doc, true);
                return (
                  <li key={it.key} className={s.state}><span className="ring" style={{ background: `conic-gradient(currentColor ${s.part * 360}deg, transparent 0)` }} /><span className="clip">{it.file.name}</span><span className="small">{s.text}</span>
                    <button type="button" className="icon-btn" aria-label={`Remove ${it.file.name}`} onClick={() => change({ uploads: uploads.filter((k) => k !== it.key) })}><Icon name="close" /></button></li>
                );
              })}
            </motion.ul>
          )}
        </AnimatePresence>
        <textarea ref={box} rows={1} value={text} maxLength={500} placeholder={docIds.length ? "Ask about the chosen documents" : "Ask about your documents"} aria-label="Question"
          onChange={(e) => change({ text: e.target.value })}
          onPaste={(e) => { const got = [...e.clipboardData.files]; if (got.length) { e.preventDefault(); change({ uploads: [...uploads, ...start(got, true)] }); } }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
            if (e.key === "ArrowUp" && !text && last) { e.preventDefault(); change({ text: last }); }
            if (e.key === "Escape" && running) running.stop();
          }} />
        <div className="composer-row">
          <Menu label="Add files or use a tool" className="icon-btn plus" button={<Icon name="plus" />} groups={[
            [{ text: "Upload a file", note: "Read it, then ask about it", icon: "upload", onClick: () => files.current?.click() },
             { text: "Choose documents", note: "Answer only from these", icon: "docs", onClick: () => setTool({ title: "Ask about which documents?", button: "Use these", min: 1, max: 20, fits: () => true, done: (d) => change({ docIds: about(d) }) }) }],
            running ? [] : tools,
          ]} />
          <span className="muted small hint-text">{reading.length ? `Reading ${reading[0].it.file.name}. You can ask as soon as it's done.` : docIds.length ? "Answers come only from the chosen documents." : "Answers come only from your documents."}</span>
          {running
            ? <button type="button" className="send" aria-label="Stop" title="Stop (Esc)" onClick={running.stop}><Icon name="stop" /></button>
            : <button className="send" aria-label="Ask" title="Ask (Enter)" disabled={!ready}><Icon name="send" /></button>}
        </div>
        <input ref={files} type="file" multiple hidden accept={ACCEPT} onChange={(e) => { change({ uploads: [...uploads, ...start([...(e.target.files ?? [])], true)] }); e.target.value = ""; box.current?.focus(); }} />
      </form>
      {tool && <DocumentPicker {...tool} docs={docs.filter((d) => (d.status === "ready" || d.status === "in_review") && tool.fits(d))} onClose={closeTool} />}
    </div>
  );
}
