import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { busy, q, uploadFile } from "./api";
import { duration, fileSize, plural, progress } from "./format";
import type { Doc } from "./types";
import { Icon, Modal, useMe, useToast } from "./ui";

interface Item { key: number; file: File; departments: string[]; restricted: boolean; sent: number; docId?: number; seen?: boolean; error?: string }

const UploadContext = createContext<(files?: File[]) => void>(() => {});
/** Opens the upload window, optionally with files already chosen. */
export const useUpload = () => useContext(UploadContext);

const ACCEPT = ".pdf,.png,.jpg,.jpeg,.docx";
let nextKey = 1;

export function UploadProvider({ children }: { children: ReactNode }) {
  const { can } = useMe();
  const client = useQueryClient();
  const toast = useToast();
  const [items, setItems] = useState<Item[]>([]);
  const [staged, setStaged] = useState<File[] | null>(null);
  const [dragging, setDragging] = useState(false);
  const [hidden, setHidden] = useState(false);
  const chain = useRef(Promise.resolve());
  const allowed = can("upload");
  const open = useCallback((files: File[] = []) => setStaged((old) => [...(old ?? []), ...files]), []);

  const patch = (key: number, change: Partial<Item>) => setItems((all) => all.map((x) => (x.key === key ? { ...x, ...change } : x)));

  function start(files: File[], departments: string[], restricted: boolean) {
    const added = files.map((file) => ({ key: nextKey++, file, departments, restricted, sent: 0 }));
    setItems((old) => [...added, ...old]);
    setHidden(false);
    setStaged(null);
    for (const it of added) {
      // One at a time: the server reads them one by one anyway.
      chain.current = chain.current.then(async () => {
        try {
          const doc = await uploadFile(it.file, departments, restricted, (sent) => patch(it.key, { sent }));
          patch(it.key, { sent: 1 });
          await client.invalidateQueries({ queryKey: q.docs.queryKey });      // so the list knows it before the tray looks it up
          patch(it.key, { docId: doc.id, seen: doc.seen_before });
        } catch (e) {
          patch(it.key, { error: (e as Error).message });
        }
      });
    }
  }

  const docs = useQuery({ ...q.docs, enabled: can("read") });
  const byId = useMemo(() => new Map(docs.data?.map((d) => [d.id, d])), [docs.data]);
  const reading = docs.data?.filter(busy).length ?? 0;
  const wasReading = useRef(0);
  useEffect(() => {
    // The server has finished a document, so everything worked out from it is out of date.
    if (reading < wasReading.current) for (const k of ["overview", "flags", "doc", "traces"]) void client.invalidateQueries({ queryKey: [k] });
    wasReading.current = reading;
  }, [reading, client]);

  const live = items.filter((it) => !it.error && (!it.docId || (byId.has(it.docId) && busy(byId.get(it.docId)!)))).length;
  const wasLive = useRef(0);
  useEffect(() => {
    if (!live && wasLive.current && hidden) toast("Your uploads have been read");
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
    if (!allowed) return;
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files");
    const over = (e: DragEvent) => { if (hasFiles(e)) { e.preventDefault(); setDragging(true); } };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setDragging(false); };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragging(false);
      open([...e.dataTransfer!.files]);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => { window.removeEventListener("dragover", over); window.removeEventListener("dragleave", leave); window.removeEventListener("drop", drop); };
  }, [allowed, open]);

  return (
    <UploadContext value={open}>
      {children}
      <AnimatePresence>
        {dragging && !staged && <motion.div className="drop-cover" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}><Icon name="upload" /><b>Drop to add these files</b></motion.div>}
      </AnimatePresence>
      {staged && <UploadWindow files={staged} setFiles={setStaged} onStart={start} />}
      <Tray items={items} byId={byId} live={live} hidden={hidden} onHide={() => setHidden(true)} onClear={() => setItems([])} />
    </UploadContext>
  );
}

function UploadWindow({ files, setFiles, onStart }: { files: File[]; setFiles: (f: File[] | null) => void; onStart: (f: File[], d: string[], r: boolean) => void }) {
  const { me, can } = useMe();
  const departments = useQuery(q.departments);
  const [shared, setShared] = useState<string[]>([]);
  const [restricted, setRestricted] = useState(false);
  const everyone = shared.includes("Everyone");
  const close = useCallback(() => setFiles(null), [setFiles]);
  const toggle = (name: string) => setShared((s) => (s.includes(name) ? s.filter((x) => x !== name) : [...s, name]));
  const others = (departments.data ?? []).filter((d) => d.name !== me.department && !d.sees_all);
  return (
    <Modal title="Upload documents" onClose={close}>
      <label className="drop-zone">
        <Icon name="upload" />
        <span><b>{files.length ? "Add more files" : "Choose files or drop them here"}</b><span className="muted">PDFs, photos, scans and Word files, up to 25 MB each</span></span>
        <input type="file" multiple accept={ACCEPT} onChange={(e) => { setFiles([...files, ...(e.target.files ?? [])]); e.target.value = ""; }} />
      </label>
      {files.length > 0 && (
        <ul className="staged">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`}><Icon name="docs" /><span className="clip">{f.name}</span><span className="muted small">{fileSize(f.size)}</span>
              <button className="icon-btn" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}><Icon name="close" /></button></li>
          ))}
        </ul>
      )}
      <fieldset>
        <legend>Who else can see them, besides {me.department}?</legend>
        {others.map((d) => <label key={d.id}><input type="checkbox" checked={everyone || shared.includes(d.name)} disabled={everyone} onChange={() => toggle(d.name)} />{d.name}</label>)}
        <label><input type="checkbox" checked={everyone} onChange={() => toggle("Everyone")} />Everyone</label>
      </fieldset>
      {can("restricted") && <label className="check"><input type="checkbox" checked={restricted} onChange={(e) => setRestricted(e.target.checked)} />Restricted: department heads only</label>}
      <div className="row end"><button className="btn primary" disabled={!files.length} onClick={() => onStart(files, everyone ? ["Everyone"] : shared, restricted)}>{files.length ? `Upload ${plural(files.length, "file")}` : "Upload"}</button></div>
    </Modal>
  );
}

/** Stays in the corner while you move between pages. */
function Tray({ items, byId, live, hidden, onHide, onClear }: { items: Item[]; byId: Map<number, Doc>; live: number; hidden: boolean; onHide: () => void; onClear: () => void }) {
  return (
    <AnimatePresence>
      {items.length > 0 && !hidden && (
        <motion.section className="tray" aria-label="Uploads" initial={{ y: 60, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 60, opacity: 0 }} transition={{ type: "spring", stiffness: 380, damping: 34 }}>
          <header><b role="status">{live ? `Reading ${plural(live, "file")}` : "All done"}</b><button className="link" onClick={live ? onHide : onClear}>{live ? "Hide" : "Clear"}</button></header>
          <ul>{items.map((it) => <TrayRow key={it.key} item={it} doc={it.docId ? byId.get(it.docId) : undefined} />)}</ul>
        </motion.section>
      )}
    </AnimatePresence>
  );
}

function TrayRow({ item, doc }: { item: Item; doc?: Doc }) {
  const failed = item.error || (doc?.status === "failed" && doc.error);
  const done = doc && !busy(doc) && !failed;
  const step = doc?.steps.at(-1);
  const text = failed || (item.docId && !doc ? "No longer in your documents" : item.seen && done ? "Uploaded before, so nothing was read again"
    : done ? (doc.status === "in_review" ? "Read. Some fields need checking" : "Ready")
    : doc ? step ? step.title : "Waiting for its turn"
    : item.sent ? item.sent < 1 ? `Sending, ${Math.round(item.sent * 100)}%` : "Sent" : "Waiting to send");
  const part = failed || (item.docId && !doc) ? 1 : doc ? 0.2 + 0.8 * progress(doc) : 0.2 * item.sent;
  return (
    <motion.li layout="position">
      <div className="row"><b className="clip">{item.file.name}</b>{doc && !busy(doc) && <Link to={`/documents/${doc.id}`}>Open</Link>}</div>
      <p className={`small ${failed ? "bad-text" : "muted"}`}>{text}</p>
      <div className={`bar${failed ? " bad" : ""}`}><motion.i initial={{ scaleX: 0 }} animate={{ scaleX: part }} transition={{ duration: 0.5 }} /></div>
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
        <motion.li key={s.title} className={s.state} layout="position" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
          <span className="mark">{s.state === "done" && <Icon name="ok" />}{s.state === "warn" && <Icon name="warn" />}{s.state === "bad" && <Icon name="close" />}</span>
          <div><b>{s.title}</b>{s.note && <p className="muted small">{s.note}</p>}</div>
          {s.ms != null && <span className="muted small">{duration(s.ms)}</span>}
        </motion.li>
      ))}
    </ol>
  );
}
