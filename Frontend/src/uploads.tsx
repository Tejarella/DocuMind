import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { busy, q, uploadFile, useRefresh } from "./api";
import { describe, duration, plural, progress, stepNow } from "./format";
import { Modal, useToast } from "./overlays";
import { FromPhone } from "./phone";
import type { Doc } from "./types";
import { Icon, Paper, StatusTag } from "./ui";

export interface Upload { key: number; file: File; inChat: boolean; sent: number; docId?: number; seen?: boolean; error?: string }

interface Uploads {
  items: Upload[];
  /** Opens the upload window. */
  open: () => void;
  /** Sends files right away and returns their keys. `inChat`: they are shown in the conversation instead of the corner. */
  start: (files: Iterable<File>, inChat?: boolean) => number[];
  /** Lets one page decide what happens with files that are dropped on it. */
  takeDrops: (take: ((files: File[]) => void) | null) => void;
}
const UploadContext = createContext<Uploads | null>(null);
export const useUploads = () => useContext(UploadContext)!;

export const ACCEPT = ".pdf,.png,.jpg,.jpeg,.heic,.heif,.docx";
const MAX_MB = 25;
let nextKey = 1;

export function UploadProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient(), refresh = useRefresh(), toast = useToast();
  const [items, setItems] = useState<Upload[]>([]);
  const [open, setOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [hidden, setHidden] = useState(false);
  const chain = useRef(Promise.resolve());
  const taker = useRef<((files: File[]) => void) | null>(null);

  const patch = (key: number, change: Partial<Upload>) => setItems((all) => all.map((x) => (x.key === key ? { ...x, ...change } : x)));

  const start = useCallback((files: Iterable<File>, inChat = false) => {
    const added: Upload[] = [...files].map((file) => ({
      key: nextKey++, file, inChat, sent: 0, error: file.size > MAX_MB * 1_048_576 ? `This file is larger than ${MAX_MB} MB.` : undefined,
    }));
    setItems((old) => [...added, ...old]);
    setHidden(false);
    for (const it of added.filter((x) => !x.error)) {
      // One at a time: the server reads them one by one anyway.
      chain.current = chain.current.then(async () => {
        try {
          const doc = await uploadFile(it.file, (sent) => patch(it.key, { sent }));
          await client.invalidateQueries({ queryKey: q.docs.queryKey });      // so the list knows it before anyone looks it up
          patch(it.key, { sent: 1, docId: doc.id, seen: doc.seen_before });
        } catch (e) {
          patch(it.key, { error: (e as Error).message });
        }
      });
    }
    return added.map((x) => x.key);
  }, [client]);

  const docs = useQuery(q.docs);
  const reading = docs.data?.filter(busy).length ?? 0;
  const wasReading = useRef(0);
  useEffect(() => {
    // The server has finished a document, so everything worked out from it is out of date.
    if (reading < wasReading.current) void refresh();
    wasReading.current = reading;
  }, [reading, refresh]);

  const isLive = (it: Upload) => { const d = docs.data?.find((x) => x.id === it.docId); return !it.error && (!it.docId || (!!d && busy(d))); };
  const live = items.filter(isLive).length;
  const wasLive = useRef(0);
  useEffect(() => {
    if (!live && wasLive.current && hidden) toast("Your files have been read");
    wasLive.current = live;
  }, [live, hidden, toast]);

  // Leaving the site now would lose the files that haven't been sent yet, so the browser asks first.
  const unsent = items.some((it) => !it.docId && !it.error);
  useEffect(() => {
    if (!unsent) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsent]);

  // Files can be dropped anywhere in the app.
  useEffect(() => {
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files");
    const over = (e: DragEvent) => { if (hasFiles(e)) { e.preventDefault(); setDragging(true); } };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setDragging(false); };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragging(false);
      const files = [...e.dataTransfer!.files];
      if (taker.current) taker.current(files);
      else start(files);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => { window.removeEventListener("dragover", over); window.removeEventListener("dragleave", leave); window.removeEventListener("drop", drop); };
  }, [start]);

  const value = useMemo<Uploads>(() => ({ items, start, open: () => setOpen(true), takeDrops: (take) => { taker.current = take; } }), [items, start]);
  const close = useCallback(() => setOpen(false), []);
  // The chat shows its own files, so the corner only takes over once you leave it.
  const inChatPage = useLocation().pathname.startsWith("/ask");
  const shown = items.filter((it) => !(it.inChat && inChatPage));
  return (
    <UploadContext value={value}>
      {children}
      <AnimatePresence>
        {dragging && (
          <motion.div className="drop-cover" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <motion.span animate={{ y: [0, -8, 0] }} transition={{ repeat: Infinity, duration: 1.2 }}><Icon name="upload" /></motion.span>
            <b>{taker.current ? "Drop to ask about these files" : "Drop to add these files"}</b>
          </motion.div>
        )}
      </AnimatePresence>
      {open && <UploadWindow items={shown} onClose={close} />}
      <Tray items={open || hidden ? [] : shown} live={shown.filter(isLive).length} onHide={() => setHidden(true)} onClear={() => setItems((all) => all.filter((it) => !shown.includes(it)))} />
    </UploadContext>
  );
}

/** A place to drop or choose files. What happens with them is up to the caller. */
export function DropZone({ onFiles, small }: { onFiles: (files: File[]) => void; small?: boolean }) {
  return (
    <label className={`drop-zone${small ? " small-zone" : ""}`}>
      <span className="drop-icon"><Icon name="upload" /></span>
      <span><b>Choose files or drop them here</b><span className="muted small">PDFs, photos, scans and Word files, up to {MAX_MB} MB each</span></span>
      <input type="file" multiple accept={ACCEPT} aria-label="Choose files" onChange={(e) => { onFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
    </label>
  );
}

function UploadWindow({ items, onClose }: { items: Upload[]; onClose: () => void }) {
  const { start } = useUploads();
  return (
    <Modal title="Add documents" onClose={onClose}>
      <DropZone onFiles={(files) => start(files)} />
      <FromPhone />
      {items.length > 0
        ? <><UploadList items={items} onOpen={onClose} /><p className="muted small">You can close this window. The reading goes on by itself.</p></>
        : <p className="muted small after-zone">DocuMind reads each file on this computer, finds out what it is and checks it for you.</p>}
    </Modal>
  );
}

/** Stays in the corner while you move between pages. */
function Tray({ items, live, onHide, onClear }: { items: Upload[]; live: number; onHide: () => void; onClear: () => void }) {
  return (
    <AnimatePresence>
      {items.length > 0 && (
        <motion.section className="tray" aria-label="Uploads" initial={{ y: 60, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 60, opacity: 0 }} transition={{ type: "spring", stiffness: 380, damping: 34 }}>
          <header><b role="status">{live ? `Reading ${plural(live, "file")}` : "All done"}</b><button className="link" onClick={live ? onHide : onClear}>{live ? "Hide" : "Clear"}</button></header>
          <UploadList items={items} brief />
        </motion.section>
      )}
    </AnimatePresence>
  );
}

export function UploadList({ items, brief, onOpen, actions }: { items: Upload[]; brief?: boolean; onOpen?: () => void; actions?: (d: Doc) => ReactNode }) {
  return <ul className={`uploads${brief ? " brief" : ""}`}>{items.map((it) => <UploadRow key={it.key} item={it} brief={brief} onOpen={onOpen} actions={actions} />)}</ul>;
}

/** What can be said about an upload right now, and how far along it is (0 to 1). */
export function uploadState(it: Upload, doc: Doc | undefined, loaded: boolean): { text: string; part: number; state: "busy" | "done" | "bad" } {
  if (it.error) return { text: it.error, part: 1, state: "bad" };
  if (!it.docId) return { text: it.sent === 0 ? "Waiting to send" : it.sent < 1 ? `Sending, ${Math.round(it.sent * 100)}%` : "Sent", part: 0.2 * it.sent, state: "busy" };
  if (!doc) return loaded ? { text: "No longer in your documents", part: 1, state: "bad" } : { text: "Sent", part: 0.2, state: "busy" };
  if (doc.status === "failed") return { text: doc.error, part: 1, state: "bad" };
  if (busy(doc)) return { text: describe(doc), part: 0.2 + 0.8 * progress(doc), state: "busy" };
  return { text: it.seen ? `Added before. ${describe(doc)}` : describe(doc), part: 1, state: "done" };
}

function UploadRow({ item, brief, onOpen, actions }: { item: Upload; brief?: boolean; onOpen?: () => void; actions?: (d: Doc) => ReactNode }) {
  const docs = useQuery(q.docs);
  const doc = docs.data?.find((d) => d.id === item.docId);
  const { text, part, state } = uploadState(item, doc, !!docs.data);
  const done = state === "done" && doc;
  return (
    <motion.li layout="position" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
      <span className={`upload-paper${state === "busy" && item.docId ? " reading" : ""}`}>
        <Paper kind={doc?.kind ?? ""} />
        {state !== "busy" && (
          <motion.span className={`badge ${state === "bad" ? "bad" : doc?.status === "in_review" ? "warn" : ""}`} initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 500, damping: 22 }}>
            <Icon name={state === "bad" ? "close" : doc?.status === "in_review" ? "warn" : "ok"} />
          </motion.span>
        )}
      </span>
      <div className="upload-text">
        <div className="row"><b className="clip">{done ? doc.name : item.file.name}</b>{done && !brief && <StatusTag doc={doc} />}</div>
        <p className={`small ${state === "bad" ? "bad-text" : "muted"}`}>{text}</p>
        {state !== "done" && <div className={`bar${state === "bad" ? " bad" : ""}`}><motion.i initial={{ scaleX: 0 }} animate={{ scaleX: part }} transition={{ duration: 0.5 }} /></div>}
        {!brief && doc && busy(doc) && doc.steps.length > 0 && <Steps doc={doc} />}
        {done && !brief && <div className="row upload-actions"><Link className="btn small-btn" to={`/documents/${doc.id}`} onClick={onOpen}>Open</Link>{actions ? actions(doc) : <Link className="btn small-btn" to={`/ask?doc=${doc.id}`} onClick={onOpen}>Ask about it</Link>}</div>}
      </div>
      {done && brief && <Link to={`/documents/${doc.id}`}>Open</Link>}
    </motion.li>
  );
}

const PLAN = ["Read text", "Masked personal data", "Identified type"];
/** The steps the server has reported so far. Nothing here is guessed or timed. */
export function Steps({ doc }: { doc: Doc }) {
  const steps = [...doc.steps, ...PLAN.slice(doc.steps.length).map((title) => ({ title, state: "wait", note: "", guard: false, ms: undefined }))];
  return (
    <ol className="steps">
      {steps.map((s) => (
        <motion.li key={s.title} className={s.state} layout="position" initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }}>
          <span className="mark">
            {s.state !== "run" && s.state !== "wait" && (
              <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 520, damping: 24 }}>
                <Icon name={s.state === "done" ? "ok" : s.state === "warn" ? "warn" : "close"} />
              </motion.span>
            )}
          </span>
          <div><b>{s.state === "run" ? stepNow(s.title) : s.title}</b>{s.note && <p className="muted small">{s.note}</p>}</div>
          {s.ms != null && <span className="muted small">{duration(s.ms)}</span>}
        </motion.li>
      ))}
    </ol>
  );
}
