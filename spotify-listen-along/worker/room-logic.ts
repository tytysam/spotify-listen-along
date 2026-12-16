// Pure room state transitions. No I/O, no clocks, no randomness: callers pass `now` and ids.
// RoomDO persists the resulting state and broadcasts what changed.

import type { ErrorCode } from "../shared/protocol";
import type { NowPlaying, QueueItem, RoomSettings, Track, UserSummary } from "../shared/types";

export interface RoomState {
  settings: RoomSettings;
  queue: QueueItem[];
  nowPlaying: NowPlaying | null;
}

/** A finished/removed play, appended to the room's history. */
export interface PlayRecord {
  playId: string;
  track: Track;
  queuedBy: UserSummary;
  startedAt: number;
  endedAt: number;
  endedReason: "finished" | "skipped";
}

export interface Transition {
  state: RoomState;
  queueChanged: boolean;
  nowPlayingChanged: boolean;
  ended?: PlayRecord;
  error?: { code: ErrorCode; message: string };
}

/** Gap between tracks, so every client has a moment to settle before the next one starts. */
export const TRACK_GAP_MS = 1_500;
export const MAX_QUEUE = 200;

export const initialState = (settings: RoomSettings): RoomState => ({ settings, queue: [], nowPlaying: null });

const unchanged = (state: RoomState): Transition => ({ state, queueChanged: false, nowPlayingChanged: false });
const fail = (state: RoomState, code: ErrorCode, message: string): Transition => ({ ...unchanged(state), error: { code, message } });

/** Most votes first; ties broken by who queued first. (v1 lost queuedAt, so ties sorted on NaN.) */
export function sortQueue(queue: QueueItem[]): QueueItem[] {
  return [...queue].sort((a, b) => b.voters.length - a.voters.length || a.queuedAt - b.queuedAt);
}

/** When the alarm for the current track should fire, or null if nothing is advancing. */
export function trackEndsAt(np: NowPlaying | null): number | null {
  if (!np || np.pausedAt !== null) return null;
  return np.startedAt + np.track.durationMs + TRACK_GAP_MS;
}

/** Current playback position in ms (frozen while paused). */
export function positionMs(np: NowPlaying, now: number): number {
  return (np.pausedAt ?? now) - np.startedAt;
}

/** Pops the top of the queue into nowPlaying (or clears nowPlaying if the queue is empty). */
function startNext(state: RoomState, now: number, playId: string): RoomState {
  const [next, ...rest] = state.queue;
  if (!next) return { ...state, nowPlaying: null };
  return {
    ...state,
    queue: rest,
    nowPlaying: { playId, track: next.track, queuedBy: next.queuedBy, startedAt: now, pausedAt: null },
  };
}

export function addTrack(state: RoomState, track: Track, user: UserSummary, now: number, itemId: string, playId: string): Transition {
  if (state.queue.length >= MAX_QUEUE) return fail(state, "queue_full", `The queue is full (${MAX_QUEUE} tracks).`);
  const item: QueueItem = { id: itemId, track, queuedBy: user, queuedAt: now, voters: [] };
  const queued: RoomState = { ...state, queue: sortQueue([...state.queue, item]) };
  // Nothing playing (and not paused, which implies nowPlaying exists): start right away.
  if (!state.nowPlaying) {
    return { state: startNext(queued, now, playId), queueChanged: true, nowPlayingChanged: true };
  }
  return { state: queued, queueChanged: true, nowPlayingChanged: false };
}

export function vote(state: RoomState, itemId: string, userId: string): Transition {
  const item = state.queue.find((i) => i.id === itemId);
  if (!item) return fail(state, "not_found", "That track is no longer in the queue.");
  if (item.queuedBy.id === userId) return fail(state, "forbidden", "You can't vote for your own track.");
  if (item.voters.includes(userId)) return fail(state, "already_voted", "You already voted for this track.");
  const queue = sortQueue(state.queue.map((i) => (i.id === itemId ? { ...i, voters: [...i.voters, userId] } : i)));
  return { state: { ...state, queue }, queueChanged: true, nowPlayingChanged: false };
}

export function unvote(state: RoomState, itemId: string, userId: string): Transition {
  const item = state.queue.find((i) => i.id === itemId);
  if (!item) return fail(state, "not_found", "That track is no longer in the queue.");
  if (!item.voters.includes(userId)) return unchanged(state);
  const queue = sortQueue(state.queue.map((i) => (i.id === itemId ? { ...i, voters: i.voters.filter((v) => v !== userId) } : i)));
  return { state: { ...state, queue }, queueChanged: true, nowPlayingChanged: false };
}

/** The person who queued a track, or the room owner, may remove it. */
export function removeTrack(state: RoomState, itemId: string, userId: string): Transition {
  const item = state.queue.find((i) => i.id === itemId);
  if (!item) return fail(state, "not_found", "That track is no longer in the queue.");
  if (item.queuedBy.id !== userId && state.settings.ownerId !== userId) {
    return fail(state, "forbidden", "Only the person who queued a track (or the room owner) can remove it.");
  }
  return { state: { ...state, queue: state.queue.filter((i) => i.id !== itemId) }, queueChanged: true, nowPlayingChanged: false };
}

/**
 * Called when the alarm fires. Ends the current track if it is due and starts the next one.
 * Returns unchanged state if nothing is due (stale or early alarm); the caller re-arms from trackEndsAt().
 */
export function advance(state: RoomState, now: number, playId: string): Transition {
  const endsAt = trackEndsAt(state.nowPlaying);
  if (endsAt === null || now < endsAt - 250) return unchanged(state);
  const np = state.nowPlaying!;
  const ended: PlayRecord = {
    playId: np.playId,
    track: np.track,
    queuedBy: np.queuedBy,
    startedAt: np.startedAt,
    endedAt: now,
    endedReason: "finished",
  };
  const next = startNext(state, now, playId);
  return { state: next, queueChanged: next.queue !== state.queue, nowPlayingChanged: true, ended };
}

/** Last listener left: freeze the clock. */
export function pause(state: RoomState, now: number): Transition {
  const np = state.nowPlaying;
  if (!np || np.pausedAt !== null) return unchanged(state);
  return { state: { ...state, nowPlaying: { ...np, pausedAt: now } }, queueChanged: false, nowPlayingChanged: true };
}

/** First listener is back: shift the clock forward by the time spent paused. */
export function resume(state: RoomState, now: number, playId: string): Transition {
  const np = state.nowPlaying;
  if (np && np.pausedAt !== null) {
    const startedAt = np.startedAt + (now - np.pausedAt);
    return { state: { ...state, nowPlaying: { ...np, startedAt, pausedAt: null } }, queueChanged: false, nowPlayingChanged: true };
  }
  // Defensive: idle room with a non-empty queue (shouldn't happen, but never get stuck).
  if (!np && state.queue.length > 0) {
    return { state: startNext(state, now, playId), queueChanged: true, nowPlayingChanged: true };
  }
  return unchanged(state);
}
