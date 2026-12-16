import { useCallback, useEffect, useState } from "react";
import type { ClientMsg } from "../../shared/protocol";
import type { HistoryPlay } from "../../shared/types";
import { useSession } from "../App";
import { getHistory } from "../lib/api";
import { createPlaylistWith, SpotifyError } from "../lib/spotify";
import { useRoom } from "../store";
import { Avatar } from "./Avatar";
import { Checkbox } from "./ui/Checkbox";
import { Select } from "./ui/Select";

const DAY_MS = 86_400_000;
const EXPORT_MAX = 500;

const dayLabel = (at: number) => {
  const d = new Date(at);
  const today = new Date();
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((startOf(today) - startOf(d)) / DAY_MS);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
};
const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export type ExportRange = "day" | "all";
export type ExportFn = (range: ExportRange, leaveOutSkipped: boolean) => Promise<{ url: string; count: number }>;

/** Everything the room has played, newest first, with "save to Spotify". Fetches; HistoryView renders. */
export function History({ slug, send }: { slug: string; send: (msg: ClientMsg) => boolean }) {
  const { user } = useSession();
  // Reload the first page whenever a new track starts (the previous one just landed in history).
  const playId = useRoom((s) => s.nowPlaying?.playId ?? null);
  const roomName = useRoom((s) => s.settings?.name ?? "Listen Along");
  const canQueue = useRoom((s) => !s.settings?.queueLocked || s.settings.ownerId === user?.id);
  const [plays, setPlays] = useState<HistoryPlay[] | null>(null);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getHistory(slug).then(
      (page) => {
        if (cancelled) return;
        setPlays(page.plays);
        setNextBefore(page.nextBefore);
      },
      (e) => !cancelled && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      cancelled = true;
    };
  }, [slug, playId]);

  const loadMore = useCallback(async () => {
    if (nextBefore == null) return;
    setLoadingMore(true);
    try {
      const page = await getHistory(slug, { before: nextBefore });
      setPlays((p) => [...(p ?? []), ...page.plays]);
      setNextBefore(page.nextBefore);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingMore(false);
    }
  }, [slug, nextBefore]);

  const onExport: ExportFn = async (range, leaveOutSkipped) => {
    const page = await getHistory(slug, { since: range === "day" ? Date.now() - DAY_MS : undefined, limit: EXPORT_MAX });
    const seen = new Set<string>();
    const uris = [...page.plays]
      .reverse() // oldest first, the order they played
      .filter((p) => !(leaveOutSkipped && p.endedReason === "skipped"))
      .map((p) => p.track.uri)
      .filter((u) => !seen.has(u) && !!seen.add(u));
    if (uris.length === 0) throw new Error("Nothing to save in that range.");
    const date = new Date().toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
    try {
      return { url: await createPlaylistWith(`${roomName} · ${date}`, "Played together in Listen Along.", uris), count: uris.length };
    } catch (e) {
      if (e instanceof SpotifyError && e.status === 403) throw new Error("Spotify didn't allow creating a playlist. Log out and back in, then try again.");
      throw e;
    }
  };

  return (
    <HistoryView
      plays={plays}
      error={error}
      hasMore={nextBefore != null}
      loadingMore={loadingMore}
      onLoadMore={() => void loadMore()}
      canQueue={canQueue}
      onQueueAgain={(p) => send({ type: "queue.add", track: p.track })}
      onExport={onExport}
    />
  );
}

export interface HistoryViewProps {
  plays: HistoryPlay[] | null;
  error: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  canQueue: boolean;
  onQueueAgain: (p: HistoryPlay) => void;
  onExport: ExportFn;
}

export function HistoryView({ plays, error, hasMore, loadingMore, onLoadMore, canQueue, onQueueAgain, onExport }: HistoryViewProps) {
  return (
    <section className="card">
      <div className="card-head">
        <h2 className="card-title">History</h2>
      </div>
      {plays && plays.length > 0 && <ExportBar onExport={onExport} />}
      {error && <p className="banner banner-error small">{error}</p>}
      {plays === null && !error && <p className="muted">Loading…</p>}
      {plays?.length === 0 && <p className="muted">Nothing has finished playing yet. Songs show up here once they end.</p>}
      {plays && plays.length > 0 && (
        <ol className="history">
          {plays.map((p, i) => {
            const label = dayLabel(p.startedAt);
            const newDay = i === 0 || dayLabel(plays[i - 1]!.startedAt) !== label;
            return (
              <li key={p.playId}>
                {newDay && <h3 className="history-day">{label}</h3>}
                <div className={`history-item ${p.endedReason === "skipped" ? "is-skipped" : ""}`}>
                  <span className="history-time muted small">{time(p.startedAt)}</span>
                  {p.track.albumArt ? <img className="queue-art" src={p.track.albumArt} alt="" /> : <span className="queue-art" />}
                  <span className="queue-text">
                    <span className="queue-track">{p.track.name}</span>
                    <span className="queue-artists muted">
                      {p.track.artists.join(", ")}
                      {p.endedReason === "skipped" && <span className="tag tag-inline">skipped</span>}
                    </span>
                  </span>
                  <span className="history-reactions" aria-label="Reactions">
                    {p.reactions.slice(0, 3).map((r) => (
                      <span key={r.emoji} className="reaction-chip">
                        {r.emoji}
                        {r.count > 1 && <span className="small">{r.count}</span>}
                      </span>
                    ))}
                  </span>
                  <span title={`Queued by ${p.queuedBy.name}`}>
                    <Avatar user={p.queuedBy} size={22} />
                  </span>
                  <span>
                    {canQueue && (
                      <button className="btn btn-icon" title="Queue again" aria-label={`Queue ${p.track.name} again`} onClick={() => onQueueAgain(p)}>
                        ↺
                      </button>
                    )}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {hasMore && (
        <button className="btn btn-sm btn-ghost history-more" onClick={onLoadMore} disabled={loadingMore}>
          {loadingMore ? "Loading…" : "Load older"}
        </button>
      )}
    </section>
  );
}

function ExportBar({ onExport }: { onExport: ExportFn }) {
  const [range, setRange] = useState<ExportRange>("day");
  const [skipSkipped, setSkipSkipped] = useState(true);
  const [state, setState] = useState<{ kind: "idle" } | { kind: "busy" } | { kind: "done"; url: string; count: number } | { kind: "error"; message: string }>({
    kind: "idle",
  });

  const run = async () => {
    setState({ kind: "busy" });
    try {
      setState({ kind: "done", ...(await onExport(range, skipSkipped)) });
    } catch (e) {
      setState({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <div className="export-bar">
      <span className="export-label">Save to Spotify</span>
      <Select
        size="sm"
        label="Which plays"
        value={range}
        onChange={setRange}
        options={[
          { value: "day", label: "Last 24 hours" },
          { value: "all", label: "Everything" },
        ]}
      />
      <Checkbox checked={skipSkipped} onChange={setSkipSkipped}>
        Leave out skipped
      </Checkbox>
      <button className="btn btn-sm btn-spotify" onClick={() => void run()} disabled={state.kind === "busy"}>
        {state.kind === "busy" ? "Saving…" : "Create playlist"}
      </button>
      {state.kind === "done" && (
        <p className="export-result small">
          Saved {state.count} tracks as a private playlist.{" "}
          <a href={state.url} target="_blank" rel="noreferrer">
            Open in Spotify
          </a>
        </p>
      )}
      {state.kind === "error" && <p className="banner banner-error small export-result">{state.message}</p>}
    </div>
  );
}
