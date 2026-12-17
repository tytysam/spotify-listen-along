// Pure playback-sync rules. No DOM, no I/O, no clocks: callers pass measurements in.
// Used by PlaybackController; unit-tested in test/sync.test.ts.

export type PlayerMode = "browser" | "connect";

/** Re-seek when further than this from the room clock. */
export const DRIFT_THRESHOLD_MS: Record<PlayerMode, number> = { browser: 750, connect: 2500 };
/** How often the drift loop measures. Browser reads local SDK state (free); Connect polls the Web API. */
export const CHECK_INTERVAL_MS: Record<PlayerMode, number> = { browser: 1_000, connect: 10_000 };
/** No measurements right after a start, while the player buffers. */
export const SETTLE_MS = 1_200;
/** A freshly started device can take a few seconds to show up as Spotify's active player. */
export const ELSEWHERE_GRACE_MS = 5_000;
/** Minimum gap between corrections so we never ping-pong. */
export const COOLDOWN_MS = 3_000;
/** Don't correct in the last stretch of a track; the room is about to advance. */
export const END_GUARD_MS = 1_500;
/** Previously measured ~700ms between "play at X" and audio actually at X. */
export const INITIAL_START_LATENCY_MS = 700;
const MAX_START_LATENCY_MS = 2_500;

/** What the device is doing right now, normalized across SDK and Connect. */
export interface Observation {
  /** Original track URI (after undoing Spotify's market relinking). */
  uri: string;
  positionMs: number;
  paused: boolean;
}

export interface SyncInput {
  mode: PlayerMode;
  wantUri: string;
  durationMs: number;
  /** Where the room says playback should be, right now. */
  expectedMs: number;
  /** null = our device isn't playing anything (or another device took over). */
  observed: Observation | null;
  msSinceStart: number;
  msSinceCorrection: number;
}

export type SyncAction =
  | { kind: "settling" }
  | { kind: "ok"; driftMs: number }
  | { kind: "seek"; targetMs: number; driftMs: number }
  | { kind: "external-pause" }
  | { kind: "external-track"; uri: string }
  | { kind: "elsewhere" };

export function decideSync(i: SyncInput): SyncAction {
  if (i.msSinceStart < SETTLE_MS) return { kind: "settling" };
  if (!i.observed) return i.msSinceStart < ELSEWHERE_GRACE_MS ? { kind: "settling" } : { kind: "elsewhere" };
  if (i.observed.uri !== i.wantUri) {
    // Our track ended and the device auto-advanced in the gap before the room did: not the user's doing.
    if (i.expectedMs >= i.durationMs - END_GUARD_MS) return { kind: "settling" };
    return { kind: "external-track", uri: i.observed.uri };
  }
  const driftMs = Math.round(i.observed.positionMs - i.expectedMs);
  if (i.expectedMs >= i.durationMs - END_GUARD_MS) return { kind: "ok", driftMs };
  if (i.observed.paused) return { kind: "external-pause" };
  if (Math.abs(driftMs) > DRIFT_THRESHOLD_MS[i.mode] && i.msSinceCorrection >= COOLDOWN_MS) {
    return { kind: "seek", targetMs: Math.max(0, Math.round(i.expectedMs)), driftMs };
  }
  return { kind: "ok", driftMs };
}

/**
 * Learn start latency from the first measurement after a start.
 * We asked for position (expected + latency); positive drift means we overshot, so latency should shrink.
 */
export function updateStartLatency(currentMs: number, driftMs: number, alpha = 0.4): number {
  const next = currentMs - alpha * driftMs;
  return Math.round(Math.min(MAX_START_LATENCY_MS, Math.max(0, next)));
}

// ---------- normalizing raw player states into Observations ----------

interface SdkTrack {
  uri: string;
  linked_from?: { uri: string | null } | null;
}

/** Shape of the Web Playback SDK's state (subset). */
export interface SdkStateLike {
  paused: boolean;
  position: number;
  /** ms epoch when `position` was sampled (present in current SDKs). */
  timestamp?: number;
  track_window: { current_track: SdkTrack | null };
}

export function observeSdk(state: SdkStateLike | null, nowMs: number): Observation | null {
  const t = state?.track_window.current_track;
  if (!state || !t) return null;
  const elapsed = !state.paused && state.timestamp ? Math.max(0, nowMs - state.timestamp) : 0;
  return { uri: t.linked_from?.uri || t.uri, positionMs: state.position + elapsed, paused: state.paused };
}

/** Shape of GET /me/player (subset). */
export interface ConnectStateLike {
  device?: { id: string | null } | null;
  is_playing: boolean;
  progress_ms: number | null;
  item?: SdkTrack | null;
}

/** `rttMs` is the request round trip: progress_ms was sampled roughly mid-flight. */
export function observeConnect(state: ConnectStateLike | null, deviceId: string, rttMs: number): Observation | null {
  if (!state?.item || state.device?.id !== deviceId || state.progress_ms === null) return null;
  return {
    uri: state.item.linked_from?.uri || state.item.uri,
    positionMs: state.progress_ms + (state.is_playing ? rttMs / 2 : 0),
    paused: !state.is_playing,
  };
}
