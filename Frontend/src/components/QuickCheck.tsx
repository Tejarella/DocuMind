import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { q, useRefresh } from "../api";
import { doubtful, FIELDS, plural } from "../format";
import { useToast } from "../overlays";
import type { Box, FullDoc, Invoice } from "../types";
import { Problem, Skeleton } from "../ui";
import { fieldValue, LineItems, useCheckForm } from "./checkForm";

/** The doubtful fields of an invoice: a cut-out of the page next to what was read from it. */
export function QuickCheck({ id, onDone }: { id: number; onDone: () => void }) {
  const { data, error } = useQuery(q.doc(id));
  if (error) return <Problem error={error} />;
  return data?.invoice ? <Fields d={data} inv={data.invoice} onDone={onDone} /> : <Skeleton rows={2} />;
}

function Fields({ d, inv, onDone }: { d: FullDoc; inv: Invoice; onDone: () => void }) {
  const toast = useToast(), refresh = useRefresh();
  const low = doubtful(d, inv);
  const [all, setAll] = useState(false);
  const check = useCheckForm(d, inv, async (fixed) => {
    toast(fixed ? `Approved, with ${plural(fixed, "correction")} saved` : "Approved");
    onDone();
    await refresh();
  });
  return (
    <form className="quick-check" {...check.form}>
      {FIELDS.map(([f, label]) => {
        const why = check.why(f), at = inv.boxes[f];
        if (!low.includes(f) && !all) return <input key={f} type="hidden" name={f} value={fieldValue(inv, f)} />;
        return (
          <div key={f} className={`check-field${why ? " low" : ""}`}>
            <label htmlFor={`c-${d.id}-${f}`}>{label}</label>
            {at ? <Cutout id={d.id} at={at} /> : <span className="cutout none muted small">Not found on the page</span>}
            <input id={`c-${d.id}-${f}`} name={f} className="input" defaultValue={fieldValue(inv, f)} required={f !== "gstin"} aria-describedby={why ? `cw-${d.id}-${f}` : undefined} />
            {why && <p id={`cw-${d.id}-${f}`} className="small warn-text">Please check: {why}.</p>}
          </div>
        );
      })}
      {(check.checkRows || all) && <LineItems inv={inv} edit />}
      {(check.checkRows || all) && check.sums}
      {check.error}
      <div className="row wrap">
        {check.button("small-btn")}
        {low.length < FIELDS.length && <button type="button" className="btn small-btn" onClick={() => setAll(!all)}>{all ? "Only the doubtful ones" : "Show everything"}</button>}
        <Link className="btn small-btn" to={`/documents/${d.id}`}>Open the page</Link>
      </div>
    </form>
  );
}

/** The part of the page where a field stands, cut out of the picture of the page. */
function Cutout({ id, at }: { id: number; at: Box }) {
  const frame = useRef<HTMLSpanElement>(null);
  const [img, setImg] = useState<{ w: number; h: number; width: number } | null>(null);
  const [left, top, right, bottom] = at.box;
  const height = 46;
  let style = {};
  if (img) {
    // As large as fits, with some of the page around it.
    const w = (right - left) * img.w, h = (bottom - top) * img.h, scale = Math.min(height / (h * 1.9), img.width / (w * 1.12));
    style = { width: img.w * scale, left: Math.min(0, img.width * 0.04 - left * img.w * scale), top: (height - h * scale) / 2 - top * img.h * scale, opacity: 1 };
  }
  return (
    <span className="cutout" ref={frame} style={{ height }}>
      <img src={`/api/documents/${id}/pages/${at.page}`} alt="The same place on the page" style={style} onLoad={(e) => setImg({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight, width: frame.current!.clientWidth })} />
    </span>
  );
}
