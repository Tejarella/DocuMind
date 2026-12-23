import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useNavigationType, useParams } from "react-router";
import { api, ApiError, q, SIGNED_OUT, useRefresh } from "./api";
import { Ask } from "./ask/Ask";
import { AskProvider, useAsk } from "./ask/state";
import { clock, day, kindName, plural, waiting } from "./format";
import { Menu, Modal, Popover, useAction } from "./overlays";
import { Bin } from "./pages/Bin";
import { Contracts } from "./pages/Contracts";
import { DocumentPage } from "./pages/DocumentPage";
import { Documents } from "./pages/Documents";
import { History } from "./pages/History";
import { Home } from "./pages/Home";
import { Login } from "./pages/Login";
import { Payments } from "./pages/Payments";
import { Reports } from "./pages/Reports";
import { Review } from "./pages/Review";
import { SECTIONS, Settings } from "./pages/Settings";
import { useSignOut } from "./session";
import type { Me } from "./types";
import { Empty, Icon, Page, Problem, type IconName } from "./ui";
import { UploadProvider, useUploads } from "./uploads";

const NAV: { to: string; text: string; icon: IconName }[] = [
  { to: "/", text: "Home", icon: "home" }, { to: "/ask", text: "Ask", icon: "ask" }, { to: "/documents", text: "Documents", icon: "docs" },
  { to: "/review", text: "To review", icon: "inbox" }, { to: "/payments", text: "Payments", icon: "rupee" }, { to: "/contracts", text: "Contracts", icon: "contract" },
  { to: "/reports", text: "Reports", icon: "chart" }, { to: "/history", text: "History", icon: "history" }, { to: "/settings", text: "Settings", icon: "settings" },
];

export function App() {
  const client = useQueryClient();
  const me = useQuery(q.me);
  useEffect(() => {
    // Forget everything on sign-out, so nothing of it is left on the screen.
    const out = () => {
      if (!client.getQueryData(q.me.queryKey)) return;
      client.setQueryData(q.me.queryKey, null as never);
      client.removeQueries({ predicate: (x) => x.queryKey[0] !== "me" });
    };
    window.addEventListener(SIGNED_OUT, out);
    return () => window.removeEventListener(SIGNED_OUT, out);
  }, [client]);
  if (me.isPending) return <div className="splash" role="status">Opening DocuMind…</div>;
  if (me.data) return <AskProvider><UploadProvider><Shell me={me.data} /></UploadProvider></AskProvider>;
  if (me.error && !(me.error instanceof ApiError && me.error.status === 401)) return <div className="splash"><Problem error={me.error} retry={() => void me.refetch()} /></div>;
  return <Login />;
}

const initials = (name: string) => name.split(/\s+/).map((x) => x[0]).slice(0, 2).join("").toUpperCase();

function Shell({ me }: { me: Me }) {
  const toDecide = waiting(useQuery(q.docs).data, useQuery(q.flags).data).total;
  const uploads = useUploads();
  const go = useNavigate();
  const { pathname, key } = useLocation();
  const how = useNavigationType();
  const [finding, setFinding] = useState(false);
  const signOut = useSignOut();
  const closeFind = useCallback(() => setFinding(false), []);
  const answering = useAsk().live.some((t) => !t.result);
  // A new page starts at the top. Back and Forward keep their place, and so does opening a row within a page.
  useEffect(() => { if (how === "PUSH") window.scrollTo(0, 0); }, [key, how]);
  // On a phone both menus are wider than the screen: bring the current page into view.
  useEffect(() => { document.querySelectorAll(".sidebar .active, .settings > nav .active").forEach((x) => x.scrollIntoView({ block: "nearest", inline: "center" })); }, [pathname]);
  useEffect(() => {
    const keys = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); if (!document.querySelector("dialog[open]")) setFinding(true); }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Main">
        <Link to="/" className="logo"><Icon name="docs" />DocuMind</Link>
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === "/"}><Icon name={n.icon} /><span>{n.text}</span>
            {n.to === "/review" && toDecide > 0 && <em aria-label={`${toDecide} waiting`}>{toDecide}</em>}
            {n.to === "/ask" && answering && !pathname.startsWith("/ask") && <i className="working" title="Writing an answer" />}
          </NavLink>
        ))}
        <Menu className="who" label="Your account" button={<><span className="avatar">{initials(me.name)}</span><b className="clip">{me.name}</b><Icon name="more" /></>} groups={[
          [{ text: "Account and password", icon: "person", onClick: () => void go("/settings/account") }, { text: "Appearance", icon: "eye", onClick: () => void go("/settings/appearance") }],
          [{ text: "Sign out", icon: "out", onClick: () => signOut.mutate() }],
        ]} />
      </nav>
      <div className="body">
        <div className="topbar">
          <button className="finder" onClick={() => setFinding(true)}><Icon name="search" /><span className="clip">Search, or ask a question</span><kbd>Ctrl K</kbd></button>
          <div className="row"><Bell /><button className="btn primary" onClick={uploads.open}><Icon name="upload" /><span>Upload</span></button></div>
        </div>
        <main className={pathname.startsWith("/ask") ? "full" : ""}>
          <Guard at={pathname}>
            <Routes>
              <Route path="/" element={<Home me={me} />} />
              <Route path="/ask/:chatId?" element={<Ask />} />
              <Route path="/documents" element={<Documents />} />
              <Route path="/documents/:id" element={<OneDocument />} />
              <Route path="/review" element={<Review />} />
              <Route path="/payments" element={<Payments />} />
              <Route path="/contracts" element={<Contracts />} />
              <Route path="/reports" element={<Reports />} />
              <Route path="/bin" element={<Bin />} />
              <Route path="/history/:id?" element={<History />} />
              <Route path="/settings" element={<Navigate to="/settings/account" replace />} />
              <Route path="/settings/:section" element={<Settings me={me} />} />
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

/** What happened with your documents since you last looked. */
function Bell() {
  const client = useQueryClient(), refresh = useRefresh();
  const { data = [] } = useQuery(q.notices);
  const unread = data.filter((n) => !n.read).length;
  const newest = data[0]?.id, last = useRef(newest);
  useEffect(() => {
    // A file from the inbox folder was read while nobody was looking.
    if (last.current && newest && newest > last.current) void refresh();
    last.current = newest;
  }, [newest, refresh]);
  const read = useAction(() => api("/notices/read", "POST"));
  return (
    <Popover label={unread ? `Notifications, ${unread} new` : "Notifications"} side="right" className="icon-btn bell" boxClass="notices" button={<><Icon name="bell" />{unread > 0 && <i>{unread > 9 ? "9+" : unread}</i>}</>}
      onOpen={() => { if (unread) read.mutate(undefined, { onSuccess: () => client.setQueryData(q.notices.queryKey, (all) => all?.map((n) => ({ ...n, read: true }))) }); }}>
      {(close) => (
        <>
          <h2>Notifications</h2>
          {data.map((n) => (
            <Link key={n.id} to={n.doc_id ? `/documents/${n.doc_id}` : n.kind === "reminder" ? "/payments" : "/documents"} onClick={close} className="note">
              <span className={`dot ${n.tone}`} /><span><b>{n.title}</b><span className="muted small">{n.text}</span></span><span className="muted small">{day(n.at) === "Today" ? clock(n.at) : day(n.at)}</span>
            </Link>
          ))}
          {!data.length && <Empty title="Nothing yet">You'll see here when a document has been read.</Empty>}
        </>
      )}
    </Popover>
  );
}

interface Found { text: string; type: string; icon: IconName; also?: string; open: () => void }
function Finder({ onClose }: { onClose: () => void }) {
  const go = useNavigate(), { ask } = useAsk();
  const docs = useQuery(q.docs), chats = useQuery(q.chats);
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const to = (path: string) => () => void go(path);
  const all: Found[] = [
    ...NAV.map((n) => ({ text: n.text, type: "Page", icon: n.icon, open: to(n.to) })), { text: "Bin", type: "Page", icon: "trash", also: "deleted documents", open: to("/bin") },
    ...(docs.data ?? []).map((d) => ({ text: d.name, type: kindName(d.kind), icon: "docs" as const, also: d.filename, open: to(`/documents/${d.id}`) })),
    ...(chats.data ?? []).map((c) => ({ text: c.title, type: "Chat", icon: "ask" as const, open: to(`/ask/${c.id}`) })),
    ...SECTIONS.map((s) => ({ text: s.text, type: "Setting", icon: "settings" as const, open: to(`/settings/${s.id}`) })),
  ];
  const wanted = text.trim().toLowerCase();
  const found = all.filter((x) => `${x.text} ${x.also ?? ""}`.toLowerCase().includes(wanted)).slice(0, 7);
  if (wanted.length > 1) {
    // Whole questions are asked. For a name, what already exists comes first.
    const question = /\?$|^(what|which|who|how|when|where|why|show|list|compare|summari[sz]e|is|are|do|does|did|can)\s/.test(wanted);
    found.splice(question ? 0 : found.length, 0, { text: text.trim(), type: "Ask", icon: "ask", open: () => { ask(text.trim(), null); void go("/ask"); } });
  }
  const pick = (x: Found) => { onClose(); x.open(); };
  return (
    <Modal title="Search or ask" onClose={onClose}>
      <input data-first className="input" value={text} maxLength={500} placeholder="A vendor, a page, or a question" aria-label="Search" role="combobox" aria-expanded="true" aria-controls="found" aria-activedescendant={found[at] && `found-${at}`}
        onChange={(e) => { setText(e.target.value); setAt(0); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setAt((i) => Math.min(i + 1, found.length - 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)); }
          if (e.key === "Enter" && found[at]) pick(found[at]);
        }} />
      <ul className="found" id="found" role="listbox" aria-label={plural(found.length, "result")}>
        {found.map((x, i) => (
          <li key={i} id={`found-${i}`} role="option" aria-selected={i === at} className={x.type === "Ask" ? "ask-this" : ""} onMouseEnter={() => setAt(i)} onClick={() => pick(x)}>
            <Icon name={x.icon} /><span className="clip">{x.type === "Ask" ? <>“{x.text}”</> : x.text}</span><span className="muted small">{x.type}{i === at && <kbd>Enter</kbd>}</span>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
