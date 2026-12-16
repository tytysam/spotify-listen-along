import { useEffect, useState } from "react";
import { SEED_MAX_TRACKS, type ClientMsg } from "../../shared/protocol";
import { useSession } from "../App";
import { getMyPlaylists, getPlaylist, getPlaylistTracks, parsePlaylistRef, SpotifyError, type PlaylistSummary } from "../lib/spotify";
import { useRoom } from "../store";

/** Auto-DJ status for everyone; the owner also gets the on/off toggle and the seed playlist picker. */
export function AutoDj({ send }: { send: (msg: ClientMsg) => boolean }) {
  const { user } = useSession();
  const settings = useRoom((s) => s.settings);
  const [picking, setPicking] = useState(false);
  if (!settings) return null;
  const isOwner = settings.ownerId === user?.id;
  const { autoDj, seed } = settings;

  return (
    <section className="card autodj">
      <div className="card-head">
        <h2 className="card-title">Auto-DJ</h2>
        {isOwner ? (
          <button
            className={`btn btn-sm btn-toggle ${autoDj ? "is-on" : ""}`}
            aria-pressed={autoDj}
            onClick={() => send({ type: "owner.autodj", enabled: !autoDj })}
            title={autoDj ? "Turn Auto-DJ off" : "Turn Auto-DJ on"}
          >
            {autoDj ? "On" : "Off"}
          </button>
        ) : (
          <span className="muted small">{autoDj ? "On" : "Off"}</span>
        )}
      </div>

      {!autoDj ? (
        <p className="muted small">The room goes quiet when the queue runs out.</p>
      ) : seed ? (
        <div className="seed">
          {seed.image ? <img className="seed-art" src={seed.image} alt="" /> : <span className="seed-art" />}
          <span className="seed-text">
            <span className="seed-name">{seed.name}</span>
            <span className="muted small">
              Plays from this playlist when the queue is empty · {seed.trackCount} tracks
            </span>
          </span>
        </div>
      ) : (
        <p className="muted small">When the queue is empty, it shuffles songs the room has already played (once there are at least 5).</p>
      )}

      {isOwner && !picking && (
        <div className="autodj-actions">
          <button className="btn btn-sm btn-ghost" onClick={() => setPicking(true)}>
            {seed ? "Change playlist" : "Choose a seed playlist"}
          </button>
          {seed && (
            <button className="btn btn-sm btn-ghost" onClick={() => send({ type: "owner.unseed" })}>
              Remove
            </button>
          )}
        </div>
      )}
      {isOwner && picking && <SeedPicker send={send} onDone={() => setPicking(false)} />}
    </section>
  );
}

function SeedPicker({ send, onDone }: { send: (msg: ClientMsg) => boolean; onDone: () => void }) {
  const [playlists, setPlaylists] = useState<PlaylistSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getMyPlaylists().then(
      (list) => !cancelled && setPlaylists(list),
      (e) => !cancelled && setLoadError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const use = async (p: PlaylistSummary) => {
    setBusy(p.id);
    setError(null);
    try {
      const tracks = await getPlaylistTracks(p.id, SEED_MAX_TRACKS);
      if (tracks.length === 0) throw new Error("That playlist has no playable tracks.");
      if (!send({ type: "owner.seed", seed: { uri: p.uri, name: p.name, image: p.image }, tracks })) throw new Error("Not connected to the room. Try again in a second.");
      onDone();
    } catch (e) {
      setError(
        e instanceof SpotifyError && (e.status === 403 || e.status === 404)
          ? "This playlist can't be used: Spotify doesn't share it with this app. Try one you made or follow."
          : e instanceof Error
            ? e.message
            : String(e),
      );
    } finally {
      setBusy(null);
    }
  };

  const useLink = async () => {
    const id = parsePlaylistRef(link);
    if (!id) return setError("That doesn't look like a Spotify playlist link.");
    setBusy(id);
    try {
      const p = await getPlaylist(id);
      setBusy(null);
      await use(p);
    } catch {
      setBusy(null);
      setError("This playlist can't be used: Spotify doesn't share it with this app. Try one you made or follow.");
    }
  };

  return (
    <div className="seed-picker">
      <form
        className="seed-link"
        onSubmit={(e) => {
          e.preventDefault();
          void useLink();
        }}
      >
        <input className="input" placeholder="Paste a playlist link" value={link} onChange={(e) => setLink(e.target.value)} aria-label="Playlist link" />
        <button className="btn btn-sm" disabled={!link.trim() || !!busy}>
          Use
        </button>
      </form>
      {error && <p className="banner banner-error small">{error}</p>}
      {loadError ? (
        <p className="banner banner-error small">Couldn't load your playlists: {loadError}</p>
      ) : (
        <ul className="playlist-list">
          {playlists === null && <li className="muted small">Loading your playlists…</li>}
          {playlists?.length === 0 && <li className="muted small">No playlists in your library. Paste a link instead.</li>}
          {playlists?.map((p) => (
            <li key={p.id}>
              <button className="playlist-row" onClick={() => void use(p)} disabled={!!busy}>
                {p.image ? <img className="seed-art" src={p.image} alt="" /> : <span className="seed-art" />}
                <span className="seed-text">
                  <span className="seed-name">{p.name}</span>
                  <span className="muted small">
                    {busy === p.id ? "Loading tracks…" : [p.owner, p.total != null ? `${p.total} tracks` : null].filter(Boolean).join(" · ")}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <button className="btn btn-sm btn-ghost" onClick={onDone}>
        Cancel
      </button>
    </div>
  );
}
