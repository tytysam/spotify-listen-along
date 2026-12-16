import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router";
import type { ClientMsg } from "../../shared/protocol";
import type { RoomSummary } from "../../shared/types";
import { useSession } from "../App";
import { AddToQueue } from "../components/AddToQueue";
import { AutoDj } from "../components/AutoDj";
import { Chat } from "../components/Chat";
import { History } from "../components/History";
import { NowPlaying } from "../components/NowPlaying";
import { People } from "../components/People";
import { PlayerPanel } from "../components/PlayerPanel";
import { Queue } from "../components/Queue";
import { ApiError, getRoom, loginUrl } from "../lib/api";
import { RoomSocket } from "../lib/room-socket";
import { useRoom } from "../store";
import { NotFound } from "./NotFound";

export function Room() {
  const { slug = "" } = useParams();
  const { user } = useSession();
  const [room, setRoom] = useState<RoomSummary | null | "missing">(null);

  useEffect(() => {
    if (!user) return;
    setRoom(null);
    getRoom(slug)
      .then(setRoom)
      .catch((e) => setRoom(e instanceof ApiError && e.status === 404 ? "missing" : null));
  }, [slug, user]);

  if (user === undefined) return <p className="muted">Loading…</p>;
  if (user === null) {
    return (
      <section className="empty-state">
        <h1 className="section-title">You've been invited to a listening room</h1>
        <p className="muted">Log in with Spotify (Premium) to join.</p>
        <a className="btn btn-spotify btn-lg" href={loginUrl()}>
          Log in with Spotify
        </a>
      </section>
    );
  }
  if (room === "missing") return <NotFound what="room" />;
  if (!room) return <p className="muted">Finding the room…</p>;
  return <LiveRoom room={room} />;
}

function LiveRoom({ room }: { room: RoomSummary }) {
  const socketRef = useRef<RoomSocket | null>(null);
  const { status, error, apply, setStatus, setClock, clearError, reset } = useRoom();
  const [tab, setTab] = useState<"queue" | "history">("queue");

  useEffect(() => {
    const socket = new RoomSocket(room.slug, apply, setStatus);
    socketRef.current = socket;
    setClock(socket.now);
    socket.connect();
    return () => {
      socket.close();
      socketRef.current = null;
      reset();
    };
  }, [room.slug, apply, setStatus, setClock, reset]);

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(clearError, 4000);
    return () => clearTimeout(t);
  }, [error, clearError]);

  const send = (msg: ClientMsg) => socketRef.current?.send(msg) ?? false;

  return (
    <div className="room">
      <div className="room-head">
        <h1 className="section-title">{room.name}</h1>
        <CopyLink />
        {status !== "open" && <span className="status-pill">{status === "connecting" ? "Connecting…" : "Reconnecting…"}</span>}
      </div>
      {error && <p className="banner banner-error">{error.message}</p>}

      <NowPlaying send={send} />

      <div className="room-grid">
        <div className="room-main">
          <AddToQueue send={send} />
          <div className="segmented segmented-2 room-tabs" role="tablist" aria-label="Room view">
            <button role="tab" aria-selected={tab === "queue"} className={`seg ${tab === "queue" ? "is-on" : ""}`} onClick={() => setTab("queue")}>
              Up next
            </button>
            <button role="tab" aria-selected={tab === "history"} className={`seg ${tab === "history" ? "is-on" : ""}`} onClick={() => setTab("history")}>
              History
            </button>
          </div>
          {tab === "queue" ? <Queue send={send} /> : <History slug={room.slug} send={send} />}
        </div>
        <aside className="room-side">
          <PlayerPanel />
          <AutoDj send={send} />
          <People />
          <Chat send={send} />
        </aside>
      </div>
    </div>
  );
}

function CopyLink() {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="btn btn-ghost btn-sm"
      onClick={async () => {
        await navigator.clipboard.writeText(location.href);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? "Link copied" : "Copy invite link"}
    </button>
  );
}
