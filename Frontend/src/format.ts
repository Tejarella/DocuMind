import type { Doc, FieldName, Flag, Invoice, Kind, Unit } from "./types";

/* ---------- numbers ---------- */
/** ₹1,23,456 or ₹1,23,456.50 */
export function rupees(n: number | null | undefined): string {
  if (n == null) return "";
  const digits = Number.isInteger(n) ? 0 : 2;
  return `${n < 0 ? "-" : ""}₹${Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}
export const count = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 2 });
export const plural = (n: number, one: string, many = one + "s") => `${count(n)} ${n === 1 ? one : many}`;
export const amount = (n: number, unit: Unit) => (unit === "money" ? rupees(n) : plural(n, unit === "units" ? "unit" : "invoice"));

/** Short numbers for the side of a chart: ₹50K, ₹1.5 L, ₹2 Cr. `top` is the largest one, so that all are written the same way. */
export function short(n: number, unit: Unit, top: number): string {
  const [by, letter] = top >= 1e7 ? [1e7, " Cr"] : top >= 1e5 ? [1e5, " L"] : top >= 1e4 ? [1e3, "K"] : [1, ""];
  return n === 0 ? "0" : `${unit === "money" ? "₹" : ""}${(n / by).toLocaleString("en-IN", { maximumFractionDigits: 2 })}${letter}`;
}

/** Round numbers from 0 to just above `top`, for the lines behind a chart. */
export function ticks(top: number, whole: boolean): number[] {
  const rough = top / 4 || 1, size = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(whole ? 1 : 0, [1, 2, 2.5, 5, 10].map((x) => x * size).find((x) => x >= rough && (!whole || Number.isInteger(x)))!);
  return Array.from({ length: Math.ceil(top / step || 1) + 1 }, (_, i) => i * step);
}

export const fileSize = (bytes: number) => (bytes < 1_048_576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`);
export const duration = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);

/* ---------- dates ---------- */
export const clock = (t: string) => new Date(t).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });
const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
export const daysAgo = (t: string) => Math.round((midnight(new Date()) - midnight(new Date(t))) / 86_400_000);

export function day(t: string): string {
  const d = new Date(t), ago = daysAgo(t);
  if (ago === 0) return "Today";
  if (ago === 1) return "Yesterday";
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}
/** The same, inside a sentence: "added today". */
export const dayInText = (t: string) => day(t).replace(/^(Today|Yesterday)$/, (x) => x.toLowerCase());
/** Invoices keep dates as 2026-12-04. In a form they read 04-12-2026, the way invoices print them. */
export const dayFirst = (date: string | null) => date && date.replace(/^(\d{4})-(\d\d)-(\d\d)$/, "$3-$2-$1");
/** 2026-12-04 as "4 Dec 2026". */
export const dateText = (date: string | null) => (date ? new Date(date + "T00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "");
/** 2026-10 as "October 2026", or "Oct". */
export const monthText = (month: string, style: "long" | "short" = "long") =>
  new Date(month + "-01T00:00").toLocaleDateString("en-IN", style === "long" ? { month: "long", year: "numeric" } : { month: "short" });

/* ---------- words ---------- */
export const capital = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : "");
export const kindName = (k: Kind) => capital(k) || "Document";
export const join = (items: string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/* ---------- documents ---------- */
export const FIELDS: [FieldName, string][] = [
  ["vendor", "Vendor"], ["gstin", "GSTIN"], ["invoice_no", "Invoice no."], ["invoice_date", "Date"], ["total", "Total"],
];

/** The fields the server named when it asked for a person, such as "Needs a person: gstin, invoice no". */
function namedFields(d: Pick<Doc, "steps">): FieldName[] {
  const note = d.steps.find((s) => s.title === "Confidence")?.note ?? "";
  const names = note.startsWith("Needs a person:") ? note.slice(15).split(",").map((x) => x.trim().replaceAll(" ", "_")) : [];
  return FIELDS.map(([f]) => f).filter((f) => names.includes(f));
}

/** The fields a person should look at. The limit can be changed in the settings, so what the server named comes first. */
export function doubtful(d: Pick<Doc, "steps" | "status">, inv: Invoice): FieldName[] {
  if (d.status !== "in_review") return [];
  const named = namedFields(d);
  return named.length ? named : FIELDS.map(([f]) => f).filter((f) => inv.confidence[f] < 0.8);
}

/** Why a field is in doubt. */
export const doubt = (inv: Invoice, f: FieldName) =>
  inv.checks.find((c) => !c.ok && c.fields.includes(f))?.detail
  ?? (inv[f] == null ? "it wasn't found on the page" : inv.boxes[f] ? "the text was hard to read" : "it couldn't be matched to the page");

/** What waits for a person. Risky contracts are listed too, but they stay until a newer version replaces them, so they aren't counted as waiting. */
export function waiting(docs: Doc[] = [], flags: Flag[] = []) {
  const check = docs.filter((d) => d.status === "in_review").length, alerts = flags.filter((f) => f.status === "open").length;
  return { check, alerts, total: check + alerts, risky: docs.filter((d) => d.status === "ready" && !d.superseded && d.risks.high > 0).length };
}

export type Tone = "good" | "warn" | "bad" | "info" | "plain";
export function statusOf(d: Doc): [string, Tone] {
  if (d.status === "queued") return ["Waiting", "info"];
  if (d.status === "processing") return ["Reading", "info"];
  if (d.status === "failed") return ["Couldn't be read", "bad"];
  if (d.status === "in_review") return ["Needs checking", "warn"];
  if (d.superseded) return ["Replaced", "plain"];
  if (d.flags.length) return [d.flags[0], "bad"];
  if (d.on_hold) return ["On hold", "bad"];
  if (d.risks.high) return [plural(d.risks.high, "high risk"), "bad"];
  return ["Ready", "good"];
}

const NOW: Record<string, string> = {
  "Read text": "Reading the text", "Masked personal data": "Hiding personal data", "Identified type": "Finding out what it is", "Extracted fields": "Picking out the fields",
  "Checked the numbers": "Checking the numbers", Confidence: "Deciding if you should look at it", "Compared with past invoices": "Comparing with earlier invoices",
  "Scored clauses": "Looking for risky clauses", "Added to search": "Getting it ready for questions",
};
/** A step while it is going on. The server names steps the way they read afterwards. */
export const stepNow = (title?: string) => (title ? NOW[title] ?? title : "Starting to read");

/** What a document turned out to be, in a few words. */
export function describe(d: Doc): string {
  if (d.status === "failed") return d.error;
  if (d.status === "queued") return "Waiting for its turn";
  if (d.status === "processing") return stepNow(d.steps.at(-1)?.title);
  if (d.status === "in_review") {
    const named = namedFields(d);
    return named.length ? `Check: ${FIELDS.filter(([f]) => named.includes(f)).map(([, label]) => label).join(", ")}` : "Some fields need checking";
  }
  if (d.kind === "invoice") return ["Invoice", d.name.includes(d.vendor ?? "") ? "" : d.vendor, rupees(d.total)].filter(Boolean).join(", ");
  const { high, med } = d.risks;
  if (d.kind === "contract") return `Contract, ${high ? plural(high, "high risk") : med ? plural(med, "medium risk") : "no high risks"}`;
  return `${kindName(d.kind)}, ${plural(d.pages, "page")}`;
}

/** How far along a document is, from 0 to 1. Each kind of document has a different number of steps. */
export function progress(d: Doc): number {
  if (d.status === "ready" || d.status === "in_review") return 1;
  const total = d.kind === "invoice" || !d.kind ? 8 : d.kind === "contract" ? 5 : 4;
  return Math.min(0.95, d.steps.filter((s) => s.state !== "run").length / total);
}

/** Saves rows as a spreadsheet file. */
export function downloadCsv(name: string, rows: (string | number | null)[][]) {
  // A spreadsheet would run text starting with = as a formula, and names come from other people's documents.
  const safe = (v: string | number | null) => (typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? "'" + v : String(v ?? ""));
  const cell = (v: string | number | null) => { const t = safe(v); return /[",\n]/.test(t) ? `"${t.replaceAll('"', '""')}"` : t; };
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\ufeff" + rows.map((r) => r.map(cell).join(",")).join("\r\n")], { type: "text/csv" }));
  link.download = `${name}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
