import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Component, useCallback, useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useNavigationType, useParams } from "react-router";
import { ApiError, q, SIGNED_OUT } from "./api";
import { kindName, plural } from "./format";
import { Ask, AskProvider } from "./pages/Ask";
import { DocumentPage } from "./pages/DocumentPage";
import { Documents } from "./pages/Documents";
import { History } from "./pages/History";
import { Home } from "./pages/Home";
import { Login } from "./pages/Login";
import { Review } from "./pages/Review";
import { sectionsFor, Settings } from "./pages/Settings";
import type { Permission } from "./types";
import { Empty, Icon, MeContext, Modal, Page, Problem, useMe, useSignOut, type IconName } from "./ui";
import { UploadProvider, useUpload } from "./uploads";

const NAV: { to: string; text: string; icon: IconName; needs?: Permission }[] = [
  { to: "/", text: "Home", icon: "home" }, { to: "/documents", text: "Documents", icon: "docs", needs: "read" },
  { to: "/ask", text: "Ask", icon: "ask", needs: "read" }, { to: "/review", text: "To review", icon: "inbox", needs: "read" },
  { to: "/history", text: "History", icon: "history" }, { to: "/settings", text: "Settings", icon: "settings" },
];

export function App() {
  const client = useQueryClient();
  const me = useQuery(q.me);
  useEffect(() => {
    // Forget everything on sign-out, so the next person never sees a trace of it.
    const out = () => { if (client.getQueryData(q.me.queryKey)) { client.setQueryData(q.me.queryKey, null as never); client.removeQueries({ predicate: (x) => x.queryKey[0] !== "me" }); } };
    window.addEventListener(SIGNED_OUT, out);
    return () => window.removeEventListener(SIGNED_OUT, out);
  }, [client]);
  if (me.isPending) return <div className="splash" role="status">Opening DocuMind…</div>;
  if (me.data) return <MeContext value={me.data}><AskProvider><UploadProvider><Shell /></UploadProvider></AskProvider></MeContext>;
  if (me.error && !(me.error instanceof ApiError && me.error.status === 401)) return <div className="splash"><Problem error={me.error} retry={() => void me.refetch()} /></div>;
  return <Login />;
}

function useWaiting() {
  const { can } = useMe();
  const docs = useQuery({ ...q.docs, enabled: can("review") });
  const flags = useQuery({ ...q.flags, enabled: can("flags") });
  const check = can("review") ? docs.data ?? [] : [];      // other pages load this list for people who can't review
  const ids = new Set([...check.filter((d) => d.status === "in_review").map((d) => d.id), ...(flags.data ?? []).filter((f) => f.status === "open").map((f) => f.doc_id)]);
  return ids.size;
}

const initials = (name: string) => name.split(/\s+/).map((x) => x[0]).slice(0, 2).join("").toUpperCase();

function Shell() {
  const { me, can } = useMe();
  const waiting = useWaiting();
  const upload = useUpload();
  const { pathname, key } = useLocation();
  const how = useNavigationType();
  const [finding, setFinding] = useState(false);
  const signOut = useSignOut();
  const closeFind = useCallback(() => setFinding(false), []);
  // A new page starts at the top. Back and Forward keep their place, and so does opening a row within a page.
  useEffect(() => { if (how === "PUSH") window.scrollTo(0, 0); }, [key, how]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); if (!document.querySelector("dialog[open]")) setFinding(true); } };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Main">
        <Link to="/" className="logo"><Icon name="docs" />DocuMind</Link>
        {NAV.filter((n) => !n.needs || can(n.needs)).map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === "/"}><Icon name={n.icon} /><span>{n.text}</span>
            {n.to === "/review" && waiting > 0 && <em aria-label={`${waiting} waiting`}>{waiting}</em>}</NavLink>
        ))}
        <div className="who"><span className="avatar">{initials(me.name)}</span><div><b className="clip">{me.name}</b><button className="link small" onClick={() => signOut.mutate()}>Sign out</button></div></div>
      </nav>
      <div>
        <div className="topbar">
          <button className="finder" onClick={() => setFinding(true)}><Icon name="search" />Search or jump to…<kbd>Ctrl K</kbd></button>
          {can("upload") && <button className="btn primary" onClick={() => upload()}><Icon name="upload" />Upload</button>}
        </div>
        <main>
          <Guard at={pathname}>
            <Routes>
              <Route path="/" element={<Home />} />
              {can("read") && <>
                <Route path="/documents" element={<Documents />} />
                <Route path="/documents/:id" element={<OneDocument />} />
                <Route path="/ask" element={<Ask />} />
                <Route path="/review" element={<Review />} />
              </>}
              <Route path="/history" element={<History />} />
              <Route path="/history/:id" element={<History />} />
              <Route path="/settings" element={<Navigate to="/settings/account" replace />} />
              <Route path="/settings/:section" element={<Settings />} />
              <Route path="*" element={<Page title="Page not found"><Empty title="There's nothing at this address"><Link to="/">Go to Home</Link></Empty></Page>} />
            </Routes>
          </Guard>
        </main>
      </div>
      {finding && <Finder onClose={closeFind} />}
    </div>
  );
}

/** Starts afresh for each document, so nothing typed for one is carried over to the next. */
const OneDocument = () => <DocumentPage key={useParams().id} />;

/** If one page breaks, the menu keeps working and the next page opens normally. */
class Guard extends Component<{ at: string; children: ReactNode }, { at: string; error: Error | null }> {
  state = { at: this.props.at, error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  static getDerivedStateFromProps(props: { at: string }, state: { at: string }) { return props.at === state.at ? null : { at: props.at, error: null }; }
  render() {
    return this.state.error ? <Problem error={new Error("This page ran into a problem.")} retry={() => this.setState({ error: null })} /> : this.props.children;
  }
}

function Finder({ onClose }: { onClose: () => void }) {
  const { can } = useMe();
  const go = useNavigate();
  const docs = useQuery({ ...q.docs, enabled: can("read") });
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const all: { text: string; type: string; to: string; icon: IconName; also?: string }[] = [
    ...NAV.filter((n) => !n.needs || can(n.needs)).map((n) => ({ text: n.text, type: "Page", to: n.to, icon: n.icon })),
    ...sectionsFor(can).map((s) => ({ text: s.text, type: "Setting", to: `/settings/${s.id}`, icon: "settings" as const })),
    ...(docs.data ?? []).map((d) => ({ text: d.name, type: kindName(d.kind), to: `/documents/${d.id}`, icon: "docs" as const, also: d.filename })),
  ];
  const wanted = text.trim().toLowerCase();
  const found = all.filter((x) => `${x.text} ${x.also ?? ""}`.toLowerCase().includes(wanted)).slice(0, 8);
  const open = (to: string) => { onClose(); void go(to); };
  return (
    <Modal title="Search" onClose={onClose}>
      <input data-first className="input" value={text} placeholder="A vendor, invoice number, page or setting" aria-label="Search" role="combobox" aria-expanded="true" aria-controls="found" aria-activedescendant={found[at] && `found-${at}`}
        onChange={(e) => { setText(e.target.value); setAt(0); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setAt((i) => Math.min(i + 1, found.length - 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)); }
          if (e.key === "Enter" && found[at]) open(found[at].to);
        }} />
      <ul className="found" id="found" role="listbox" aria-label={plural(found.length, "result")}>
        {found.map((x, i) => <li key={x.to} id={`found-${i}`} role="option" aria-selected={i === at} onMouseEnter={() => setAt(i)} onClick={() => open(x.to)}><Icon name={x.icon} /><span className="clip">{x.text}</span><span className="muted small">{x.type}</span></li>)}
        {!found.length && <li className="muted">Nothing matches. Try part of a vendor name or invoice number.</li>}
      </ul>
    </Modal>
  );
}
