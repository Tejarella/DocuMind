import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { api, q } from "../api";
import { Modal } from "../overlays";
import { isStill, setPrefs, useMedia, usePrefs } from "../prefs";
import type { SavedTurn, Source } from "../types";
import { Empty, Icon, Skeleton, useTitle } from "../ui";
import { useUploads } from "../uploads";
import { ChatList, ChatMenu } from "./ChatList";
import { Composer } from "./Composer";
import { SourceView } from "./SourceView";
import { Starters } from "./Starters";
import { ChatContext, useAsk, type Turn } from "./state";
import { TurnView } from "./Turn";

const fromSaved = (t: SavedTurn): Turn => ({
  key: `saved-${t.id}`, id: t.id, question: t.question, docIds: t.result.asked_about ?? [], steps: [],
  lines: t.result.lines ?? [], sources: t.result.sources ?? [], result: t.result,
});

export function Ask() {
  const chatId = useParams().chatId ?? null;
  const [params, setParams] = useSearchParams();
  const go = useNavigate();
  const { live, ask, leave, draftOf, setDraft } = useAsk();
  const { takeDrops, start } = useUploads();
  const { showChats } = usePrefs();
  const roomy = useMedia("(min-width: 1180px)");
  const chat = useQuery({ ...q.chat(chatId ?? ""), enabled: !!chatId });
  const health = useQuery(q.health);
  const [source, setSource] = useState<Source | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const thread = useRef<HTMLDivElement>(null), box = useRef<HTMLTextAreaElement>(null);

  const mine = live.filter((t) => t.chatId === chatId);
  const saved = (chat.data?.turns ?? []).filter((t) => !mine.some((m) => m.id === t.id)).map(fromSaved);
  const turns: Turn[] = [...saved, ...mine];
  const running = mine.find((t) => !t.result);
  const title = chat.data?.title ?? "New chat";
  useTitle(chatId ? title : "Ask");

  // The model takes a while to load. Starting now means it's ready once the question is typed.
  useEffect(() => { void api("/ask/ready", "POST").catch(() => {}); }, []);
  useEffect(() => () => leave(chatId), [chatId, leave]);
  useEffect(() => { setSource(null); setListOpen(false); }, [chatId]);

  // "Ask about it" on other pages opens /ask?doc=3.
  useEffect(() => {
    const ids = params.getAll("doc").map(Number).filter(Boolean);
    if (!ids.length) return;
    setDraft(null, { docIds: ids });
    setParams({}, { replace: true });
    box.current?.focus();
  }, [params, setParams, setDraft]);

  // Files dropped on this page are meant for the next question.
  const uploading = draftOf(chatId).uploads;
  useEffect(() => {
    takeDrops((files) => { setDraft(chatId, { uploads: [...uploading, ...start(files, true)] }); box.current?.focus(); });
    return () => takeDrops(null);
  }, [takeDrops, start, setDraft, chatId, uploading]);

  // A new question goes to the top of the window and its answer grows below it, so nothing jumps while you read.
  const newest = turns.at(-1)?.key;
  useEffect(() => {
    const last = thread.current?.querySelector(".turn:last-child");
    last?.scrollIntoView({ block: "start", behavior: newest?.startsWith("live") && !isStill() ? "smooth" : "auto" });
  }, [newest]);

  const [far, setFar] = useState(false);
  const measure = () => { const t = thread.current!; setFar(t.scrollHeight - t.scrollTop - t.clientHeight > 260); };

  const send = useCallback((question: string, docIds: number[] = []) => { if (!running) ask(question, chatId, docIds); }, [ask, chatId, running]);
  const showSource = useCallback((s: Source) => setSource(s), []);
  const closeSource = useCallback(() => setSource(null), []);
  const closeList = useCallback(() => setListOpen(false), []);
  const actions = useMemo(() => ({
    chatId, send, showSource, busy: !!running,
    edit: (question: string) => { setDraft(chatId, { text: question }); box.current?.focus(); },
    attach: (docIds: number[]) => { setDraft(chatId, { docIds }); box.current?.focus(); },
  }), [chatId, send, showSource, running, setDraft]);

  const docked = roomy && source, listed = roomy && showChats && !docked;
  return (
    <ChatContext value={actions}>
      <div className={`ask-page${listed ? " with-list" : ""}${docked ? " with-source" : ""}`}>
        {roomy && <aside className="chats" aria-label="Chats" inert={!listed}><ChatList current={chatId} /></aside>}
        <section className="talk">
          <header className="talk-head">
            <button className="icon-btn" aria-label={listed ? "Hide chats" : "Show chats"} title={listed ? "Hide chats" : "Show chats"} onClick={() => (roomy ? (source ? closeSource() : setPrefs({ showChats: !showChats })) : setListOpen(true))}><Icon name="panel" /></button>
            <h1 className="clip">{title}</h1>
            {chat.data && chatId && <ChatMenu chat={chat.data} current />}
            <span className="push" />
            {chatId && !listed && <button className="btn new" aria-label="New chat" onClick={() => void go("/ask")}><Icon name="plus" /><span>New chat</span></button>}
          </header>
          <div className="thread" ref={thread} onScroll={measure}>
            <div className="thread-inner">
              {health.data && !health.data.model_ready && (
                <div className="notice warn">The language model isn't running. Charts, lists and comparisons still work, but questions about the text of a document don't. Restart the backend window to start it.</div>
              )}
              {chatId && chat.isPending ? <Skeleton rows={3} />
                : chat.error && !turns.length ? <Empty title={chat.error.message}><Link to="/ask">Start a new chat</Link></Empty>
                : turns.length ? turns.map((t, i) => <TurnView key={t.key} t={t} last={i === turns.length - 1} />)
                : <Welcome />}
            </div>
          </div>
          <div className="below">
            {far && <button className="to-end" aria-label="Go to the end" title="Go to the end" onClick={() => thread.current?.scrollTo({ top: thread.current.scrollHeight, behavior: isStill() ? "auto" : "smooth" })}><Icon name="down" /></button>}
            <Composer chatId={chatId} box={box} running={running} last={turns.at(-1)?.question} />
          </div>
        </section>
        {roomy && <aside className="source-dock" aria-label="Source" inert={!docked}>{source && <SourceView key={JSON.stringify(source)} source={source} onClose={closeSource} />}</aside>}
      </div>
      {!roomy && source && <Modal shape="side-panel" title="Source" onClose={closeSource}><SourceView source={source} /></Modal>}
      {!roomy && listOpen && <Modal shape="side-panel left" title="Chats" onClose={closeList}><ChatList current={chatId} onPick={closeList} /></Modal>}
    </ChatContext>
  );
}

function Welcome() {
  return (
    <div className="welcome">
      <span className="mark-large" aria-hidden="true"><Icon name="docs" /></span>
      <h2>What do you want to know?</h2>
      <p className="muted">Ask about your invoices, contracts and policies. Every answer shows the page it came from.</p>
      <Starters />
    </div>
  );
}
