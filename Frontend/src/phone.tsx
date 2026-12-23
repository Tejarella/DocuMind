import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, q } from "./api";
import { plural } from "./format";
import type { Phone } from "./more";
import { ErrorText, Icon, Skeleton } from "./ui";

/** A QR code that lets a phone on the same Wi-Fi send photos here. The address closes with this window, or after ten minutes. */
export function FromPhone() {
  const [on, setOn] = useState(false);
  return on ? <PhoneCode onClose={() => setOn(false)} /> : <button className="btn phone-btn" onClick={() => setOn(true)}><Icon name="phone" />Take photos with your phone</button>;
}

function PhoneCode({ onClose }: { onClose: () => void }) {
  const client = useQueryClient();
  const begun = useRef<Promise<Phone> | null>(null);
  const { data: p, error } = useQuery({
    queryKey: ["phone"], gcTime: 0, staleTime: Infinity, retry: false, refetchInterval: (x) => (x.state.data?.open ? 2000 : false),
    queryFn: () => (begun.current ? api<Phone>("/phone") : (begun.current = api<Phone>("/phone", "POST"))),
  });
  useEffect(() => () => { if (begun.current) void begun.current.then(() => api("/phone", "DELETE")).catch(() => {}); }, []);
  const received = p?.received ?? 0;
  useEffect(() => { if (received) void client.invalidateQueries({ queryKey: q.docs.queryKey }); }, [received, client]);
  if (error) return <><ErrorText error={error} /><button className="btn phone-btn" onClick={onClose}>Close</button></>;
  if (!p) return <Skeleton rows={1} />;
  if (!p.open) return <p className="muted small after-zone">The code has expired. <button className="link" onClick={onClose}>Start again</button></p>;
  return (
    <div className="phone-code">
      <img src={p.qr} alt="QR code for your phone" />
      <div>
        <b>Point your phone's camera at this code</b>
        <p className="muted small">Your phone has to be on the same Wi-Fi as this computer. Use your own Wi-Fi, not a public one. The code works for {plural(Math.ceil((p.seconds_left ?? 0) / 60), "more minute", "more minutes")}.</p>
        <p className="small" role="status">{received ? <span className="good-text">{plural(received, "document")} received</span> : <span className="muted">Waiting for your photos…</span>}</p>
        <details className="small"><summary>Nothing opens on the phone?</summary><p className="muted">If Windows asks about Python, allow it on private networks. You can also type this address: <code>{p.link}</code></p></details>
        <button className="btn small-btn" onClick={onClose}>Done</button>
      </div>
    </div>
  );
}
