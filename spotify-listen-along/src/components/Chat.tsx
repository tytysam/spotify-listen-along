import { useEffect, useRef, useState, type FormEvent } from "react";
import { CHAT_MAX_LENGTH, type ClientMsg } from "../../shared/protocol";
import { useSession } from "../App";
import { useRoom } from "../store";
import { Avatar } from "./Avatar";

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function Chat({ send }: { send: (msg: ClientMsg) => boolean }) {
  const { user } = useSession();
  const chat = useRoom((s) => s.chat);
  const [text, setText] = useState("");
  const listRef = useRef<HTMLOListElement>(null);
  const stickToBottom = useRef(true);
  // Only messages that arrive while you're here pop in; the backlog just appears.
  const mountedAt = useRef(Date.now());

  // Follow new messages unless the reader has scrolled up.
  useEffect(() => {
    const el = listRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [chat]);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    if (send({ type: "chat.send", text: t })) {
      setText("");
      stickToBottom.current = true;
    }
  };

  return (
    <section className="card chat">
      <h2 className="card-title">Chat</h2>
      <ol
        className="chat-list"
        ref={listRef}
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget;
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {chat.length === 0 && <li className="muted small">No messages yet. Say hi 👋</li>}
        {chat.map((m, i) => {
          const sameAsPrev = chat[i - 1]?.user.id === m.user.id && m.at - chat[i - 1]!.at < 5 * 60_000;
          return (
            <li key={m.id} className={`chat-msg ${m.user.id === user?.id ? "is-mine" : ""} ${sameAsPrev ? "is-cont" : ""} ${m.at > mountedAt.current ? "is-new" : ""}`}>
              {!sameAsPrev && (
                <div className="chat-meta">
                  <Avatar user={m.user} size={18} />
                  <span className="chat-name">{m.user.name}</span>
                  <span className="muted small">{time(m.at)}</span>
                </div>
              )}
              <p className="chat-text">{m.text}</p>
            </li>
          );
        })}
      </ol>
      <form className="chat-form" onSubmit={onSubmit}>
        <input className="input" placeholder="Message the room" value={text} maxLength={CHAT_MAX_LENGTH} onChange={(e) => setText(e.target.value)} aria-label="Chat message" />
        <button className="btn btn-sm" disabled={!text.trim()}>
          Send
        </button>
      </form>
    </section>
  );
}
