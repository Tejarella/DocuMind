import { queryOptions } from "@tanstack/react-query";
import type { AdminInfo, Department, Doc, Evaluation, Flag, FullDoc, Health, Me, Overview, Trace } from "./types";

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

/** Fired when the server says the session has ended, so the app can go back to the sign-in page. */
export const SIGNED_OUT = "documind:signed-out";

function problem(data: unknown): string {
  const detail = (data as { detail?: unknown } | null)?.detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) return detail.map((d) => `${d.loc?.at(-1)}: ${d.msg}`).join(". ");
  return "Something went wrong. Try again.";
}

function check(status: number, data: unknown, path: string) {
  if (status >= 200 && status < 300) return;
  if (status === 401 && path !== "/login") window.dispatchEvent(new Event(SIGNED_OUT));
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
    throw new ApiError("Can't reach the server. Is it still running?", 0);
  }
  const data = await r.json().catch(() => null);
  check(r.status, data, path);
  return data as T;
}

/** Uses XMLHttpRequest because fetch can't report how much has been sent. */
export function uploadFile(file: File, departments: string[], restricted: boolean, onProgress: (part: number) => void) {
  return new Promise<Doc & { seen_before: boolean }>((resolve, reject) => {
    const form = new FormData();
    form.append("file", file);
    form.append("departments", JSON.stringify(departments));
    form.append("restricted", String(restricted));
    const x = new XMLHttpRequest();
    x.open("POST", "/api/documents");
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onerror = () => reject(new ApiError("Can't reach the server. Is it still running?", 0));
    x.onload = () => {
      let data: unknown = null;
      try { data = JSON.parse(x.responseText); } catch { /* handled as an error below */ }
      try { check(x.status, data, "/documents"); resolve(data as Doc & { seen_before: boolean }); } catch (e) { reject(e); }
    };
    x.send(form);
  });
}

export const busy = (d: Doc) => d.status === "queued" || d.status === "processing";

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
  traces: queryOptions({ queryKey: ["traces"], queryFn: () => api<Trace[]>("/traces") }),
  evaluation: queryOptions({ queryKey: ["evaluation"], queryFn: () => api<Evaluation | never[]>("/evaluation") }),
  departments: queryOptions({ queryKey: ["departments"], queryFn: () => api<Department[]>("/departments") }),
  admin: queryOptions({ queryKey: ["admin"], queryFn: () => api<AdminInfo>("/admin") }),
};
