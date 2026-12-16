// Pure room state transitions. No I/O, no clocks, no randomness: callers pass `now` and ids.
// RoomDO persists the resulting state and broadcasts what changed.

import type { ErrorCode } from "../shared/protocol";
import { AUTO_DJ, type AutoDjSource, type NowPlaying, type QueueItem, type RoomSettings, type SeedInfo, type SkipState, type Track, type UserSummary } from "../shared/types";

export interface RoomState {
  settings: RoomSettings;
  queue: QueueItem[];
  nowPlaying: NowPlaying | null;
  /** User ids voting to skip the current track; cleared whenever a track starts. */
  skipVotes: string[];
}

/** A finished/skipped play, appended to the room's history. */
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
  skipChanged?: boolean;
  settingsChanged?: boolean;
  ended?: PlayRecord;
  error?: { code: ErrorCode; message: string };
}

/** What Auto-DJ would play next, chosen by the caller (RoomDO queries its tables; logic stays pure). */
export interface AutoPick {
  track: Track;
  from: AutoDjSource;
}

type SettingsInput = Pick<RoomSettings, "slug" | "name" | "ownerId"> & Partial<RoomSettings>;

/** Gap between tracks, so every client has a moment to settle before the next one starts. */
export const TRACK_GAP_MS = 1_500;
export const MAX_QUEUE = 200;

const withDefaults = (s: SettingsInput): RoomSettings => ({
  ...s,
  queueLocked: s.queueLocked ?? false,
  autoDj: s.autoDj ?? true,
  seed: s.seed ?? null,
});

export const initialState = (settings: SettingsInput): RoomState => ({
  settings: withDefaults(settings),
  queue: [],
  nowPlaying: null,
  skipVotes: [],
});

/** Fills in fields added after a room's state was first saved (older rooms predate skip votes, the lock and Auto-DJ). */
export function upgradeState(raw: Omit<Partial<RoomState>, "settings"> & { settings: SettingsInput }): RoomState {
  return {
    settings: withDefaults(raw.settings),
    queue: raw.queue ?? [],
    nowPlaying: raw.nowPlaying ?? null,
    skipVotes: raw.skipVotes ?? [],
  };
}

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

/** More than half of the people present. */
export const skipNeeded = (presentCount: number): number => Math.floor(Math.max(1, presentCount) / 2) + 1;

/** Skip votes as clients should see them: only from people present. */
export function skipState(state: RoomState, presentIds: string[]): SkipState {
  return { votes: state.skipVotes.filter((id) => presentIds.includes(id)), needed: skipNeeded(presentIds.length) };
}

/**
 * Pops the top of the queue into nowPlaying. With an empty queue, plays the Auto-DJ pick if Auto-DJ is on,
 * else clears nowPlaying. Always resets skip votes.
 */
function startNext(state: RoomState, now: number, playId: string, auto: AutoPick | null = null): RoomState {
  const [next, ...rest] = state.queue;
  if (!next) {
    if (auto && state.settings.autoDj) {
      return { ...state, nowPlaying: { playId, track: auto.track, queuedBy: AUTO_DJ, startedAt: now, pausedAt: null, autoDj: auto.from }, skipVotes: [] };
    }
    return { ...state, nowPlaying: null, skipVotes: [] };
  }
  return {
    ...state,
    queue: rest,
    nowPlaying: { playId, track: next.track, queuedBy: next.queuedBy, startedAt: now, pausedAt: null },
    skipVotes: [],
  };
}

/** Ends the current track (finished or skipped) and starts the next one. */
function endCurrent(state: RoomState, now: number, playId: string, reason: PlayRecord["endedReason"], auto: AutoPick | null): Transition {
  const np = state.nowPlaying!;
  const ended: PlayRecord = { playId: np.playId, track: np.track, queuedBy: np.queuedBy, startedAt: np.startedAt, endedAt: now, endedReason: reason };
  const next = startNext(state, now, playId, auto);
  return { state: next, queueChanged: next.queue !== state.queue, nowPlayingChanged: true, skipChanged: true, ended };
}

export function addTrack(state: RoomState, track: Track, user: UserSummary, now: number, itemId: string, playId: string): Transition {
  if (state.settings.queueLocked && user.id !== state.settings.ownerId) {
    return fail(state, "queue_locked", "The owner has locked the queue.");
  }
  if (state.queue.length >= MAX_QUEUE) return fail(state, "queue_full", `The queue is full (${MAX_QUEUE} tracks).`);
  const item: QueueItem = { id: itemId, track, queuedBy: user, queuedAt: now, voters: [] };
  const queued: RoomState = { ...state, queue: sortQueue([...state.queue, item]) };
  // Nothing playing (and not paused, which implies nowPlaying exists): start right away.
  if (!state.nowPlaying) {
    return { state: startNext(queued, now, playId), queueChanged: true, nowPlayingChanged: true, skipChanged: true };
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
export function advance(state: RoomState, now: number, playId: string, auto: AutoPick | null = null): Transition {
  const endsAt = trackEndsAt(state.nowPlaying);
  if (endsAt === null || now < endsAt - 250) return unchanged(state);
  return endCurrent(state, now, playId, "finished", auto);
}

/** Votes to skip; skips if this vote reaches the threshold among people present. */
export function voteSkip(state: RoomState, userId: string, presentIds: string[], now: number, playId: string, auto: AutoPick | null = null): Transition {
  const np = state.nowPlaying;
  if (!np || np.pausedAt !== null) return fail(state, "nothing_playing", "Nothing is playing.");
  if (state.skipVotes.includes(userId)) return unchanged(state);
  const voted: RoomState = { ...state, skipVotes: [...state.skipVotes, userId] };
  return reconcileSkip(voted, presentIds, now, playId, true, auto);
}

export function unvoteSkip(state: RoomState, userId: string): Transition {
  if (!state.skipVotes.includes(userId)) return unchanged(state);
  return { state: { ...state, skipVotes: state.skipVotes.filter((id) => id !== userId) }, queueChanged: false, nowPlayingChanged: false, skipChanged: true };
}

/**
 * Re-checks skip votes against who is present (called on votes and on presence changes):
 * someone leaving can push the remaining votes over the line.
 */
export function reconcileSkip(state: RoomState, presentIds: string[], now: number, playId: string, changed = false, auto: AutoPick | null = null): Transition {
  const np = state.nowPlaying;
  if (!np || np.pausedAt !== null || presentIds.length === 0) {
    return { ...unchanged(state), skipChanged: changed };
  }
  const { votes, needed } = skipState(state, presentIds);
  if (votes.length >= needed) return endCurrent(state, now, playId, "skipped", auto);
  return { ...unchanged(state), skipChanged: changed };
}

export function ownerSkip(state: RoomState, userId: string, now: number, playId: string, auto: AutoPick | null = null): Transition {
  if (userId !== state.settings.ownerId) return fail(state, "forbidden", "Only the room owner can skip directly.");
  if (!state.nowPlaying || state.nowPlaying.pausedAt !== null) return fail(state, "nothing_playing", "Nothing is playing.");
  return endCurrent(state, now, playId, "skipped", auto);
}

export function setLock(state: RoomState, userId: string, locked: boolean): Transition {
  if (userId !== state.settings.ownerId) return fail(state, "forbidden", "Only the room owner can lock the queue.");
  if (state.settings.queueLocked === locked) return unchanged(state);
  return { state: { ...state, settings: { ...state.settings, queueLocked: locked } }, queueChanged: false, nowPlayingChanged: false, settingsChanged: true };
}

export function setAutoDj(state: RoomState, userId: string, enabled: boolean): Transition {
  if (userId !== state.settings.ownerId) return fail(state, "forbidden", "Only the room owner can change Auto-DJ.");
  if (state.settings.autoDj === enabled) return unchanged(state);
  return { state: { ...state, settings: { ...state.settings, autoDj: enabled } }, queueChanged: false, nowPlayingChanged: false, settingsChanged: true };
}

/** Sets or clears the seed playlist's summary (the tracks themselves live in RoomDO's seed_tracks table). */
export function setSeed(state: RoomState, userId: string, seed: SeedInfo | null): Transition {
  if (userId !== state.settings.ownerId) return fail(state, "forbidden", "Only the room owner can set the seed playlist.");
  return { state: { ...state, settings: { ...state.settings, seed } }, queueChanged: false, nowPlayingChanged: false, settingsChanged: true };
}

/** An idle room (nothing playing, not paused) starts Auto-DJ, e.g. right after a seed is set or Auto-DJ is turned on. */
export function startIfIdle(state: RoomState, now: number, playId: string, auto: AutoPick | null): Transition {
  if (state.nowPlaying || state.queue.length > 0 || !auto || !state.settings.autoDj) return unchanged(state);
  return { state: startNext(state, now, playId, auto), queueChanged: false, nowPlayingChanged: true, skipChanged: true };
}

/** Last listener left: freeze the clock (and drop skip votes; nobody is left to have cast them). */
export function pause(state: RoomState, now: number): Transition {
  const np = state.nowPlaying;
  if (!np || np.pausedAt !== null) return unchanged(state);
  return {
    state: { ...state, nowPlaying: { ...np, pausedAt: now }, skipVotes: [] },
    queueChanged: false,
    nowPlayingChanged: true,
    skipChanged: state.skipVotes.length > 0,
  };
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
    return { state: startNext(state, now, playId), queueChanged: true, nowPlayingChanged: true, skipChanged: true };
  }
  return unchanged(state);
}
