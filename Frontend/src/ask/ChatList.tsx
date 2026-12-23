import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useDeferredValue, useState } from "react";
import { Link, useNavigate } from "react-router";
import { api, q } from "../api";
import { daysAgo } from "../format";
import { m } from "../more";
import { Confirm, Menu, useAction } from "../overlays";
import type { ChatInfo } from "../types";
import { Icon, Problem } from "../ui";
import { useAsk } from "./state";

const when = (c: ChatInfo) => { const n = daysAgo(c.last_at); return n < 1 ? "Today" : n < 2 ? "Yesterday" : n < 7 ? "Last 7 days" : n < 30 ? "Last 30 days" : "Older"; };

export function ChatList({ current, onPick }: { current: string | null; onPick?: () => void }) {
  const { data, error, refetch } = useQuery(q.chats);
  const { live } = useAsk();
  const [text, setText] = useState("");
  const words = useDeferredValue(text.trim());
  const inside = useQuery(m.chatSearch(words)).data?.filter((c) => c.text) ?? [];           // found in a question or an answer
  const shown = (data ?? []).filter((c) => c.title.toLowerCase().includes(text.trim().toLowerCase()));
  return (
    <div className="chat-list">
      <Link className="btn new-chat" to="/ask" onClick={onPick}><Icon name="plus" />New chat</Link>
      {(data?.length ?? 0) > 1 && <input className="input" type="search" placeholder="Search your chats" aria-label="Search your chats" value={text} onChange={(e) => setText(e.target.value)} />}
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
        {words.length > 1 && inside.length > 0 && (
          <section>
            <h3>In questions and answers</h3>
            {inside.map((c) => <Link key={c.id} className="chat-found small" to={`/ask/${c.id}`} onClick={onPick}><b className="clip">{c.title}</b><span className="muted">{c.text.startsWith(c.title) ? c.text.slice(c.title.length) : c.text}</span></Link>)}
          </section>
        )}
        {data && !shown.length && !(words.length > 1 && inside.length) && <p className="muted small none">{data.length ? "No chat has these words." : "Your chats will appear here."}</p>}
      </nav>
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
        [{ text: "Rename", icon: "edit", onClick: () => setNaming(true) }, { text: "Save as Word", icon: "download", onClick: () => location.assign(`/api/chats/${chat.id}/answers.docx`) }], [{ text: "Delete", icon: "trash", danger: true, onClick: () => { remove.reset(); setDeleting(true); } }],
      ]} />
      {deleting && <Confirm title="Delete this chat?" text={`“${chat.title}” and its answers will be removed for good. Your documents stay.`} button="Delete" busy={remove.isPending} error={remove.error} onYes={() => remove.mutate()} onClose={keep} />}
    </>
  );
}
