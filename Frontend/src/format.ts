import type { Doc, FieldName, Invoice, Kind } from "./types";

export const rupees = (n: number | null | undefined) =>
  n == null ? "" : "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const duration = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);

export const clock = (t: string) => new Date(t).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });

export function day(t: string): string {
  const d = new Date(t), now = new Date();
  const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const ago = Math.round((midnight(now) - midnight(d)) / 86_400_000);
  if (ago === 0) return "Today";
  if (ago === 1) return "Yesterday";
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

/** The same, inside a sentence: "added today". */
export const dayInText = (t: string) => day(t).replace(/^(Today|Yesterday)$/, (x) => x.toLowerCase());
/** Dates are kept as 2026-12-04 and shown as 04-12-2026, the way invoices print them. */
export const dayFirst = (date: string | null) => date && date.replace(/^(\d{4})-(\d\d)-(\d\d)$/, "$3-$2-$1");

export const fileSize = (bytes: number) => (bytes < 1_048_576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`);
export const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
export const kindName = (k: Kind) => (k ? k[0].toUpperCase() + k.slice(1) : "Document");

export const FIELDS: [FieldName, string][] = [
  ["vendor", "Vendor"], ["gstin", "GSTIN"], ["invoice_no", "Invoice no."], ["invoice_date", "Date"], ["total", "Total"],
];

/** The fields the server named when it asked for a person, such as "Needs a person: gstin, invoice no". */
function namedFields(d: Pick<Doc, "steps">): FieldName[] {
  const note = d.steps.find((s) => s.title === "Confidence")?.note ?? "";
  const names = note.startsWith("Needs a person:") ? note.slice(15).split(",").map((x) => x.trim().replaceAll(" ", "_")) : [];
  return FIELDS.map(([f]) => f).filter((f) => names.includes(f));
}

/** The fields a person should look at. An admin can change the limit, so what the server named comes first. */
export function doubtful(d: Pick<Doc, "steps" | "status">, inv: Invoice): FieldName[] {
  if (d.status !== "in_review") return [];
  const named = namedFields(d);
  return named.length ? named : FIELDS.map(([f]) => f).filter((f) => inv.confidence[f] < 0.8);
}

export type Tone = "good" | "warn" | "bad" | "info" | "plain";
export function statusOf(d: Doc): [string, Tone] {
  if (d.status === "queued") return ["Waiting", "info"];
  if (d.status === "processing") return ["Reading", "info"];
  if (d.status === "failed") return ["Couldn't be read", "bad"];
  if (d.status === "in_review") return ["Needs checking", "warn"];
  if (d.superseded) return ["Superseded", "plain"];
  if (d.flags.length) return [d.flags[0], "bad"];
  if (d.on_hold) return ["On hold", "bad"];
  if (d.high_risk) return [plural(d.high_risk, "high risk"), "bad"];
  return ["Ready", "good"];
}
export function reasonFor(d: Doc): string {
  if (d.status === "failed") return d.error;
  if (d.status === "in_review") {
    const named = namedFields(d);
    return named.length ? `Check: ${FIELDS.filter(([f]) => named.includes(f)).map(([, label]) => label).join(", ")}` : "Some fields need checking";
  }
  if (d.flags.length) return d.flags.length > 1 ? d.flags.join(", ") : "This invoice doesn't fit the vendor's usual pattern";
  return "Some clauses in this contract could cost you";
}

/** How far along a document is, from 0 to 1. Each kind of document has a different number of steps. */
export function progress(d: Doc): number {
  if (d.status === "ready" || d.status === "in_review") return 1;
  const total = d.kind === "invoice" || !d.kind ? 8 : d.kind === "contract" ? 5 : 4;
  return Math.min(0.95, d.steps.filter((s) => s.state !== "run").length / total);
}
