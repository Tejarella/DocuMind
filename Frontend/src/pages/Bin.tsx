import { useQuery } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { Link } from "react-router";
import { api, useRefresh } from "../api";
import { dateText, dayInText, kindName } from "../format";
import { m, type Binned } from "../more";
import { Confirm, useAction, useToast } from "../overlays";
import { Empty, Icon, Page, Paper, Problem, Skeleton } from "../ui";

export function Bin() {
  const { data, error, refetch } = useQuery(m.bin);
  const refresh = useRefresh(), toast = useToast();
  const [erasing, setErasing] = useState<Binned | null>(null);
  const keep = useCallback(() => setErasing(null), []);
  const back = useAction((b: Binned) => api(`/bin/${b.id}/restore`, "POST"), async (_, b) => { toast(`${b.name} is back`); await refresh(); });
  const erase = useAction((b: Binned) => api(`/bin/${b.id}`, "DELETE"), async () => { keep(); toast("Deleted for good"); await refresh(); }, true);
  return (
    <Page title="Bin" note="Deleted documents wait here for 30 days. They aren't used in answers or totals." actions={<Link className="btn" to="/documents"><Icon name="back" />Documents</Link>}>
      {error ? <Problem error={error} retry={() => void refetch()} /> : !data ? <Skeleton /> : !data.length ? <Empty icon="trash" title="The bin is empty" /> : (
        <div className="card">{data.map((b) => (
          <div className="item still" key={b.id}>
            <Paper kind={b.kind} /><div><b className="clip">{b.name}</b><p className="muted small">{kindName(b.kind)}, deleted {dayInText(b.deleted_at)}. Kept until {dateText(b.erased_on)}.</p></div>
            <button className="btn small-btn" disabled={back.isPending} onClick={() => back.mutate(b)}><Icon name="refresh" />Put back</button>
            <button className="icon-btn" aria-label={`Delete ${b.name} for good`} title="Delete for good" onClick={() => { erase.reset(); setErasing(b); }}><Icon name="trash" /></button>
          </div>
        ))}</div>
      )}
      {erasing && <Confirm title="Delete for good?" text={`${erasing.name} can't be brought back after this.`} button="Delete for good" busy={erase.isPending} error={erase.error} onYes={() => erase.mutate(erasing)} onClose={keep} />}
    </Page>
  );
}
