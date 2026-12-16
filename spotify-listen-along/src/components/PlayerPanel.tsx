import { useCallback, useEffect, useState } from "react";
import { describePlaybackError, getDevices, type Device } from "../lib/spotify";
import { usePlayback } from "../lib/usePlayback";
import { useRoom } from "../store";

const DEVICE_KEY = "la.deviceId";

/** Where this listener hears the room: a Spotify Connect device (Phase 2 adds "this browser"). */
export function PlayerPanel() {
  const nowPlaying = useRoom((s) => s.nowPlaying);
  const clock = useRoom((s) => s.clock);
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [deviceId, setDeviceId] = useState<string | null>(() => localStorage.getItem(DEVICE_KEY));
  const [muted, setMuted] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { error: playError } = usePlayback(nowPlaying, clock, deviceId, muted);

  const refresh = useCallback(async () => {
    try {
      setLoadError(null);
      setDevices(await getDevices());
    } catch (e) {
      setLoadError(describePlaybackError(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const choose = (id: string | null) => {
    setDeviceId(id);
    if (id) localStorage.setItem(DEVICE_KEY, id);
    else localStorage.removeItem(DEVICE_KEY);
  };

  const selectedMissing = deviceId && devices && !devices.some((d) => d.id === deviceId);

  return (
    <section className="card">
      <h2 className="card-title">Listen on</h2>
      <div className="device-row">
        <select className="input" value={deviceId ?? ""} onChange={(e) => choose(e.target.value || null)} aria-label="Spotify device">
          <option value="">Don't play (just browse)</option>
          {devices?.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name} · {d.type.toLowerCase()}
            </option>
          ))}
          {selectedMissing && <option value={deviceId}>Last used device (offline)</option>}
        </select>
        <button className="btn btn-ghost btn-sm" onClick={refresh} title="Refresh devices">
          ↻
        </button>
      </div>
      {devices?.length === 0 && <p className="muted small">No devices found. Open Spotify on your phone or computer, then refresh.</p>}
      {deviceId && (
        <label className="mute">
          <input type="checkbox" checked={muted} onChange={(e) => setMuted(e.target.checked)} /> Mute (stop playing here, stay in the room)
        </label>
      )}
      {(loadError || playError) && <p className="small banner banner-error">{loadError || playError}</p>}
    </section>
  );
}
