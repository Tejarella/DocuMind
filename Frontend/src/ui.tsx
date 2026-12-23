import { motion } from "motion/react";
import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { statusOf, type Tone } from "./format";
import type { Doc } from "./types";

/* ---------- icons ---------- */
const PATHS = {
  home: "M4 11l8-7 8 7v9h-5v-6H9v6H4z",
  docs: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6",
  ask: "M4 5h16v11H10l-5 4v-4H4z",
  inbox: "M4 13l3-8h10l3 8v6H4zM4 13h5l1 2h4l1-2h5",
  history: "M4 12a8 8 0 1 0 3-6.2M4 4v4h4M12 8v4l3 2",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
  upload: "M12 16V5M7 9l5-5 5 5M5 20h14",
  download: "M12 4v11M7 10l5 5 5-5M5 20h14",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l4 4",
  ok: "M5 12l5 5 9-10",
  warn: "M12 4l9 16H3zM12 10v4M12 17v.1",
  close: "M6 6l12 12M18 6L6 18",
  grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  list: "M4 6h16M4 12h16M4 18h16",
  back: "M19 12H5M11 6l-6 6 6 6",
  down: "M6 9l6 6 6-6",
  right: "M9 6l6 6-6 6",
  send: "M12 19V5M6 11l6-6 6 6",
  stop: "M7.5 7.5h9v9h-9z",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  more: "M6 12v.01M12 12v.01M18 12v.01",
  copy: "M9 9h11v11H9zM15 5V4H4v11h1",
  thumb: "M7 11v9H3v-9zM7 11l4-8a2.6 2.6 0 0 1 2.5 3.3L12.8 9H19a2 2 0 0 1 2 2.4l-1.3 7A2 2 0 0 1 17.7 20H7",
  edit: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5",
  bell: "M6 17v-6a6 6 0 0 1 12 0v6l1.5 1.5h-15zM10 21.5h4",
  eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  eyeOff: "M4 4l16 16M9.9 5.7a9.7 9.7 0 0 1 2.1-.2c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.9 3.7M6.4 7.4A16.6 16.6 0 0 0 2.5 12S6 18.5 12 18.5c1.6 0 3-.4 4.2-1M9.9 9.9a3 3 0 0 0 4.2 4.2",
  chart: "M4 20h16M7 16v-5M12 16V6M17 16v-8",
  table: "M4 5h16v14H4zM4 10h16M10 10v9",
  compare: "M4 5h7v14H4zM13 5h7v14h-7zM6.5 9h2M6.5 12h2M15.5 9h2M15.5 12h2",
  shield: "M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6zM12 8v4M12 15.5v.1",
  clip: "M19 11l-7.5 7.5a4.5 4.5 0 0 1-6.4-6.4L13 4.3a3 3 0 0 1 4.2 4.2l-7.6 7.6a1.5 1.5 0 0 1-2.1-2.1L14.5 7",
  refresh: "M20 12a8 8 0 1 1-2.3-5.7L20 8.5M20 4v4.5h-4.5",
  out: "M14 4h5v16h-5M10 8l-4 4 4 4M6 12h9",
  panel: "M4 5h16v14H4zM9.5 5v14",
  open: "M14 5h5v5M19 5l-8 8M11 6H5v13h13v-6",
  pause: "M9 6v12M15 6v12",
  person: "M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4.5 20a7.5 7.5 0 0 1 15 0",
  lines: "M5 6h14M5 11h14M5 16h9",
  rupee: "M7 5h10M7 9h10M7 5h3.5a4 4 0 0 1 0 8H7l7 7",
  contract: "M18 9V7l-4-4H6v18h5M9 9h5M9 13h3M14 20.5l.6-2.8 4.9-4.9 2.2 2.2-4.9 4.9z",
  phone: "M8 3h8v18H8zM11.5 18h1",
};
export type IconName = keyof typeof PATHS;
export const Icon = ({ name, flip }: { name: IconName; flip?: boolean }) => (
  <svg className={`icon icon-${name}${flip ? " flip" : ""}`} viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[name]} /></svg>
);

/* ---------- a page ---------- */
export function Page({ title, note, actions, children }: { title: string; note?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  useTitle(title);
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22 }}>
      <div className="page-head">
        <div><h1>{title}</h1>{note && <p>{note}</p>}</div>
        {actions && <div className="row">{actions}</div>}
      </div>
      {children}
    </motion.div>
  );
}
export function useTitle(title: string) {
  useEffect(() => { document.title = `${title} · DocuMind`; }, [title]);
}

/* ---------- small pieces ---------- */
export const Tag = ({ tone = "plain", children }: { tone?: Tone; children: ReactNode }) => <span className={`tag ${tone}`}>{children}</span>;
export function StatusTag({ doc }: { doc: Doc }) {
  const [text, tone] = statusOf(doc);
  return <Tag tone={tone}>{text}</Tag>;
}

/** A small drawing of a page. Its first line has the colour of the kind of document. */
export const Paper = ({ kind }: { kind: string }) => <span className={`paper ${kind}`} aria-hidden="true"><i /><i /><i /><i /><i /></span>;

/** The first page of a document, or the drawing while there is no picture of it. */
export function Thumb({ doc }: { doc: Doc }) {
  const [none, setNone] = useState(false);
  const has = !none && (doc.status === "ready" || doc.status === "in_review");
  return (
    <span className={`thumb${doc.status === "processing" ? " reading" : ""}`}>
      {has ? <img src={`/api/documents/${doc.id}/pages/1`} alt="" loading="lazy" onError={() => setNone(true)} /> : <Paper kind={doc.kind} />}
    </span>
  );
}

/** One line in a card of settings. */
export const Row = ({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) => (
  <div className="setting"><div><b>{title}</b>{note && <p className="muted small">{note}</p>}</div>{children}</div>
);

export const Empty = ({ title, icon, children }: { title: string; icon?: IconName; children?: ReactNode }) => (
  <div className="empty">{icon && <Icon name={icon} />}<b>{title}</b>{children && <div className="muted">{children}</div>}</div>
);
export const Skeleton = ({ rows = 4 }: { rows?: number }) => (
  <div className="card" role="status" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <div className="skeleton" key={i}><i /><span /></div>)}</div>
);
export const Problem = ({ error, retry }: { error: Error; retry?: () => void }) => (
  <div className="notice bad" role="alert"><span>{error.message}</span>{retry && <button className="btn" onClick={retry}>Try again</button>}</div>
);
export const ErrorText = ({ error }: { error: Error | null }) => error && <p className="bad-text error-text" role="alert">{error.message}</p>;

export function Choices<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  const id = useId();
  return (
    <div className="choices" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>
          {v === value && <motion.i className="pill" layoutId={id} layoutDependency={value} transition={{ type: "spring", stiffness: 520, damping: 40 }} />}
          <span>{text}</span>
        </button>
      ))}
    </div>
  );
}

export const Switch = ({ label, on, onChange, disabled }: { label: string; on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) => (
  <button type="button" className="switch" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} />
);

/** A password field with an eye button to show what was typed, and a word when Caps Lock is on. */
export function PasswordInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "className">) {
  const [shown, setShown] = useState(false);
  const [caps, setCaps] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const look = (e: KeyboardEvent) => setCaps(e.getModifierState("CapsLock"));
  // Hidden again when the form is sent, so the browser doesn't remember the password as ordinary text.
  useEffect(() => {
    const form = ref.current?.form, hide = () => setShown(false);
    form?.addEventListener("submit", hide);
    return () => form?.removeEventListener("submit", hide);
  }, []);
  const turn = () => {
    const input = ref.current!, at = input.selectionStart ?? input.value.length;
    setShown(!shown);
    requestAnimationFrame(() => { input.focus(); input.setSelectionRange(at, at); });         // the cursor stays where it was
  };
  return (
    <span className="password">
      <input {...props} ref={ref} className="input" type={shown ? "text" : "password"} spellCheck={false} autoCapitalize="none" onKeyDown={look} onKeyUp={look} onBlur={() => setCaps(false)} />
      <button type="button" className="icon-btn" aria-label={shown ? "Hide password" : "Show password"} title={shown ? "Hide password" : "Show password"} onClick={turn}>
        <Icon name={shown ? "eyeOff" : "eye"} />
      </button>
      {caps && <span className="caps small" role="status">Caps Lock is on</span>}
    </span>
  );
}

/** Opens and closes with its height, so what is below moves along. */
export const Fold = ({ children }: { children: ReactNode }) => (
  <motion.div className="fold" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.22, ease: [0.3, 0.7, 0.2, 1] }}>{children}</motion.div>
);
