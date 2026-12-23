/** What the server sends. The names are the same as in Backend/app/main.py and Backend/app/chats.py. */

export interface Me { id: number; name: string; username: string }
export interface Health { ok: boolean; model: string; model_ready: boolean; waiting: number }

/* ---------- documents ---------- */
export type Status = "queued" | "processing" | "in_review" | "ready" | "failed";
export type Kind = "" | "invoice" | "contract" | "policy" | "other";
export type Risk = "" | "high" | "med" | "low";
export interface Step { title: string; state: "run" | "done" | "warn" | "bad"; note: string; guard: boolean; ms?: number }

export interface Doc {
  id: number; name: string; filename: string; kind: Kind; status: Status; error: string; superseded: boolean;
  steps: Step[]; created_at: string; pages: number;
  flags: string[]; on_hold: boolean; risks: { high: number; med: number; low: number };
  vendor: string | null; invoice_no: string | null; invoice_date: string | null; total: number | null;
}

export type FieldName = "vendor" | "gstin" | "invoice_no" | "invoice_date" | "total";
/** Where a field stands on its page: left, top, right and bottom, each from 0 to 1. */
export interface Box { page: number; box: [number, number, number, number] }
export interface Invoice {
  vendor: string | null; gstin: string | null; invoice_no: string | null; invoice_date: string | null;
  subtotal: number | null; tax: number | null; total: number | null;
  items: { description: string; qty: number | null; rate: number | null; amount: number | null }[];
  confidence: Record<FieldName, number>;
  boxes: Partial<Record<FieldName, Box>>;
  checks: { name: string; ok: boolean; fields: string[]; detail: string }[];
  account_last4: string | null;
}
export interface Clause { id: number; number: string; page: number; text: string; risk: Risk; title: string; why: string; fix: string }
export interface FullDoc extends Doc { text: { number: number; text: string }[]; invoice: Invoice | null; clauses: Clause[] }

export interface Flag { id: number; doc_id: number; vendor: string; kind: string; severity: "bad" | "warn"; detail: string; status: "open" | "held" }
export interface Notice { id: number; kind: string; doc_id: number | null; title: string; text: string; tone: "good" | "warn" | "bad"; read: boolean; at: string }

/* ---------- charts ---------- */
export type ChartBy = "vendor" | "month" | "product";
export type Unit = "money" | "invoices" | "units";
export type Measure = "amount" | "tax" | "invoices" | "average" | "quantity";
export interface Point { label: string; value: number; invoices: number }
export interface ChartData {
  by: ChartBy; unit: Unit; about: string; action: string; vendor: string | null; product: string;
  start: string | null; end: string | null; points: Point[];
}
/** What a chart shows. An empty text means "no limit". */
export interface ChartSettings { by: ChartBy; measure: Measure; vendor: string; product: string; start: string; end: string }

/* ---------- asking ---------- */
export interface Source { doc_id: number; doc: string; page: number; text: string }
export interface Line { text: string; cite: number[] }
export interface ChangeSide { number: string; page: number; text: string; risk: Risk }
export interface Change { change: string; old: ChangeSide | null; new: ChangeSide | null }
interface Named { id: number; name: string }

export type Widget =
  | { type: "start" } | { type: "upload" } | { type: "attention" }
  | { type: "invoices"; doc_ids: number[] }
  | { type: "documents"; doc_ids: number[]; title?: string }
  | { type: "choose"; options: { doc_id: number; question: string }[] }
  | { type: "choose_two"; doc_ids: number[] }
  | { type: "risks"; doc_id: number }
  | { type: "changes"; old: Named; new: Named; changes: Change[] }
  | { type: "figure"; label: string; value: number; unit: Unit; doc_ids: number[] }
  | ({ type: "chart" } & ChartData);

export interface Result {
  kind: "answer" | "blocked" | "not_found" | "stopped" | "error";
  seconds?: number; trace_id?: number; text?: string; note?: string; layout?: "points";
  lines?: Line[]; sources?: Source[]; widgets?: Widget[]; next?: string[]; asked_about?: number[];
  understood?: string; sql?: string; rated?: "helpful" | "not helpful"; widen?: boolean;
  /** Only in answers saved by older versions. */
  table?: { columns: string[]; rows: (string | number | null)[][] };
  changes?: { change: string; old?: OldSide; new?: OldSide }[];
}
interface OldSide { text: string; cite: number; risk: Risk }

export interface SavedTurn { id: number; question: string; result: Result; at: string }
export interface ChatInfo { id: string; title: string; last_at: string; questions: number }
export interface Chat { id: string; title: string; turns: SavedTurn[] }

export interface Span { name: string; kind: "guard" | "search" | "llm" | "other"; start?: number; ms?: number; info?: Record<string, unknown> }
export type AskEvent =
  | { type: "chat"; id: string; title: string }
  | ({ type: "step"; state: "run" | "done" } & Span)
  | { type: "line"; text: string; cite: number[]; source: Source }
  | { type: "done"; turn: SavedTurn | null }
  | { type: "error"; text: string };

/* ---------- numbers, history and settings ---------- */
export interface Trace {
  id: number; kind: "question" | "document"; title: string; outcome: "ok" | "blocked" | "not_found" | "stopped" | "error";
  total_ms: number; created_at: string; spans: Span[];
}
export interface Overview {
  documents: number; this_week: number; kinds: Record<"invoice" | "contract" | "policy" | "other", number>;
  spent_this_month: number; spent_last_month: number; questions: number; answer_seconds: number | null;
}
export interface SettingsInfo {
  threshold: number; model: string; inbox: string; corrections: number;
  log: { at: string; who: string; action: string; detail: string }[];
}
export interface Evaluation {
  at: string; model: string; misses: string[];
  measures: { name: string; detail: string; score: string; target: string; met: boolean }[];
}
