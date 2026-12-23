import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { api, askQuestion, q } from "../api";
import type { AskEvent, Line, Result, Source, Span } from "../types";

/** A step of the work on an answer. `done` is false while it is going on. */
export type WorkStep = Span & { done: boolean };

/** One question on the screen: being answered right now, or loaded from a saved chat. */
export interface Turn {
  key: string; id?: number; question: string; docIds: number[];
  steps: WorkStep[]; lines: Line[]; sources: Source[];
  result?: Result;                    // none while it is being answered
  begun?: number;                     // only for questions asked since the page was opened
}
interface LiveTurn extends Turn { chatId: string | null; stop: () => void }

/** What stands in the question box of a chat: the text, the documents to look in, and files still being read. */
export interface Draft { text: string; docIds: number[]; uploads: number[] }
const NO_DRAFT: Draft = { text: "", docIds: [], uploads: [] };

interface AskState {
  live: LiveTurn[];
  ask: (question: string, chatId: string | null, docIds?: number[]) => void;
  leave: (chatId: string | null) => void;
  rate: (turn: Turn, chatId: string | null, helpful: boolean) => Promise<unknown>;
  draftOf: (chatId: string | null) => Draft;
  setDraft: (chatId: string | null, change: Partial<Draft>) => void;
}
const AskContext = createContext<AskState | null>(null);
export const useAsk = () => useContext(AskContext)!;

let nextKey = 1;

/** Lives above the pages, so an answer keeps coming while you look at something else. */
export function AskProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient(), go = useNavigate();
  const [live, setLive] = useState<LiveTurn[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});       // by chat; "" is the new one

  const ask = useCallback((question: string, chatId: string | null, docIds: number[] = []) => {
    const key = `live-${nextKey++}`, control = new AbortController();
    let known = chatId !== null, stopped = false;                        // known: the server has said which chat this is in
    // A question stopped before its new chat has an address would belong to no chat, so wait for that. It takes a moment.
    const stop = () => { stopped = true; if (known) control.abort(); else setTimeout(() => control.abort(), 2000); };
    const change = (f: (t: LiveTurn) => Partial<LiveTurn>) => setLive((all) => all.map((t) => (t.key === key ? { ...t, ...f(t) } : t)));
    const finish = (result: Result, id?: number) => {
      change(() => ({ result, id }));
      for (const name of ["chats", "traces", "overview"]) void client.invalidateQueries({ queryKey: [name] });
    };
    setLive((all) => [...all, { key, chatId, question, docIds, steps: [], lines: [], sources: [], begun: Date.now(), stop }]);

    const hear = (e: AskEvent) => {
      if (e.type === "chat" && chatId === null) {
        // The server has given the new chat its address.
        client.setQueryData(q.chat(e.id).queryKey, { id: e.id, title: e.title, turns: [] });
        setDrafts(({ "": draft, ...rest }) => (draft ? { ...rest, [e.id]: draft } : rest));
        setLive((all) => all.map((t) => (t.chatId === null ? { ...t, chatId: e.id } : t)));
        if (window.location.pathname === "/ask") void go(`/ask/${e.id}`, { replace: true });
        void client.invalidateQueries({ queryKey: ["chats"] });
        known = true;
        if (stopped) control.abort();
      } else if (e.type === "step") {
        const { type: _, state, ...span } = e, step = { ...span, done: state === "done" };
        change((t) => ({ steps: state === "run" ? [...t.steps, step] : [...t.steps.slice(0, -1), step] }));
      } else if (e.type === "line") {
        change((t) => {
          const sources = [...t.sources];
          sources[e.cite[0] - 1] = e.source;
          return { lines: [...t.lines, { text: e.text, cite: e.cite }], sources };
        });
      } else if (e.type === "done") {
        finish(e.turn?.result ?? { kind: "stopped", text: "This chat was deleted." }, e.turn?.id);
      } else if (e.type === "error") {
        finish({ kind: "error", text: e.text });
      }
    };
    askQuestion({ question, chat_id: chatId, doc_ids: docIds }, hear, control.signal)
      .catch((e: Error) => finish(control.signal.aborted ? { kind: "stopped", text: "You stopped this answer." } : { kind: "error", text: e.message }));
  }, [client, go]);

  /** Forgets the finished questions of a chat: next time they come from the server. */
  const leave = useCallback((chatId: string | null) => {
    setLive((all) => all.filter((t) => t.chatId !== chatId || !t.result));
    if (chatId) client.removeQueries({ queryKey: q.chat(chatId).queryKey });
  }, [client]);

  const rate = useCallback((turn: Turn, chatId: string | null, helpful: boolean) => {
    const mark = <T extends { id?: number; result?: Result }>(t: T): T =>
      (t.id === turn.id && t.result ? { ...t, result: { ...t.result, rated: helpful ? "helpful" : "not helpful" } } : t);
    setLive((all) => all.map(mark));
    if (chatId) client.setQueryData(q.chat(chatId).queryKey, (c) => c && { ...c, turns: c.turns.map(mark) });
    return api("/rate", "POST", { turn_id: turn.id, helpful });
  }, [client]);

  const setDraft = useCallback((chatId: string | null, change: Partial<Draft>) =>
    setDrafts((all) => ({ ...all, [chatId ?? ""]: { ...NO_DRAFT, ...all[chatId ?? ""], ...change } })), []);

  const value = useMemo<AskState>(() => ({
    live, ask, leave, rate, setDraft, draftOf: (chatId) => drafts[chatId ?? ""] ?? NO_DRAFT,
  }), [live, ask, leave, rate, setDraft, drafts]);
  return <AskContext value={value}>{children}</AskContext>;
}

/** What the parts of a conversation can do. Only there on the Ask page. */
interface ChatActions {
  chatId: string | null;
  busy: boolean;
  send: (question: string, docIds?: number[]) => void;
  /** Puts a question back in the box, to change it. */
  edit: (question: string) => void;
  /** Limits the next questions to these documents. */
  attach: (docIds: number[]) => void;
  showSource: (s: Source) => void;
}
export const ChatContext = createContext<ChatActions | null>(null);
export const useChat = () => useContext(ChatContext);
