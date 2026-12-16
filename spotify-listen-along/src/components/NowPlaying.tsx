import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { ClientMsg } from "../../shared/protocol";
import { REACTION_EMOJI, type Reaction } from "../../shared/types";
import { useSession } from "../App";
import { useAlbumAccent } from "../lib/album-color";
import { useRoom } from "../store";
import { Avatar } from "./Avatar";

const fmt = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export function NowPlaying({ send }: { send: (msg: ClientMsg) => boolean }) {
  const { user } = useSession();
  const nowPlaying = useRoom((s) => s.nowPlaying);
  const clock = useRoom((s) => s.clock);
  const reactions = useRoom((s) => s.reactions);
  const skip = useRoom((s) => s.skip);
  const seedName = useRoom((s) => s.settings?.seed?.name);
  const isOwner = useRoom((s) => !!user && s.settings?.ownerId === user.id);
  const accent = useAlbumAccent(nowPlaying?.track.albumArt);
  const [, tick] = useState(0);

  useEffect(() => {
    if (!nowPlaying || nowPlaying.pausedAt !== null) return;
    const id = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(id);
  }, [nowPlaying]);

  if (!nowPlaying) {
    return (
      <section className="np np-idle">
        <Glow />
        <div>
          <p className="np-idle-title">Nothing playing</p>
          <p className="muted">Add a song to get things started.</p>
        </div>
      </section>
    );
  }

  const { track, queuedBy, playId } = nowPlaying;
  const paused = nowPlaying.pausedAt !== null;
  const position = Math.max(0, Math.min(track.durationMs, (nowPlaying.pausedAt ?? clock()) - nowPlaying.startedAt));
  const iVoted = !!user && skip.votes.includes(user.id);
  const style = (accent ? { "--accent": accent } : {}) as CSSProperties;

  return (
    <section className={`np ${paused ? "is-paused" : ""}`} style={style} aria-label="Now playing">
      <Glow />
      <FloatingReactions />
      <div className="np-art-wrap">
        {track.albumArt ? (
          <img key={playId} className="np-art is-new" src={track.albumArt} alt="" crossOrigin="anonymous" />
        ) : (
          <div key={playId} className="np-art is-new" />
        )}
      </div>
      <div key={playId} className="np-details is-new">
        <p className="eyebrow np-eyebrow">
          <span className="np-live" aria-hidden />
          {paused ? "Paused" : "Now playing"}
        </p>
        <h2 className="np-track">{track.name}</h2>
        <p className="np-artists">{track.artists.join(", ")}</p>
        <p className="np-by">
          <Avatar user={queuedBy} size={22} />
          {nowPlaying.autoDj ? <>Auto-DJ · from {nowPlaying.autoDj === "seed" ? (seedName ?? "the seed playlist") : "room history"}</> : <>queued by {queuedBy.name}</>}
        </p>
        <div className="np-foot">
          <div className="np-actions">
            <ReactionPicker send={send} />
            <button
              className={`btn btn-sm btn-outline btn-skip ${iVoted ? "is-voted" : ""}`}
              style={{ "--fill": Math.min(1, skip.votes.length / Math.max(1, skip.needed)) } as CSSProperties}
              aria-pressed={iVoted}
              title={iVoted ? "Withdraw your skip vote" : "Vote to skip this track"}
              onClick={() => send({ type: iVoted ? "skip.unvote" : "skip.vote" })}
            >
              <span className="liquid" aria-hidden />
              Skip · {skip.votes.length}/{skip.needed}
            </button>
            {isOwner && (
              <button className="btn btn-sm btn-ghost" title="Skip now (owner)" onClick={() => send({ type: "owner.skip" })}>
                Skip now
              </button>
            )}
          </div>
          <span className="np-times">
            {fmt(position)} / {fmt(track.durationMs)}
          </span>
        </div>
      </div>
      <ProgressLiquid position={position} durationMs={track.durationMs} reactions={reactions} />
    </section>
  );
}

/** Slowly morphing blobs behind the art, tinted by --accent. */
function Glow() {
  return (
    <div className="np-glow" aria-hidden>
      <span className="np-blob np-blob-1" />
      <span className="np-blob np-blob-2" />
      <span className="np-blob np-blob-3" />
    </div>
  );
}

/** The OG's progress line along the card's bottom edge, with a drifting liquid surface and reaction drops. */
function ProgressLiquid({ position, durationMs, reactions }: { position: number; durationMs: number; reactions: Reaction[] }) {
  const pct = (position / durationMs) * 100;
  return (
    <div className="np-progress" role="progressbar" aria-label="Track progress" aria-valuemin={0} aria-valuemax={durationMs} aria-valuenow={position} aria-valuetext={`${fmt(position)} of ${fmt(durationMs)}`}>
      <div className="np-progress-fill" style={{ width: `${pct}%` }} />
      <div className="np-progress-head" style={{ left: `${pct}%` }} aria-hidden>
        {/* A few droplets on different cycles, so the hops shuffle instead of repeating. */}
        <span className="np-head-drop" />
        <span className="np-head-drop" />
        <span className="np-head-drop" />
        <span className="np-head-drop" />
      </div>
      {reactions.map((r) => (
        <span key={r.id} className="np-marker" style={{ left: `${(r.offsetMs / durationMs) * 100}%` }} title={`${r.user.name} ${r.emoji}`} />
      ))}
    </div>
  );
}

/** An "emoji" button that opens the reaction tray. Stays open for repeat reactions; closes on outside click or Esc. */
function ReactionPicker({ send }: { send: (msg: ClientMsg) => boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="react-picker" ref={ref}>
      <button
        className="btn btn-sm btn-outline btn-react"
        aria-expanded={open}
        aria-haspopup="true"
        aria-label="React"
        onClick={() => setOpen((o) => !o)}
      >
        <svg className="btn-react-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M8.5 14.5a4.5 4.5 0 0 0 7 0" />
          <line x1="9" y1="9.5" x2="9.01" y2="9.5" />
          <line x1="15" y1="9.5" x2="15.01" y2="9.5" />
        </svg>
        <span className="btn-react-label">React</span>
      </button>
      {open && (
        <div className="react-tray" role="group" aria-label="React to this moment">
          {REACTION_EMOJI.map((e) => (
            <button key={e} className="react-btn" title={`React ${e}`} onClick={() => send({ type: "react", emoji: e })}>
              {e}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Emoji that float up over Now Playing as reactions arrive. */
function FloatingReactions() {
  const floating = useRoom((s) => s.floating);
  const dropFloating = useRoom((s) => s.dropFloating);
  return (
    <div className="float-layer" aria-hidden>
      {floating.map((r) => (
        <span
          key={r.id}
          className="float-emoji"
          // Spread them horizontally by id so simultaneous reactions don't stack.
          style={{ left: `${15 + (parseInt(r.id.slice(0, 2), 16) / 255) * 70}%` }}
          onAnimationEnd={() => dropFloating(r.id)}
          title={r.user.name}
        >
          <span>{r.emoji}</span>
        </span>
      ))}
    </div>
  );
}
