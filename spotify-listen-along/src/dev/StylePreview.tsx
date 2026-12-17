// /dev/styles: every room component and control, with fake data and a fake room that reacts to clicks.
// Dev builds only (see App.tsx). Nothing here talks to the Worker or to Spotify.

import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { ClientMsg } from "../../shared/protocol";
import { AUTO_DJ, type NowPlaying as NowPlayingT, type Reaction } from "../../shared/types";
import { SessionContext } from "../App";
import { AutoDj } from "../components/AutoDj";
import { Chat } from "../components/Chat";
import { HistoryView } from "../components/History";
import { LockIcon } from "../components/icons/LockIcon";
import { NowPlaying } from "../components/NowPlaying";
import { People } from "../components/People";
import { PlayerPanelView, type Mode, type PlayerPanelViewProps } from "../components/PlayerPanel";
import { Queue } from "../components/Queue";
import { Checkbox } from "../components/ui/Checkbox";
import { RollingNumber } from "../components/ui/RollingNumber";
import { Segmented } from "../components/ui/Segmented";
import { Slider } from "../components/ui/Slider";
import { Select } from "../components/ui/Select";
import { Switch } from "../components/ui/Switch";
import type { PlaybackStatus } from "../lib/playback-controller";
import { useRoom } from "../store";
import { makeChat, makeHistory, makeQueue, makeReactions, makeTracks, me, nate, people, settingsFor, trey } from "./fixtures";

type NpState = "playing" | "paused" | "autodj" | "idle";

export function StylePreview() {
  const tracks = useMemo(makeTracks, []);
  const [asOwner, setAsOwner] = useState(true);
  const [npState, setNpState] = useState<NpState>("playing");
  const [trackIdx, setTrackIdx] = useState(0);

  // Seed the room store once; the controls below mutate it like the server would.
  useEffect(() => {
    useRoom.setState({
      status: "open",
      settings: settingsFor(me.id),
      queue: makeQueue(tracks),
      presence: people,
      chat: makeChat(),
      skip: { votes: [], needed: 2 },
      clock: () => Date.now(),
    });
    return () => useRoom.getState().reset();
  }, [tracks]);

  useEffect(() => {
    useRoom.setState((s) => ({ settings: s.settings && { ...s.settings, ownerId: asOwner ? me.id : nate.id } }));
  }, [asOwner]);

  // Now playing follows the state picker and the selected track.
  useEffect(() => {
    const track = tracks[trackIdx % tracks.length]!;
    if (npState === "idle") return useRoom.setState({ nowPlaying: null, reactions: [] });
    const playId = `play-${trackIdx}`;
    const startedAt = Date.now() - 62_000;
    const np: NowPlayingT = {
      playId,
      track,
      queuedBy: npState === "autodj" ? AUTO_DJ : nate,
      startedAt,
      pausedAt: npState === "paused" ? Date.now() : null,
      ...(npState === "autodj" ? { autoDj: "seed" as const } : {}),
    };
    useRoom.setState((s) => ({
      nowPlaying: np,
      reactions: s.nowPlaying?.playId === playId ? s.reactions : makeReactions(playId, track.durationMs),
      skip: s.nowPlaying?.playId === playId ? s.skip : { votes: [], needed: 2 },
    }));
  }, [npState, trackIdx, tracks]);

  return (
    <SessionContext.Provider value={{ user: me }}>
      <div className="preview">
        <header className="preview-bar">
          <div>
            <p className="eyebrow">Dev only</p>
            <h1 className="section-title">Style preview</h1>
          </div>
          <div className="preview-controls">
            <Group label="Now playing">
              {(["playing", "paused", "autodj", "idle"] as const).map((s) => (
                <button key={s} className={`btn btn-sm ${npState === s ? "" : "btn-outline"}`} onClick={() => setNpState(s)}>
                  {s === "autodj" ? "Auto-DJ" : s[0]!.toUpperCase() + s.slice(1)}
                </button>
              ))}
              <button className="btn btn-sm btn-outline" onClick={() => setTrackIdx((i) => i + 1)}>
                Next track ↻
              </button>
            </Group>
            <Group label="Simulate">
              <button className="btn btn-sm btn-outline" onClick={() => fakeReaction(nate)}>
                Nate reacts
              </button>
              <button className="btn btn-sm btn-outline" onClick={() => toggleSkip(trey.id)}>
                Trey votes skip
              </button>
              <button className="btn btn-sm btn-outline" onClick={() => fakeSend({ type: "queue.vote", id: "q4" }, trey.id)}>
                Upvote last in queue
              </button>
              <button className="btn btn-sm btn-outline" onClick={() => fakeChat(trey, "this one goes hard")}>
                Trey chats
              </button>
            </Group>
            <Group label="Viewing as">
              <button className={`btn btn-sm ${asOwner ? "" : "btn-outline"}`} onClick={() => setAsOwner(true)}>
                Owner
              </button>
              <button className={`btn btn-sm ${!asOwner ? "" : "btn-outline"}`} onClick={() => setAsOwner(false)}>
                Listener
              </button>
            </Group>
          </div>
        </header>

        <NowPlaying send={fakeSend} />

        <div className="room-grid">
          <div className="room-main">
            <section className="add-to-queue">
              <input className="input input-search" placeholder="Search for a song, or paste a Spotify link" aria-label="Search (preview only)" />
            </section>
            <p className="locked-note">
              <LockIcon size={16} /> Queue locked by the owner. You can still vote on what's up next.
            </p>
            <Queue send={fakeSend} />
            <HistoryView
              plays={makeHistory(tracks)}
              error={null}
              hasMore
              loadingMore={false}
              onLoadMore={() => console.info("[preview] load more")}
              canQueue
              onQueueAgain={(p) => console.info("[preview] queue again", p.track.name)}
              onExport={async (range, skip) => {
                await new Promise((r) => setTimeout(r, 900));
                console.info("[preview] export", range, skip);
                return { url: "https://open.spotify.com", count: 12 };
              }}
            />
          </div>
          <aside className="room-side">
            <PlayerPanelPreview />
            <AutoDj send={fakeSend} />
            <People />
            <Chat send={fakeSend} />
          </aside>
        </div>

        <Primitives />
      </div>
    </SessionContext.Provider>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="preview-group">
      <span className="eyebrow">{label}</span>
      <div className="preview-buttons">{children}</div>
    </div>
  );
}

/** The Listen card in a handful of states, switchable. */
function PlayerPanelPreview() {
  const statuses: Record<string, { mode: Mode; status: PlaybackStatus; web?: PlayerPanelViewProps["web"] }> = {
    "Browser · start": { mode: "browser", status: { kind: "needs-start" } },
    "Browser · in sync": { mode: "browser", status: { kind: "in-sync", driftMs: 120 } },
    "Browser · catching up": { mode: "browser", status: { kind: "correcting", driftMs: -1400 } },
    "Browser · loading": { mode: "browser", status: { kind: "off" }, web: { status: "loading" } },
    "Device · in sync": { mode: "connect", status: { kind: "in-sync", driftMs: 300 } },
    "Paused outside": { mode: "browser", status: { kind: "paused-outside", reason: "paused" } },
    Error: { mode: "browser", status: { kind: "error", message: "Spotify can't reach the player in this tab. Click Try again, or reload the page." } },
    Off: { mode: "off", status: { kind: "off" } },
  };
  const [key, setKey] = useState("Browser · in sync");
  const [modeOverride, setModeOverride] = useState<Mode | null>(null);
  const [deviceId, setDeviceId] = useState<string | null>("d1");
  const s = statuses[key]!;
  const fakeWeb = { deviceId: "web", isReady: true, activate() {}, observe: async () => null, seek: async () => {}, pause: async () => {} };
  return (
    <div className="preview-stack">
      <Select
        size="sm"
        label="Listen card state"
        value={key}
        onChange={(k) => {
          setKey(k);
          setModeOverride(null);
        }} options={Object.keys(statuses).map((k) => ({ value: k, label: k }))} />
      <PlayerPanelView
        mode={modeOverride ?? s.mode}
        onMode={setModeOverride}
        web={s.web ?? { status: "ready", player: fakeWeb }}
        devices={[
          { id: "d1", name: "Kitchen speaker", type: "Speaker", is_active: true },
          { id: "d2", name: "Tyler's iPhone", type: "Smartphone", is_active: false },
        ]}
        deviceId={deviceId}
        onDevice={setDeviceId}
        onRefreshDevices={() => console.info("[preview] refresh devices")}
        deviceError={null}
        status={s.status}
        onStart={() => console.info("[preview] start")}
        onStop={() => console.info("[preview] stop")}
      />
    </div>
  );
}

/** Every base control in one place. */
function Primitives() {
  const [checked, setChecked] = useState(true);
  const [on, setOn] = useState(true);
  const [seg, setSeg] = useState<"browser" | "connect" | "off">("browser");
  const [slide, setSlide] = useState(0.4);
  const [range, setRange] = useState<"day" | "week" | "all">("day");
  const [device, setDevice] = useState<string | null>(null);
  const [count, setCount] = useState(3);
  return (
    <section className="card preview-primitives">
      <h2 className="card-title">Primitives</h2>
      <div className="preview-row">
        <button className="btn btn-lg">Primary lg</button>
        <button className="btn">Primary</button>
        <button className="btn btn-sm">Primary sm</button>
        <button className="btn btn-outline">Outline</button>
        <button className="btn btn-ghost">Ghost</button>
        <button className="btn btn-spotify">Spotify</button>
        <button className="btn" disabled>
          Disabled
        </button>
        <button className="btn btn-vote">▲ 2</button>
        <button className="btn btn-vote is-voted">▲ 3</button>
        <button className="btn btn-icon" aria-label="Icon">
          ✕
        </button>
      </div>
      <div className="preview-row">
        <input className="input" placeholder="Text input" style={{ maxWidth: 260 }} />
        <Select
          size="sm"
          label="Range"
          value={range}
          onChange={setRange}
          options={[
            { value: "day", label: "Last 24 hours" },
            { value: "week", label: "Last 7 days" },
            { value: "all", label: "Everything" },
          ]}
        />
        <Select
          label="Device"
          placeholder="Choose a device…"
          value={device}
          onChange={setDevice}
          options={[
            { value: "d1", label: "Kitchen speaker", hint: "speaker" },
            { value: "d2", label: "Tyler's iPhone", hint: "smartphone" },
            { value: "d3", label: "Living room TV", hint: "tv" },
            { value: "d4", label: "Studio MacBook", hint: "computer" },
          ]}
        />
      </div>
      <div className="preview-row">
        <Checkbox checked={checked} onChange={setChecked}>
          Leave out skipped
        </Checkbox>
        <Checkbox checked={false} onChange={() => {}} disabled>
          Disabled
        </Checkbox>
        <span className="switch-row">
          <Switch label="Auto-DJ" checked={on} onChange={setOn} /> Auto-DJ
        </span>
        <button className="btn btn-vote" onClick={() => setCount((c) => c + 1)}>
          ▲ <RollingNumber value={count} />
        </button>
        <button className="btn btn-sm btn-outline" onClick={() => setCount((c) => Math.max(0, c - 1))}>
          −1
        </button>
      </div>
      <div className="preview-row">
        <span className="tag">tag</span>
        <span className="status-pill">Reconnecting…</span>
        <span className="sync sync-ok">● In sync · +0.1s</span>
        <p className="banner banner-error" style={{ margin: 0 }}>
          A banner with an error in it.
        </p>
      </div>
      <div style={{ maxWidth: 360, marginTop: "var(--s-4)" }}>
        <Segmented
          label="Where to play"
          value={seg}
          onChange={setSeg}
          options={[
            { value: "browser", label: "This browser" },
            { value: "connect", label: "Spotify device" },
            { value: "off", label: "Off" },
          ]}
        />
      </div>
      <div className="preview-stack" style={{ maxWidth: 320, marginTop: "var(--s-4)" }}>
        <Slider label="Speed" value={slide} onChange={setSlide} />
        <Slider label="Blobs" value={Math.round(3 + slide * 9)} min={3} max={12} step={1} format={String} onChange={(v) => setSlide((v - 3) / 9)} />
      </div>
    </section>
  );
}

// ---------- the fake room ----------

function fakeSend(msg: ClientMsg, as = me.id): boolean {
  console.info("[preview] send", msg);
  const s = useRoom.getState();
  switch (msg.type) {
    case "chat.send":
      fakeChat(people.find((p) => p.id === as)!, msg.text);
      break;
    case "react":
      fakeReaction(me, msg.emoji);
      break;
    case "skip.vote":
    case "skip.unvote":
      toggleSkip(as);
      break;
    case "queue.vote":
    case "queue.unvote": {
      const queue = s.queue
        .map((q) =>
          q.id !== msg.id ? q : { ...q, voters: msg.type === "queue.vote" ? [...new Set([...q.voters, as])] : q.voters.filter((v) => v !== as) },
        )
        .sort((a, b) => b.voters.length - a.voters.length || a.queuedAt - b.queuedAt);
      useRoom.setState({ queue });
      break;
    }
    case "queue.remove":
      useRoom.setState({ queue: s.queue.filter((q) => q.id !== msg.id) });
      break;
    case "owner.lock":
      useRoom.setState({ settings: s.settings && { ...s.settings, queueLocked: msg.locked } });
      break;
    case "owner.autodj":
      useRoom.setState({ settings: s.settings && { ...s.settings, autoDj: msg.enabled } });
      break;
    case "owner.unseed":
      useRoom.setState({ settings: s.settings && { ...s.settings, seed: null } });
      break;
    default:
      break;
  }
  return true;
}

function fakeChat(user: (typeof people)[number], text: string) {
  useRoom.getState().apply({ type: "chat", message: { id: crypto.randomUUID(), user, text, at: Date.now() } });
}

function fakeReaction(user: (typeof people)[number], emoji: Reaction["emoji"] = "🔥") {
  const np = useRoom.getState().nowPlaying;
  if (!np) return;
  const offsetMs = Math.min(np.track.durationMs, (np.pausedAt ?? Date.now()) - np.startedAt);
  useRoom.getState().apply({ type: "reaction", reaction: { id: crypto.randomUUID(), playId: np.playId, user, emoji, offsetMs, at: Date.now() } });
}

function toggleSkip(userId: string) {
  const { skip } = useRoom.getState();
  const votes = skip.votes.includes(userId) ? skip.votes.filter((v) => v !== userId) : [...skip.votes, userId];
  useRoom.setState({ skip: { ...skip, votes } });
}


