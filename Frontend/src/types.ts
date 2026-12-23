export type Permission = "read" | "upload" | "review" | "originals" | "flags" | "resolve" | "restricted" | "admin";

export interface Me {
  id: number; name: string; username: string; department: string; role: string; level: string; can: Permission[];
}

export type Status = "queued" | "processing" | "in_review" | "ready" | "failed";
export type Kind = "" | "invoice" | "contract" | "policy" | "other";
export interface Step { title: string; state: "run" | "done" | "warn" | "bad"; note: string; guard: boolean; ms?: number }

export interface Doc {
  id: number; name: string; filename: string; kind: Kind; status: Status; error: string; departments: string[];
  restricted: boolean; superseded: boolean; steps: Step[]; created_at: string; flags: string[]; on_hold: boolean; high_risk: number;
}

export type FieldName = "vendor" | "gstin" | "invoice_no" | "invoice_date" | "total";
export interface Invoice {
  vendor: string | null; gstin: string | null; invoice_no: string | null; invoice_date: string | null;
  subtotal: number | null; tax: number | null; total: number | null;
  items: { description: string; qty: number | null; rate: number | null; amount: number | null }[];
  confidence: Record<FieldName, number>;
  boxes: Partial<Record<FieldName, { page: number; box: [number, number, number, number] }>>;
  checks: { name: string; ok: boolean; fields: string[]; detail: string }[];
  account_last4: string | null;
}
export type Risk = "" | "high" | "med" | "low";
export interface Clause { id: number; number: string; page: number; text: string; risk: Risk; title: string; why: string; fix: string }
export interface FullDoc extends Doc { pages: { number: number; text: string }[]; invoice: Invoice | null; clauses: Clause[] }

export interface Flag { id: number; doc_id: number; vendor: string; kind: string; severity: "bad" | "warn"; detail: string; status: "open" | "held" }

export interface Source { doc_id: number; doc: string; page: number; text: string }
interface Side { text: string; cite: number; risk: Risk }
export interface Answer {
  kind: "answer" | "blocked" | "not_found"; seconds: number; trace_id: number; text?: string;
  lines?: { text: string; cite: number[] }[]; sources?: Source[]; sql?: string;
  table?: { columns: string[]; rows: (string | number | null)[][] };
  changes?: { change: string; old?: Side; new?: Side }[];
}

export interface Trace {
  id: number; kind: "question" | "document"; title: string; outcome: "ok" | "blocked" | "not_found" | "error";
  total_ms: number; created_at: string;
  spans: { name: string; kind: "guard" | "search" | "llm" | "other"; start: number; ms: number; info: Record<string, unknown> }[];
}

export interface Overview {
  documents: number; this_week: number; in_review: number; failed: number; confidence: number | null;
  answer_seconds: number | null; blocked: number; attention: Doc[]; recent: Doc[];
}
export interface Department { id: number; name: string; sees_all: boolean; roles: { id: number; name: string; level: string; people: number }[] }
export interface AdminInfo {
  people: Me[]; levels: Record<string, { name: string; can: Permission[] }>; threshold: number; model: string;
  audit: { at: string; who: string; action: string; detail: string }[];
}
export interface Evaluation {
  at: string; model: string; misses: string[];
  measures: { name: string; detail: string; score: string; target: string; met: boolean }[];
}
export interface Health { ok: boolean; model: string; model_ready: boolean; waiting: number }
