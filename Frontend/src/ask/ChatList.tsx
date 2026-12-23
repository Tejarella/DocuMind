import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { Link, useNavigate } from "react-router";
import { api, q } from "../api";
import { daysAgo } from "../format";
import { Confirm, Menu, useAction } from "../overlays";
import type { ChatInfo } from "../types";
import { Icon, Problem } from "../ui";
import { useAsk } from "./state";

const when = (c: ChatInfo) => { const n = daysAgo(c.last_at); return n < 1 ? "Today" : n < 2 ? "Yesterday" : n < 7 ? "Last 7 days" : n < 30 ? "Last 30 days" : "Older"; };

export function ChatList({ current, onPick }: { current: string | null; onPick?: () => void }) {
  const { data, error, refetch } = useQuery(q.chats);
  const { live } = useAsk();
  const [text, setText] = useState("");
  const shown = (data ?? []).filter((c) => c.title.toLowerCase().includes(text.trim().toLowerCase()));
  return (
    <div className="chat-list">
      <Link className="btn new-chat" to="/ask" onClick={onPick}><Icon name="plus" />New chat</Link>
      {(data?.length ?? 0) > 6 && <input className="input" type="search" placeholder="Find a chat" aria-label="Find a chat" value={text} onChange={(e) => setText(e.target.value)} />}
      {error && <Problem error={error} retry={() => void refetch()} />}
      <nav aria-label="Saved chats">
        {[...Map.groupBy(shown, when)].map(([name, chats]) => (
          <section key={name}>
            <h3>{name}</h3>
            {chats.map((c) => (
              <div key={c.id} className={`chat-item${c.id === current ? " active" : ""}`}>
                <Link to={`/ask/${c.id}`} onClick={onPick} aria-current={c.id === current ? "page" : undefined} title={c.title}><span className="clip">{c.title}</span></Link>
                {live.some((t) => t.chatId === c.id && !t.result) ? <i className="working" title="Writing an answer" /> : <ChatMenu chat={c} current={c.id === current} />}
              </div>
            ))}
          </section>
        ))}
      </nav>
      {data && !shown.length && <p className="muted small none">{data.length ? "No chat has this in its name." : "Your chats will appear here."}</p>}
    </div>
  );
}

/** Rename or delete a chat. */
export function ChatMenu({ chat, current }: { chat: { id: string; title: string }; current: boolean }) {
  const client = useQueryClient(), go = useNavigate();
  const [deleting, setDeleting] = useState(false), [naming, setNaming] = useState(false);
  const keep = useCallback(() => setDeleting(false), []);
  const again = () => client.invalidateQueries({ queryKey: ["chats"] });
  const remove = useAction(() => api(`/chats/${chat.id}`, "DELETE"), () => {
    setDeleting(false);
    if (current) void go("/ask");
    void again();
  }, true);
  const rename = useAction((title: string) => api(`/chats/${chat.id}`, "PATCH", { title }), (_, title) => {
    client.setQueryData(q.chat(chat.id).queryKey, (c) => c && { ...c, title });
    void again();
  });
  const save = (title: string) => { setNaming(false); if (title.trim() && title.trim() !== chat.title) rename.mutate(title.trim()); };
  return (
    <>
      {naming && (
        <input className="input naming" autoFocus defaultValue={chat.title} maxLength={80} aria-label="New name" onFocus={(e) => e.target.select()} onBlur={(e) => save(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.currentTarget.value = chat.title; e.currentTarget.blur(); } }} />
      )}
      <Menu label={`More for ${chat.title}`} side="right" groups={[
        [{ text: "Rename", icon: "edit", onClick: () => setNaming(true) }], [{ text: "Delete", icon: "trash", danger: true, onClick: () => { remove.reset(); setDeleting(true); } }],
      ]} />
      {deleting && <Confirm title="Delete this chat?" text={`“${chat.title}” and its answers will be removed for good. Your documents stay.`} button="Delete" busy={remove.isPending} error={remove.error} onYes={() => remove.mutate()} onClose={keep} />}
    </>
  );
}
