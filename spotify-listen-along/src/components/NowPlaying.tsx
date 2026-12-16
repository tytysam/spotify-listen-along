import { useEffect, useRef, useState } from "react";
import type { ClientMsg } from "../../shared/protocol";
import { REACTION_EMOJI, type Reaction } from "../../shared/types";
import { useSession } from "../App";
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
  const [, tick] = useState(0);

  useEffect(() => {
    if (!nowPlaying || nowPlaying.pausedAt !== null) return;
    const id = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(id);
  }, [nowPlaying]);

  if (!nowPlaying) {
    return (
      <section className="now-playing now-playing-idle">
        <p className="muted">Nothing playing. Add a song to get things started.</p>
      </section>
    );
  }

  const { track, queuedBy } = nowPlaying;
  const position = Math.min(track.durationMs, (nowPlaying.pausedAt ?? clock()) - nowPlaying.startedAt);
  const pct = (position / track.durationMs) * 100;
  const iVoted = !!user && skip.votes.includes(user.id);

  return (
    <section className="now-playing">
      <FloatingReactions />
      {track.albumArt ? <img className="np-art" src={track.albumArt} alt="" /> : <div className="np-art np-art-empty" />}
      <div className="np-details">
        <p className="eyebrow">Now playing</p>
        <h2 className="np-track">{track.name}</h2>
        <p className="np-artists">{track.artists.join(", ")}</p>
        <p className="np-by">
          <Avatar user={queuedBy} size={22} />
          {nowPlaying.autoDj ? <>Auto-DJ · from {nowPlaying.autoDj === "seed" ? (seedName ?? "the seed playlist") : "room history"}</> : <>queued by {queuedBy.name}</>}
        </p>
        <div className="np-progress" role="progressbar" aria-valuemin={0} aria-valuemax={track.durationMs} aria-valuenow={position}>
          <div className="np-progress-bar" style={{ width: `${pct}%` }} />
          <ReactionMarkers reactions={reactions} durationMs={track.durationMs} />
        </div>
        <p className="np-times muted small">
          <span>{fmt(position)}</span>
          <span>{fmt(track.durationMs)}</span>
        </p>
        <div className="np-actions">
          <ReactionPicker send={send} />
          <div className="skip-controls">
            <button
              className={`btn btn-sm btn-skip ${iVoted ? "is-voted" : ""}`}
              aria-pressed={iVoted}
              title={iVoted ? "Withdraw your skip vote" : "Vote to skip this track"}
              onClick={() => send({ type: iVoted ? "skip.unvote" : "skip.vote" })}
            >
              ⏭ Skip · {skip.votes.length}/{skip.needed}
            </button>
            {isOwner && (
              <button className="btn btn-sm btn-ghost-light" title="Skip now (owner)" onClick={() => send({ type: "owner.skip" })}>
                Skip now
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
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
        className={`btn btn-sm btn-skip btn-react ${open ? "is-voted" : ""}`}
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

/** Small ticks on the progress bar where people reacted during this play. */
function ReactionMarkers({ reactions, durationMs }: { reactions: Reaction[]; durationMs: number }) {
  return (
    <>
      {reactions.map((r) => (
        <span key={r.id} className="np-marker" style={{ left: `${(r.offsetMs / durationMs) * 100}%` }} title={`${r.user.name} ${r.emoji}`} />
      ))}
    </>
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
          {r.emoji}
        </span>
      ))}
    </div>
  );
}
