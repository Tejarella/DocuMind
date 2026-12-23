import { useMutation } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import {
  createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState,
  type KeyboardEvent, type ReactNode, type ToggleEvent,
} from "react";
import { createPortal } from "react-dom";
import { ErrorText, Icon, type IconName } from "./ui";

/* ---------- short messages at the bottom ---------- */
/** `action` adds a button, such as Undo. */
type Say = (text: string, action?: { text: string; run: () => void }) => void;
const ToastContext = createContext<Say>(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ id: number; text: string; action?: { text: string; run: () => void } } | null>(null);
  const show = useCallback<Say>((text, action) => setToast({ id: Date.now(), text, action }), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.action ? 9000 : 4000);
    return () => clearTimeout(t);
  }, [toast]);
  return (
    <ToastContext value={show}>
      {children}
      <div className="toast-area" role="status">
        <AnimatePresence>
          {toast && <motion.div key={toast.id} className="toast" initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 12 }}>{toast.text}{toast.action && <button onClick={() => { setToast(null); toast.action!.run(); }}>{toast.action.text}</button>}</motion.div>}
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

/* ---------- windows ---------- */
/** Uses the browser's own <dialog>: it keeps the keyboard inside, closes on Esc and returns focus afterwards. */
export function Modal({ title, onClose, shape = "window", children }: { title: string; onClose: () => void; shape?: "window" | "side-panel" | "side-panel left"; children: ReactNode }) {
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
    <dialog ref={ref} className={`${shape}${closing ? " closing" : ""}`} aria-label={title}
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
      <div className="row end">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn danger-fill" disabled={busy} onClick={onYes}>{button}</button>
      </div>
    </Modal>
  );
}

/* ---------- menus ---------- */
/** Puts a box next to a button: below it if there is room, otherwise above, and always inside the window. */
function placeBeside(box: HTMLElement, button: HTMLElement, side: "left" | "right") {
  const b = button.getBoundingClientRect(), { offsetWidth: w, offsetHeight: h } = box;
  box.style.left = `${Math.max(8, Math.min(side === "right" ? b.right - w : b.left, innerWidth - w - 8))}px`;
  box.style.top = `${b.bottom + h + 14 > innerHeight ? Math.max(8, b.top - h - 6) : b.bottom + 6}px`;
}

/** A button that opens a box. The browser's popover closes it on Esc and on a click elsewhere, and keeps it above everything. */
export function Popover({ label, button, className = "icon-btn", side = "left", boxClass, onOpen, children }: {
  label: string; button: ReactNode; className?: string; side?: "left" | "right"; boxClass?: string; onOpen?: () => void; children: (close: () => void) => ReactNode;
}) {
  const id = useId(), box = useRef<HTMLDivElement>(null), opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const toggled = (e: ToggleEvent<HTMLDivElement>) => {
    const now = e.newState === "open";
    setOpen(now);
    if (now) onOpen?.();
  };
  useLayoutEffect(() => { if (open) placeBeside(box.current!, opener.current!, side); });
  return (
    <>
      <button ref={opener} type="button" className={className} aria-label={label} title={label} aria-expanded={open} popoverTarget={id}>{button}</button>
      <div id={id} ref={box} popover="auto" className={`popover ${boxClass ?? ""}`} onToggle={toggled}>{open && children(() => box.current?.hidePopover())}</div>
    </>
  );
}

export interface MenuItem { text: string; note?: string; icon?: IconName; danger?: boolean; onClick: () => void }
/** `groups` are separated by a line. */
export function Menu({ groups, label, button = <Icon name="more" />, className, side }: { groups: MenuItem[][]; label: string; button?: ReactNode; className?: string; side?: "left" | "right" }) {
  return (
    <Popover label={label} button={button} className={className} side={side} boxClass="menu">
      {(close) => <MenuList groups={groups} close={close} />}
    </Popover>
  );
}
function MenuList({ groups, close }: { groups: MenuItem[][]; close: () => void }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector("button")?.focus({ preventScroll: true }); }, []);
  const keys = (e: KeyboardEvent) => {
    const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    const all = [...list.current!.querySelectorAll("button")];
    all.at((all.indexOf(document.activeElement as HTMLButtonElement) + by) % all.length)?.focus();
  };
  return (
    <div ref={list} role="menu" onKeyDown={keys}>
      {groups.filter((g) => g.length).map((group, i) => (
        <div key={i} role="group">
          {group.map((x) => (
            <button key={x.text} type="button" role="menuitem" className={x.danger ? "bad-text" : ""} onClick={() => { close(); x.onClick(); }}>
              {x.icon && <Icon name={x.icon} />}<span>{x.text}{x.note && <span className="muted small">{x.note}</span>}</span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

/* ---------- hints ---------- */
/** A small card next to something that is pointed at. `at` is where that thing stands on the screen. */
export function Hint({ at, children }: { at: DOMRect; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ left: 0, top: 0 });
  useLayoutEffect(() => {
    const { offsetWidth: w, offsetHeight: h } = ref.current!;
    setPlace({ left: Math.max(8, Math.min(at.left + at.width / 2 - w / 2, innerWidth - w - 8)), top: at.top - h - 8 > 8 ? at.top - h - 8 : at.bottom + 8 });
  }, [at]);
  return createPortal(<div ref={ref} className="hint" style={place} aria-hidden="true">{children}</div>, document.body);
}
