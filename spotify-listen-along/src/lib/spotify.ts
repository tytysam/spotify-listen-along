// Browser-side Spotify Web API calls with the user's short-lived access token.
// The token comes from /auth/token and is kept in memory only (never localStorage).

import type { Track } from "../../shared/types";
import { loginUrl } from "./api";
import type { ConnectStateLike } from "./sync";

const API = "https://api.spotify.com/v1";

let cached: { token: string; expiresAt: number } | null = null;
let inflight: Promise<string> | null = null;

export async function getAccessToken(force = false): Promise<string> {
  if (!force && cached && cached.expiresAt - Date.now() > 60_000) return cached.token;
  inflight ??= (async () => {
    try {
      const res = await fetch("/auth/token", { credentials: "same-origin", cache: "no-store" });
      if (res.status === 401) {
        // Session gone or Spotify grant revoked: log in again and come back here.
        location.assign(loginUrl());
        throw new Error("reauth_required");
      }
      if (!res.ok) throw new Error(`token_${res.status}`);
      const body = (await res.json()) as { accessToken: string; expiresIn: number };
      cached = { token: body.accessToken, expiresAt: Date.now() + body.expiresIn * 1000 };
      return cached.token;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

export class SpotifyError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

async function sp(path: string, init: RequestInit = {}, retried = false): Promise<Response> {
  const token = await getAccessToken();
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers },
  });
  if (res.status === 401 && !retried) {
    await getAccessToken(true);
    return sp(path, init, true);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string; reason?: string } };
    throw new SpotifyError(res.status, body.error?.reason, body.error?.message || `Spotify returned ${res.status}`);
  }
  return res;
}

interface SpotifyTrack {
  uri: string;
  id: string;
  name: string;
  duration_ms: number;
  artists: { name: string }[];
  album?: { images?: { url: string; width?: number | null }[] };
}

/** Our Track summary from a Spotify track object; picks a ~300px album image. */
export function toTrack(t: SpotifyTrack): Track {
  const images = [...(t.album?.images ?? [])].sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
  const art = images.find((i) => (i.width ?? 0) >= 250) ?? images[images.length - 1];
  return {
    uri: t.uri,
    id: t.id,
    name: t.name,
    artists: t.artists.map((a) => a.name),
    albumArt: art?.url ?? null,
    durationMs: t.duration_ms,
  };
}

/** v1's trick: add a trailing wildcard to the last word to get better prefix matches. */
export function withWildcard(query: string): string {
  const q = query.trim();
  if (q.length < 2 || q.endsWith("*")) return q;
  const last = q.split(/\s+/).pop() ?? "";
  return /^[a-z0-9]+$/i.test(last) ? `${q}*` : q;
}

export async function searchTracks(query: string, signal?: AbortSignal): Promise<Track[]> {
  const params = new URLSearchParams({ q: withWildcard(query), type: "track", limit: "8" });
  const res = await sp(`/search?${params}`, { signal });
  const body = (await res.json()) as { tracks?: { items?: (SpotifyTrack | null)[] } };
  return (body.tracks?.items ?? []).filter((t): t is SpotifyTrack => !!t?.uri?.startsWith("spotify:track:")).map(toTrack);
}

/** Track id from an open.spotify.com link or spotify:track: URI, else null. */
export function parseTrackRef(text: string): string | null {
  const m = text.trim().match(/^(?:https?:\/\/(?:open|play)\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/|spotify:track:)([A-Za-z0-9]{22})/);
  return m?.[1] ?? null;
}

export async function getTrack(id: string): Promise<Track> {
  const res = await sp(`/tracks/${encodeURIComponent(id)}`);
  return toTrack((await res.json()) as SpotifyTrack);
}

// ---------- Playlists (Auto-DJ seed, history export) ----------

export interface PlaylistSummary {
  id: string;
  uri: string;
  name: string;
  image: string | null;
  owner: string;
  total: number | null;
}

interface SpotifyPlaylist {
  id: string;
  uri: string;
  name: string;
  images?: { url: string; width?: number | null }[] | null;
  owner?: { id?: string; display_name?: string | null };
  items?: { total?: number };
  tracks?: { total?: number };
}

const smallestImage = (images: { url: string; width?: number | null }[] | null | undefined): string | null => {
  const sorted = [...(images ?? [])].sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
  const url = (sorted.find((i) => (i.width ?? 0) >= 150) ?? sorted[sorted.length - 1])?.url ?? null;
  return url?.startsWith("https://") ? url : null;
};

const toPlaylist = (p: SpotifyPlaylist): PlaylistSummary => ({
  id: p.id,
  uri: p.uri,
  name: p.name,
  image: smallestImage(p.images),
  owner: p.owner?.display_name || p.owner?.id || "",
  total: p.items?.total ?? p.tracks?.total ?? null,
});

/** Playlists the user owns or follows (first 50). */
export async function getMyPlaylists(): Promise<PlaylistSummary[]> {
  const res = await sp("/me/playlists?limit=50");
  const body = (await res.json()) as { items?: (SpotifyPlaylist | null)[] };
  return (body.items ?? []).filter((p): p is SpotifyPlaylist => !!p?.id).map(toPlaylist);
}

export async function getPlaylist(id: string): Promise<PlaylistSummary> {
  const res = await sp(`/playlists/${encodeURIComponent(id)}`);
  return toPlaylist((await res.json()) as SpotifyPlaylist);
}

/** Playlist id from an open.spotify.com link or spotify:playlist: URI, else null. */
export function parsePlaylistRef(text: string): string | null {
  const m = text.trim().match(/^(?:https?:\/\/(?:open|play)\.spotify\.com\/(?:intl-[a-z-]+\/)?playlist\/|spotify:playlist:)([A-Za-z0-9]{22})/);
  return m?.[1] ?? null;
}

/** Up to `max` playable tracks of a playlist (local files, episodes and unavailable tracks are skipped). */
export async function getPlaylistTracks(id: string, max = 500): Promise<Track[]> {
  const tracks: Track[] = [];
  for (let offset = 0; tracks.length < max; offset += 100) {
    const res = await sp(`/playlists/${encodeURIComponent(id)}/items?limit=100&offset=${offset}`);
    const body = (await res.json()) as {
      items?: ({ item?: (SpotifyTrack & { type?: string }) | null; track?: (SpotifyTrack & { type?: string }) | null; is_local?: boolean } | null)[];
      next?: string | null;
    };
    for (const entry of body.items ?? []) {
      const t = entry?.item ?? entry?.track;
      if (!t || entry?.is_local || (t.type && t.type !== "track") || !/^spotify:track:[A-Za-z0-9]{22}$/.test(t.uri ?? "")) continue;
      if (!t.duration_ms || !t.artists?.length) continue;
      tracks.push(toTrack(t));
      if (tracks.length >= max) break;
    }
    if (!body.next || !body.items?.length) break;
  }
  return tracks;
}

/** Creates a private playlist in the user's account and fills it; returns its Spotify web link. */
export async function createPlaylistWith(name: string, description: string, uris: string[]): Promise<string> {
  const res = await sp("/me/playlists", { method: "POST", body: JSON.stringify({ name, description, public: false }) });
  const playlist = (await res.json()) as { id: string; external_urls?: { spotify?: string } };
  for (let i = 0; i < uris.length; i += 100) {
    await sp(`/playlists/${encodeURIComponent(playlist.id)}/items`, { method: "POST", body: JSON.stringify({ uris: uris.slice(i, i + 100) }) });
  }
  return playlist.external_urls?.spotify ?? `https://open.spotify.com/playlist/${playlist.id}`;
}

export interface Device {
  id: string;
  name: string;
  type: string;
  is_active: boolean;
}

export async function getDevices(): Promise<Device[]> {
  const res = await sp("/me/player/devices");
  const body = (await res.json()) as { devices?: (Device & { id: string | null })[] };
  return (body.devices ?? []).filter((d): d is Device => !!d.id);
}

export async function playOnDevice(deviceId: string, uri: string, positionMs: number): Promise<void> {
  await sp(`/me/player/play?device_id=${encodeURIComponent(deviceId)}`, {
    method: "PUT",
    body: JSON.stringify({ uris: [uri], position_ms: Math.max(0, Math.round(positionMs)) }),
  });
}

/** Make `deviceId` the account's active player without starting playback (what the Phase 0 spike did before playing). */
export async function transferPlayback(deviceId: string): Promise<void> {
  await sp("/me/player", { method: "PUT", body: JSON.stringify({ device_ids: [deviceId], play: false }) });
}

export async function pauseDevice(deviceId: string): Promise<void> {
  try {
    await sp(`/me/player/pause?device_id=${encodeURIComponent(deviceId)}`, { method: "PUT" });
  } catch (e) {
    // Pausing something that's already paused/stopped is fine.
    if (!(e instanceof SpotifyError && (e.status === 403 || e.status === 404))) throw e;
  }
}

/** A short, human message for common playback failures. */
export function describePlaybackError(e: unknown): string {
  if (e instanceof SpotifyError) {
    if (e.reason === "PREMIUM_REQUIRED" || e.status === 403) return "Spotify refused playback. Playback control needs Spotify Premium.";
    if (e.reason === "NO_ACTIVE_DEVICE" || e.status === 404) return "That device isn't available. Open Spotify on it and refresh the device list.";
    if (e.status === 429) return "Spotify is rate-limiting us; try again in a moment.";
    return e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

export async function seekDevice(deviceId: string, positionMs: number): Promise<void> {
  await sp(`/me/player/seek?position_ms=${Math.max(0, Math.round(positionMs))}&device_id=${encodeURIComponent(deviceId)}`, { method: "PUT" });
}

/** GET /me/player plus the request round trip (progress_ms was sampled roughly mid-flight). */
export async function getPlaybackState(): Promise<{ state: ConnectStateLike | null; rttMs: number }> {
  const t0 = performance.now();
  const res = await sp("/me/player");
  const rttMs = performance.now() - t0;
  if (res.status === 204) return { state: null, rttMs };
  const text = await res.text();
  return { state: text ? (JSON.parse(text) as ConnectStateLike) : null, rttMs };
}
