import { queryOptions, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import type {
  AskEvent, ChartData, ChartSettings, Chat, ChatInfo, Doc, Evaluation, Flag, FullDoc, Health, Me, Notice, Overview, SettingsInfo, Trace,
} from "./types";

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

/** Fired when the server says the session has ended, so the app can go back to the sign-in page. */
export const SIGNED_OUT = "documind:signed-out";
const unreachable = () => new ApiError("Can't reach the backend. Is its window still open?", 0);

function problem(data: unknown): string {
  const detail = (data as { detail?: unknown } | null)?.detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) return detail.map((d) => `${d.loc?.at(-1)}: ${d.msg}`).join(". ");
  return "Something went wrong. Try again.";
}

/** Turns the text of a reply into data, or into an error with words a person can use. */
function read(status: number, text: string, path: string): unknown {
  let data: unknown = null;
  try { data = JSON.parse(text); } catch { /* not JSON: handled below */ }
  if (status >= 200 && status < 300) return data;
  if (status === 401 && path !== "/login") window.dispatchEvent(new Event(SIGNED_OUT));
  if (status >= 500 && !text) throw unreachable();          // port 4173 answers like this when nothing runs on 8000
  throw new ApiError(problem(data), status);
}

export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch("/api" + path, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw unreachable();
  }
  return read(r.status, await r.text(), path) as T;
}

/** Uses XMLHttpRequest, because fetch can't report how much has been sent. */
export function uploadFile(file: File, onProgress: (part: number) => void) {
  return new Promise<Doc & { seen_before: boolean }>((resolve, reject) => {
    const form = new FormData();
    form.append("file", file);
    const x = new XMLHttpRequest();
    x.open("POST", "/api/documents");
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onerror = () => reject(unreachable());
    x.onload = () => {
      try { resolve(read(x.status, x.responseText, "/documents") as Doc & { seen_before: boolean }); } catch (e) { reject(e); }
    };
    x.send(form);
  });
}

/**
 * Asks a question and passes on what happens, step by step: the server sends one JSON object per line.
 * Aborting `signal` closes the connection, which also stops the work on the server.
 */
export async function askQuestion(
  body: { question: string; chat_id: string | null; doc_ids: number[] }, hear: (e: AskEvent) => void, signal: AbortSignal,
) {
  let r: Response;
  try {
    r = await fetch("/api/ask", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  } catch (e) {
    throw signal.aborted ? e : unreachable();
  }
  if (!r.ok || !r.body) { read(r.status, await r.text(), "/ask"); return; }
  const reader = r.body.getReader(), decoder = new TextDecoder();
  let rest = "", ended = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += decoder.decode(value, { stream: true });
      const lines = rest.split("\n");
      rest = lines.pop()!;                                   // the last one may still be on its way
      for (const line of lines) {
        const event = JSON.parse(line) as AskEvent;
        ended ||= event.type === "done" || event.type === "error";
        hear(event);
      }
    }
  } catch (e) {
    if (signal.aborted) throw e;
  }
  if (!ended) throw new ApiError("The connection to the backend broke off before the answer was finished.", 0);
}

export const busy = (d: Doc) => d.status === "queued" || d.status === "processing";

/** Everything the pages load, with its name in the cache. */
export const q = {
  me: queryOptions({ queryKey: ["me"], queryFn: () => api<Me>("/me"), retry: false, staleTime: Infinity }),
  health: queryOptions({ queryKey: ["health"], queryFn: () => api<Health>("/health"), refetchInterval: 30_000 }),
  overview: queryOptions({ queryKey: ["overview"], queryFn: () => api<Overview>("/overview") }),
  // Asks again every 1.5 seconds, but only while something is being read.
  docs: queryOptions({
    queryKey: ["docs"], queryFn: () => api<Doc[]>("/documents"),
    refetchInterval: (query) => (query.state.data?.some(busy) ? 1500 : false),
  }),
  doc: (id: number) => queryOptions({ queryKey: ["doc", id], queryFn: () => api<FullDoc>(`/documents/${id}`) }),
  flags: queryOptions({ queryKey: ["flags"], queryFn: () => api<Flag[]>("/flags") }),
  notices: queryOptions({ queryKey: ["notices"], queryFn: () => api<Notice[]>("/notices"), refetchInterval: 20_000 }),
  spend: (c: ChartSettings) => queryOptions({
    queryKey: ["spend", c], queryFn: () => api<ChartData>("/spend?" + new URLSearchParams(Object.entries(c).filter(([, v]) => v))),
  }),
  traces: queryOptions({ queryKey: ["traces"], queryFn: () => api<Trace[]>("/traces") }),
  evaluation: queryOptions({ queryKey: ["evaluation"], queryFn: () => api<Evaluation | null>("/evaluation") }),
  settings: queryOptions({ queryKey: ["settings"], queryFn: () => api<SettingsInfo>("/settings") }),
  chats: queryOptions({ queryKey: ["chats"], queryFn: () => api<ChatInfo[]>("/chats") }),
  // A chat only changes when something is asked, and the page adds that by itself (ask/state.tsx).
  chat: (id: string) => queryOptions({ queryKey: ["chat", id], queryFn: () => api<Chat>(`/chats/${id}`), staleTime: Infinity }),
};

/** After a document has changed: load again whatever was worked out from the documents. */
export function useRefresh() {
  const client = useQueryClient();
  return useCallback(() => client.invalidateQueries({ predicate: (x) => !["me", "chat", "chats", "evaluation"].includes(String(x.queryKey[0])) }), [client]);
}
