import { useMutation } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { api, SIGNED_OUT } from "./api";
import { statusOf, type Tone } from "./format";
import type { Doc, Me, Permission } from "./types";

/* ---------- icons ---------- */
const PATHS = {
  home: "M4 11l8-7 8 7v9h-5v-6H9v6H4z", docs: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6", ask: "M4 5h16v11H10l-5 4v-4H4z",
  inbox: "M4 13l3-8h10l3 8v6H4zM4 13h5l1 2h4l1-2h5", history: "M4 12a8 8 0 1 0 3-6.2M4 4v4h4M12 8v4l3 2",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4", upload: "M12 16V5M7 9l5-5 5 5M5 20h14",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l4 4", ok: "M5 12l5 5 9-10", warn: "M12 4l9 16H3zM12 10v4M12 17v.1",
  close: "M6 6l12 12M18 6L6 18", grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z", list: "M4 6h16M4 12h16M4 18h16",
  back: "M19 12H5M11 6l-6 6 6 6", down: "M6 9l6 6 6-6",
};
export type IconName = keyof typeof PATHS;
export const Icon = ({ name }: { name: IconName }) => (
  <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[name]} /></svg>
);

/* ---------- who is signed in ---------- */
export const MeContext = createContext<Me | null>(null);
export function useMe() {
  const me = useContext(MeContext);
  if (!me) throw new Error("useMe needs a signed-in user");
  return { me, can: (p: Permission) => me.can.includes(p) };
}

/* ---------- short messages at the bottom ---------- */
const ToastContext = createContext<(text: string) => void>(() => {});
export const useToast = () => useContext(ToastContext);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const show = useCallback((text: string) => setToast({ id: Date.now(), text }), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);
  return (
    <ToastContext value={show}>
      {children}
      <div className="toast-area" role="status">
        <AnimatePresence>
          {toast && <motion.div key={toast.id} className="toast" initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 12 }}>{toast.text}</motion.div>}
        </AnimatePresence>
      </div>
    </ToastContext>
  );
}

/** A change on the server. Errors appear as a message at the bottom, unless the caller shows them itself (`ownError`). */
export function useAction<V = void, R = unknown>(run: (v: V) => Promise<R>, done?: (r: R, v: V) => unknown, ownError = false) {
  const toast = useToast();
  return useMutation<R, Error, V>({ mutationFn: run, onSuccess: (r, v) => done?.(r, v), onError: (e) => { if (!ownError) toast(e.message); } });
}
export const ErrorText = ({ error }: { error: Error | null }) => error && <p className="bad-text error-text" role="alert">{error.message}</p>;

export const useSignOut = () => useAction(() => api("/logout", "POST"), () => window.dispatchEvent(new Event(SIGNED_OUT)));

/* ---------- windows ---------- */
/** Uses the browser's own <dialog>: it keeps the keyboard inside, closes on Esc and returns focus afterwards. */
export function Modal({ title, onClose, side, children }: { title: string; onClose: () => void; side?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [closing, setClosing] = useState(false);
  useLayoutEffect(() => {
    const d = ref.current!;
    d.showModal();
    // The browser would pick the Close button, where a typed space closes the window.
    d.querySelector<HTMLElement>("[data-first]")?.focus();
    return () => d.close();          // gives the keyboard back to whatever opened it
  }, []);
  useEffect(() => {
    if (!closing) return;
    const t = setTimeout(onClose, 180);
    return () => clearTimeout(t);
  }, [closing, onClose]);
  return (
    <dialog ref={ref} className={`${side ? "side-panel" : "window"}${closing ? " closing" : ""}`} aria-label={title}
      onCancel={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); setClosing(true); } }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) setClosing(true); }}>
      <div className="window-body">
        <header><h2>{title}</h2><button className="icon-btn" aria-label="Close" onClick={() => setClosing(true)}><Icon name="close" /></button></header>
        {children}
      </div>
    </dialog>
  );
}

export function Confirm({ title, text, button, busy, error, onYes, onClose }: { title: string; text: string; button: string; busy: boolean; error: Error | null; onYes: () => void; onClose: () => void }) {
  return (
    <Modal title={title} onClose={onClose}>
      <p className="muted">{text}</p>
      <ErrorText error={error} />
      <div className="row end"><button className="btn" onClick={onClose}>Cancel</button><button className="btn danger-fill" disabled={busy} onClick={onYes}>{button}</button></div>
    </Modal>
  );
}

/* ---------- small pieces ---------- */
export function Page({ title, note, actions, children }: { title: ReactNode; note?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  useEffect(() => { if (typeof title === "string") document.title = `${title} · DocuMind`; }, [title]);
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22 }}>
      <div className="page-head"><div><h1>{title}</h1>{note && <p>{note}</p>}</div>{actions && <div className="row">{actions}</div>}</div>
      {children}
    </motion.div>
  );
}
export const Tag = ({ tone = "plain", children }: { tone?: Tone; children: ReactNode }) => <span className={`tag ${tone}`}>{children}</span>;
export function StatusTag({ doc }: { doc: Doc }) {
  const [text, tone] = statusOf(doc);
  return <Tag tone={tone}>{text}</Tag>;
}
export const Paper = ({ kind }: { kind: string }) => <span className={`paper ${kind}`} aria-hidden="true"><i /><i /><i /><i /><i /></span>;
export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => <div className="empty"><b>{title}</b>{children && <div className="muted">{children}</div>}</div>;
export const Skeleton = ({ rows = 4 }: { rows?: number }) => (
  <div className="card" role="status" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <div className="skeleton" key={i}><i /><span /></div>)}</div>
);
export const Problem = ({ error, retry }: { error: Error; retry?: () => void }) => (
  <div className="notice bad" role="alert"><span>{error.message}</span>{retry && <button className="btn" onClick={retry}>Try again</button>}</div>
);
export function Choices<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="choices" role="group" aria-label={label}>
      {options.map(([v, text]) => <button key={v} aria-pressed={v === value} onClick={() => onChange(v)}>{text}</button>)}
    </div>
  );
}
export const Switch = ({ label, on, onChange, disabled }: { label: string; on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) => (
  <button type="button" className="switch" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} />
);
