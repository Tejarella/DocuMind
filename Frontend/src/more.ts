/** Payments, contracts, reports, the bin and everything about upkeep: what the server sends, and how the pages load it. */
import { infiniteQueryOptions, keepPreviousData, queryOptions } from "@tanstack/react-query";
import { api } from "./api";
import { dateText, day, plural, type Tone } from "./format";
import type { Doc, Kind } from "./types";

/* ---------- payments ---------- */
export type PayState = "overdue" | "due_soon" | "later" | "on_hold" | "unknown" | "paid";
export interface Payment {
  doc_id: number; vendor: string | null; invoice_no: string | null; invoice_date: string | null; total: number;
  due_on: string | null; due_from: "invoice" | "contract" | "you" | "guess" | null; days_left: number | null; paid_on: string | null; state: PayState; alerts: string[];
  /** Already long overdue on the day it was added, so most likely paid long ago. */
  old: boolean;
}
interface Sum { count: number; total: number }
interface PaymentPage { payments: Payment[]; total: number; page: number; size: number; totals: Record<PayState, Sum>; old: Sum }

export const DUE_FROM = { invoice: "Printed on the invoice", contract: "From the contract", you: "Entered by you", guess: "Estimated: 30 days after the invoice" };
export function payState(p: Payment): [string, Tone] {
  const n = p.days_left ?? 0;
  if (p.state === "paid") return [`Paid ${p.paid_on ? day(p.paid_on).replace(/^(Today|Yesterday)$/, (x) => x.toLowerCase()) : ""}`, "good"];
  if (p.state === "on_hold") return ["On hold", "bad"];
  if (p.state === "unknown") return ["No due date", "plain"];
  if (p.state === "overdue") return [`${plural(-n, "day")} late`, "bad"];
  return [n === 0 ? "Due today" : n === 1 ? "Due tomorrow" : `Due in ${n} days`, p.state === "due_soon" ? "warn" : "plain"];
}

/* ---------- contracts ---------- */
export interface Contract {
  doc_id: number; name: string; superseded: boolean; vendor: string | null; start: string | null; end: string | null; first_end: string | null;
  notice_days: number | null; renews_months: number | null; payment_days: number | null; max_increase: number | null;
  cancel_by: string | null; state: "active" | "renewing" | "ended" | "unknown"; corrected: string[]; prices?: { what: string; price: number }[];
}
const daysTo = (date: string) => Math.round((new Date(date + "T00:00").getTime() - new Date(new Date().toDateString()).getTime()) / 86_400_000);
export function contractState(c: Contract, near = 30): [string, Tone] {
  if (c.superseded) return ["Replaced", "plain"];
  if (c.state === "unknown") return ["No end date found", "warn"];
  if (c.state === "ended") return ["Ended", "plain"];
  if (c.state === "renewing") return [`Renews after ${dateText(c.end)}`, "info"];
  if (c.cancel_by) return daysTo(c.cancel_by) <= near ? [`Give notice by ${dateText(c.cancel_by)}`, "warn"] : ["Active", "good"];
  return daysTo(c.end!) <= near ? [`Ends in ${plural(daysTo(c.end!), "day")}`, "warn"] : ["Active", "good"];
}

/* ---------- the rest ---------- */
export interface Found { page: number; text: string }
export interface LibraryDoc extends Doc { tags: string[]; found: Found[] }
export interface Library { total: number; page: number; size: number; kinds: Partial<Record<Kind, number>>; documents: LibraryDoc[] }
export interface Filters { q: string; kind: string; status: string; vendor: string; tag: string; start: string; end: string; sort: string }
export interface Report {
  invoices: number; total: number; tax: number; possible_duplicates: { invoices: number; total: number };
  rises: { vendor: string; month: string; total: number; usual: number; times: number }[];
  gst: { month: string; vendor: string; gstin: string | null; invoices: number; before_tax: number; tax: number; total: number; unclear: string[] }[];
}
export interface Today { items: { kind: string; doc_id: number; title: string; text: string; tone: Tone; on: string | null }[]; counts: Record<"payment" | "contract" | "alert" | "failed" | "review", number> }
export interface Binned { id: number; name: string; filename: string; kind: Kind; deleted_at: string; erased_on: string }
export interface Backups { folder: string; keep: number; problem: string; same_drive: boolean; backups: { name: string; bytes: number; at: string }[] }
export interface Mailbox { connected: boolean; problem: string; host?: string; port?: number; username?: string; folder?: string; only_from?: string[]; checked?: string | null; imported?: number }
export interface Storage { used: Record<"documents" | "database" | "search" | "history" | "backups" | "models", number>; total: number; free: number; disk: number }
export interface Problems { file: string; problems: { at: string; level: string; text: string; details: string }[] }
export interface FoundChat { id: string; title: string; last_at: string; turn_id: number | null; text: string; matches: number }
export interface Phone { open: boolean; link?: string; qr?: string; received?: number; seconds_left?: number }

const query = (x: object) => new URLSearchParams(Object.entries(x).filter(([, v]) => v !== "").map(([k, v]) => [k, String(v)])).toString();
const nextPage = (last: { page: number; size: number; total: number }) => (last.page * last.size < last.total ? last.page + 1 : undefined);

export const m = {
  payments: (state: string, vendor: string) => infiniteQueryOptions({
    queryKey: ["payments", state, vendor], queryFn: ({ pageParam: page }) => api<PaymentPage>(`/payments?${query({ state, vendor, page })}`),
    initialPageParam: 1, getNextPageParam: nextPage, placeholderData: keepPreviousData,
  }),
  payment: (id: number) => queryOptions({ queryKey: ["payment", id], queryFn: () => api<Payment | null>(`/payments/${id}`) }),
  contracts: queryOptions({ queryKey: ["contracts"], queryFn: () => api<Contract[]>("/contracts") }),
  contract: (id: number) => queryOptions({ queryKey: ["contract", id], queryFn: () => api<Contract | null>(`/contracts/${id}`) }),
  library: (f: Filters) => infiniteQueryOptions({
    queryKey: ["library", f], queryFn: ({ pageParam: page }) => api<Library>(`/library?${query({ ...f, page })}`),
    initialPageParam: 1, getNextPageParam: nextPage, placeholderData: keepPreviousData,
  }),
  tags: queryOptions({ queryKey: ["tags"], queryFn: () => api<{ name: string; documents: number }[]>("/tags") }),
  tagsOf: (id: number) => queryOptions({ queryKey: ["tags", id], queryFn: () => api<string[]>(`/documents/${id}/tags`) }),
  report: (start: string, end: string) => queryOptions({ queryKey: ["report", start, end], queryFn: () => api<Report>(`/reports?${query({ start, end })}`), placeholderData: keepPreviousData }),
  today: queryOptions({ queryKey: ["today"], queryFn: () => api<Today>("/today") }),
  bin: queryOptions({ queryKey: ["bin"], queryFn: () => api<Binned[]>("/bin") }),
  backups: queryOptions({ queryKey: ["backups"], queryFn: () => api<Backups>("/backups") }),
  mailbox: queryOptions({ queryKey: ["mailbox"], queryFn: () => api<Mailbox>("/mailbox") }),
  storage: queryOptions({ queryKey: ["storage"], queryFn: () => api<Storage>("/storage") }),
  problems: queryOptions({ queryKey: ["problems"], queryFn: () => api<Problems>("/errors") }),
  reminders: queryOptions({ queryKey: ["reminders"], queryFn: () => api<{ payment_days: number; contract_days: number }>("/reminders") }),
  runHistory: queryOptions({ queryKey: ["run-history"], queryFn: () => api<{ folder: string; encrypted: boolean }>("/run-history") }),
  autostart: queryOptions({ queryKey: ["autostart"], queryFn: () => api<{ available: boolean; on: boolean; in_background: boolean }>("/autostart") }),
  chatSearch: (text: string) => queryOptions({ queryKey: ["chat-search", text], queryFn: () => api<FoundChat[]>(`/chat-search?${query({ q: text })}`), enabled: text.length > 1, placeholderData: keepPreviousData }),
};

/** Today as 2026-12-04, in this computer's time zone. */
export const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
export { query };
