import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { PlaybackStatus, PlaybackTarget } from "../lib/playback-controller";
import { describePlaybackError, getDevices, type Device } from "../lib/spotify";
import type { PlayerMode } from "../lib/sync";
import { usePlayback } from "../lib/usePlayback";
import { getWebPlayer, type WebPlayer } from "../lib/web-player";
import { useRoom } from "../store";

type Mode = PlayerMode | "off";
const MODE_KEY = "la.mode";
const DEVICE_KEY = "la.deviceId";
const isMobile = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);

type WebState = { status: "idle" | "loading" } | { status: "ready"; player: WebPlayer } | { status: "unsupported" | "error"; message: string };

/** Where this listener hears the room: this browser tab (Web Playback SDK), a Spotify Connect device, or nowhere. */
export function PlayerPanel() {
  const nowPlaying = useRoom((s) => s.nowPlaying);
  const clock = useRoom((s) => s.clock);

  const [mode, setModeState] = useState<Mode>(() => (localStorage.getItem(MODE_KEY) as Mode | null) ?? (isMobile() ? "connect" : "browser"));
  const [web, setWeb] = useState<WebState>({ status: "idle" });
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [deviceId, setDeviceIdState] = useState<string | null>(() => localStorage.getItem(DEVICE_KEY));
  const [deviceError, setDeviceError] = useState<string | null>(null);
  /** Connect starts without a click only when the user just picked the device. */
  const [connectEngage, setConnectEngage] = useState(true);

  const setMode = (m: Mode) => {
    setModeState(m);
    localStorage.setItem(MODE_KEY, m);
  };
  const setDeviceId = (id: string | null) => {
    setDeviceIdState(id);
    setConnectEngage(true);
    if (id) localStorage.setItem(DEVICE_KEY, id);
    else localStorage.removeItem(DEVICE_KEY);
  };

  // The page's single in-browser player: created the first time "This browser" is chosen, then kept
  // (switching modes just stops driving it; see getWebPlayer for why it's never disconnected).
  useEffect(() => {
    if (mode !== "browser") return;
    let cancelled = false;
    setWeb((w) => (w.status === "ready" ? w : { status: "loading" }));
    void getWebPlayer().then((r) => {
      if (cancelled) return;
      setWeb(r.status === "ready" ? { status: "ready", player: r.player } : { status: r.status, message: r.message });
    });
    return () => {
      cancelled = true;
    };
  }, [mode]);

  const refreshDevices = useCallback(async () => {
    try {
      setDeviceError(null);
      setDevices(await getDevices());
    } catch (e) {
      setDeviceError(describePlaybackError(e));
    }
  }, []);
  useEffect(() => {
    if (mode === "connect") void refreshDevices();
  }, [mode, refreshDevices]);

  const target = useMemo<PlaybackTarget | null>(() => {
    if (mode === "browser" && web.status === "ready") return { mode: "browser", deviceId: web.player.deviceId, web: web.player };
    if (mode === "connect" && deviceId) return { mode: "connect", deviceId, web: null };
    return null;
  }, [mode, web, deviceId]);

  const { status, start, stop } = usePlayback(nowPlaying, clock, target, mode === "connect" && connectEngage);

  const webUnavailable = web.status === "unsupported";
  const selectedMissing = deviceId && devices && !devices.some((d) => d.id === deviceId);

  return (
    <section className="card">
      <h2 className="card-title">Listen</h2>
      <div className="segmented" role="radiogroup" aria-label="Where to play">
        {(
          [
            ["browser", "This browser"],
            ["connect", "Spotify device"],
            ["off", "Off"],
          ] as const
        ).map(([m, label]) => (
          <button key={m} role="radio" aria-checked={mode === m} className={`seg ${mode === m ? "is-on" : ""}`} onClick={() => setMode(m)}>
            {label}
          </button>
        ))}
      </div>

      {mode === "browser" && (
        <div className="player-body">
          {web.status === "loading" && <p className="muted small">Starting Spotify's web player…</p>}
          {(web.status === "unsupported" || web.status === "error") && (
            <>
              <p className="small banner banner-error">{web.message}</p>
              {webUnavailable && (
                <button className="btn btn-ghost btn-sm" onClick={() => setMode("connect")}>
                  Use a Spotify device
                </button>
              )}
            </>
          )}
          {web.status === "ready" && <StatusControls status={status} start={start} stop={stop} startLabel="Start listening" />}
        </div>
      )}

      {mode === "connect" && (
        <div className="player-body">
          <div className="device-row">
            <select className="input" value={deviceId ?? ""} onChange={(e) => setDeviceId(e.target.value || null)} aria-label="Spotify device">
              <option value="">Choose a device…</option>
              {devices?.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} · {d.type.toLowerCase()}
                </option>
              ))}
              {selectedMissing && <option value={deviceId}>Last used device (offline)</option>}
            </select>
            <button className="btn btn-ghost btn-sm" onClick={refreshDevices} title="Refresh devices" aria-label="Refresh devices">
              ↻
            </button>
          </div>
          {devices?.length === 0 && <p className="muted small">No devices found. Open Spotify on your phone or computer, then refresh.</p>}
          {deviceError && <p className="small banner banner-error">{deviceError}</p>}
          {deviceId && (
            <StatusControls
              status={status}
              start={() => {
                setConnectEngage(true);
                start();
              }}
              stop={() => {
                setConnectEngage(false);
                stop();
              }}
              startLabel="Play on this device"
            />
          )}
        </div>
      )}

      {mode === "off" && <p className="muted small">Not playing. You can still queue and vote.</p>}
    </section>
  );
}

function StatusControls({ status, start, stop, startLabel }: { status: PlaybackStatus; start: () => void; stop: () => void; startLabel: string }) {
  switch (status.kind) {
    case "off":
    case "needs-start":
      return (
        <button className="btn btn-spotify" onClick={start}>
          ▶ {startLabel}
        </button>
      );
    case "idle":
      return (
        <Row text="Waiting for the next song." onStop={stop} />
      );
    case "starting":
      return <Row text="Starting…" onStop={stop} />;
    case "in-sync":
    case "correcting":
      return <Row text={<SyncBadge status={status} />} onStop={stop} />;
    case "paused-outside":
      return (
        <div className="player-row">
          <span className="small">
            {status.reason === "paused"
              ? "Paused outside Listen Along."
              : status.reason === "track"
                ? "Something else is playing on Spotify."
                : "Spotify is playing on another device."}
          </span>
          <button className="btn btn-sm" onClick={start}>
            Resume
          </button>
        </div>
      );
    case "other-tab":
      return (
        <div className="player-row">
          <span className="small">Playing in another tab.</span>
          <button className="btn btn-sm" onClick={start}>
            Play here
          </button>
        </div>
      );
    case "error":
      return (
        <div className="player-body">
          <p className="small banner banner-error">{status.message}</p>
          <button className="btn btn-sm" onClick={start}>
            Try again
          </button>
        </div>
      );
  }
}

function Row({ text, onStop }: { text: ReactNode; onStop: () => void }) {
  return (
    <div className="player-row">
      <span className="small">{text}</span>
      <button className="btn btn-ghost btn-sm" onClick={onStop}>
        Stop
      </button>
    </div>
  );
}

function SyncBadge({ status }: { status: Extract<PlaybackStatus, { kind: "in-sync" | "correcting" }> }) {
  const s = (status.driftMs / 1000).toFixed(1);
  const signed = status.driftMs >= 0 ? `+${s}` : s;
  return status.kind === "in-sync" ? (
    <span className="sync sync-ok" title="Offset from the room clock">
      ● In sync · {signed}s
    </span>
  ) : (
    <span className="sync sync-fix" title="Offset from the room clock">
      ● Catching up ({signed}s)
    </span>
  );
}
