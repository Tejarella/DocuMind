import { Starters } from "../ask/Starters";
import { useChat } from "../ask/state";
import { monthText } from "../format";
import type { ChartData, Widget } from "../types";
import { Attention } from "./Attention";
import { Changes } from "./Changes";
import { Choose, ChooseTwo } from "./Choose";
import { DocumentCards } from "./DocumentCards";
import { Figure } from "./Figure";
import { Invoices } from "./Invoices";
import { Risks } from "./Risks";
import { SpendChart } from "./SpendChart";
import { UploadWidget } from "./UploadWidget";

/** The interactive part of an answer. The server names the widget, and this picks the component for it. */
export function WidgetView({ w }: { w: Widget }) {
  const { send, busy } = useChat()!;
  switch (w.type) {
    case "start": return <Starters />;
    case "upload": return <UploadWidget />;
    case "attention": return <Attention />;
    case "invoices": return <Invoices ids={w.doc_ids} />;
    case "documents": return <DocumentCards ids={w.doc_ids} title={w.title} />;
    case "choose": return <Choose options={w.options} />;
    case "choose_two": return <ChooseTwo ids={w.doc_ids} />;
    case "risks": return <Risks id={w.doc_id} />;
    case "changes": return <Changes older={w.old} newer={w.new} changes={w.changes} />;
    case "figure": return <Figure label={w.label} value={w.value} unit={w.unit} ids={w.doc_ids} />;
    case "chart": return <SpendChart first={w} onPick={busy ? undefined : (label, by) => send(barQuestion(label, by))} />;
    default: return null;                          // a widget from a newer version of the server
  }
}

/** What to ask when someone clicks on a bar. */
export const barQuestion = (label: string, by: ChartData["by"]) =>
  by === "vendor" ? `List the invoices from ${label}` : by === "month" ? `List the invoices in ${monthText(label)}` : `Show spend on ${label} by month`;
