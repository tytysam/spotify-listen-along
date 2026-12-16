import { useEffect, useState } from "react";
import { useRoom } from "../store";
import { Avatar } from "./Avatar";

const fmt = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export function NowPlaying() {
  const nowPlaying = useRoom((s) => s.nowPlaying);
  const clock = useRoom((s) => s.clock);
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

  return (
    <section className="now-playing">
      {track.albumArt ? <img className="np-art" src={track.albumArt} alt="" /> : <div className="np-art np-art-empty" />}
      <div className="np-details">
        <p className="eyebrow">Now playing</p>
        <h2 className="np-track">{track.name}</h2>
        <p className="np-artists">{track.artists.join(", ")}</p>
        <p className="np-by">
          <Avatar user={queuedBy} size={22} /> queued by {queuedBy.name}
        </p>
        <div className="np-progress" role="progressbar" aria-valuemin={0} aria-valuemax={track.durationMs} aria-valuenow={position}>
          <div className="np-progress-bar" style={{ width: `${pct}%` }} />
        </div>
        <p className="np-times muted small">
          <span>{fmt(position)}</span>
          <span>{fmt(track.durationMs)}</span>
        </p>
      </div>
    </section>
  );
}
