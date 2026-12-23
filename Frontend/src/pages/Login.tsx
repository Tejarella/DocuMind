import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState, type FormEvent } from "react";
import { api, q } from "../api";
import { isStill } from "../prefs";
import type { Me } from "../types";
import { Icon, PasswordInput, useTitle } from "../ui";

export function Login() {
  useTitle("Sign in");
  const client = useQueryClient();
  const login = useMutation({
    mutationFn: (body: { username: string; password: string }) => api<Me>("/login", "POST", body),
    onSuccess: (me) => client.setQueryData(q.me.queryKey, me),
  });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    login.mutate({ username: String(f.get("username")), password: String(f.get("password")) });
  };
  return (
    <div className="login">
      <motion.form onSubmit={submit} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}>
        <div className="logo"><Icon name="docs" />DocuMind</div>
        <div><h1>Sign in</h1><p className="muted">Your documents stay on this computer.</p></div>
        <label>Username<input className="input" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus required /></label>
        <label>Password<PasswordInput name="password" autoComplete="current-password" required aria-invalid={login.isError} /></label>
        {login.error && <motion.p key={login.failureCount + login.submittedAt} className="notice bad" role="alert" initial={{ x: -6 }} animate={{ x: [-6, 6, -4, 4, 0] }} transition={{ duration: 0.35 }}>{login.error.message}</motion.p>}
        <button className="btn primary" disabled={login.isPending}>{login.isPending ? "Signing in…" : "Sign in"}</button>
      </motion.form>
      <aside aria-hidden="true"><ReadingDemo /></aside>
    </div>
  );
}

const FOUND = [["Vendor", "Sharma Office Supplies"], ["Invoice no.", "SOS/26-27/0412"], ["Date", "4 Dec 2026"], ["Total", "₹14,160"]];
const END = FOUND.length + 2, PAUSE = 4;

/** Shows what DocuMind does: an invoice is read field by field, then answers a question. */
function ReadingDemo() {
  const [step, setStep] = useState(isStill() ? END : 0);
  useEffect(() => {
    if (isStill()) return;
    const t = setInterval(() => setStep((s) => (s >= END + PAUSE ? 0 : s + 1)), 950);
    return () => clearInterval(t);
  }, []);
  const found = (i: number) => step > i;
  return (
    <div className="demo">
      <div className={`demo-page${step > 0 && step <= FOUND.length ? " reading" : ""}`}>
        <div className="demo-top"><span className={`demo-box${found(0) ? " on" : ""}`}><b>Sharma Office Supplies</b></span><span>TAX INVOICE</span></div>
        <div className="demo-row"><span className={`demo-box${found(1) ? " on" : ""}`}>SOS/26-27/0412</span><span className={`demo-box${found(2) ? " on" : ""}`}>04-12-2026</span></div>
        <div className="demo-lines">{[["A4 copier paper, 40 reams", "9,200"], ["Toner cartridge, 2 units", "2,800"], ["GST 18%", "2,160"]].map(([a, b]) => <p key={a}><span>{a}</span><span>{b}</span></p>)}</div>
        <div className="demo-total"><span>Total</span><span className={`demo-box${found(3) ? " on" : ""}`}><b>14,160.00</b></span></div>
      </div>
      <div className="demo-found">
        <b>Read from the page</b>
        {FOUND.map(([label, value], i) => (
          <p key={label}><span>{label}</span>
            <AnimatePresence>{found(i) && <motion.span className="value" initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }}>{value}<Icon name="ok" /></motion.span>}</AnimatePresence>
          </p>
        ))}
      </div>
      <div className="demo-chat">
        <AnimatePresence>
          {step >= END - 1 && <motion.p key="q" className="demo-asked" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>What did we pay Sharma for toner?</motion.p>}
          {step >= END && <motion.p key="a" className="demo-answer" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>₹2,800 for 2 toner cartridges, before tax.<span className="cite">1</span></motion.p>}
        </AnimatePresence>
      </div>
    </div>
  );
}
