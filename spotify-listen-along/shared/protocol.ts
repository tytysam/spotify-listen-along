// WebSocket protocol between the client and a RoomDO. JSON messages with a `type` field.
// Phase 3 added chat, reactions, skip votes and owner controls; Phase 4 adds history and Auto-DJ (see DESIGN.md).

import { REACTION_EMOJI, type ChatMessage, type SeedInfo, type NowPlaying, type QueueItem, type Reaction, type ReactionEmoji, type RoomSettings, type SkipState, type Track, type UserSummary } from "./types";

export type ClientMsg =
  | { type: "queue.add"; track: Track }
  | { type: "queue.vote"; id: string }
  | { type: "queue.unvote"; id: string }
  | { type: "queue.remove"; id: string }
  | { type: "chat.send"; text: string }
  | { type: "react"; emoji: ReactionEmoji }
  | { type: "skip.vote" }
  | { type: "skip.unvote" }
  | { type: "owner.skip" }
  | { type: "owner.lock"; locked: boolean }
  | { type: "owner.seed"; seed: Omit<SeedInfo, "trackCount">; tracks: Track[] }
  | { type: "owner.unseed" }
  | { type: "owner.autodj"; enabled: boolean }
  | { type: "ping"; t0: number };

export type ServerMsg =
  | {
      type: "snapshot";
      settings: RoomSettings;
      queue: QueueItem[];
      nowPlaying: NowPlaying | null;
      presence: UserSummary[];
      chat: ChatMessage[];
      /** Reactions on the current play. */
      reactions: Reaction[];
      skip: SkipState;
      serverNow: number;
    }
  | { type: "queue"; items: QueueItem[] }
  | { type: "chat"; message: ChatMessage }
  | { type: "reaction"; reaction: Reaction }
  | { type: "skip"; skip: SkipState }
  | { type: "settings"; settings: RoomSettings }
  | { type: "nowPlaying"; nowPlaying: NowPlaying | null; serverNow: number }
  | { type: "presence"; users: UserSummary[] }
  | { type: "pong"; t0: number; serverNow: number }
  | { type: "error"; code: ErrorCode; message: string };

export type ErrorCode =
  | "bad_message"
  | "invalid_track"
  | "not_found"
  | "forbidden"
  | "already_voted"
  | "queue_full"
  | "queue_locked"
  | "nothing_playing"
  | "rate_limited"
  | "empty_seed";

export const SEED_MAX_TRACKS = 500;
const PLAYLIST_URI = /^spotify:playlist:[A-Za-z0-9]{22}$/;
const MAX_FRAME = 10_000;
/** owner.seed carries up to 500 tracks; every other message is tiny. */
const MAX_SEED_FRAME = 600_000;

export const CHAT_MAX_LENGTH = 500;

const TRACK_URI = /^spotify:track:[A-Za-z0-9]{22}$/;
const MAX_STR = 300;

const isStr = (v: unknown, max = MAX_STR): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

/** Validates and normalizes a client-sent track. Returns null if anything is off. */
export function parseTrack(v: unknown): Track | null {
  if (!v || typeof v !== "object") return null;
  const t = v as Record<string, unknown>;
  if (!isStr(t.uri) || !TRACK_URI.test(t.uri)) return null;
  const id = t.uri.slice("spotify:track:".length);
  if (t.id !== id) return null;
  if (!isStr(t.name)) return null;
  if (!Array.isArray(t.artists) || t.artists.length === 0 || t.artists.length > 20 || !t.artists.every((a) => isStr(a))) {
    return null;
  }
  if (t.albumArt !== null && !(isStr(t.albumArt, 1000) && /^https:\/\//.test(t.albumArt))) return null;
  if (typeof t.durationMs !== "number" || !Number.isInteger(t.durationMs) || t.durationMs < 1_000 || t.durationMs > 2 * 3600_000) {
    return null;
  }
  return {
    uri: t.uri,
    id,
    name: t.name,
    artists: t.artists as string[],
    albumArt: t.albumArt,
    durationMs: t.durationMs,
  };
}

/** Parses a raw WebSocket frame into a ClientMsg, or null if malformed. */
export function parseClientMsg(raw: unknown): ClientMsg | null {
  if (typeof raw !== "string" || raw.length > MAX_SEED_FRAME) return null;
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!m || typeof m !== "object") return null;
  const msg = m as Record<string, unknown>;
  if (raw.length > MAX_FRAME && msg.type !== "owner.seed") return null;
  switch (msg.type) {
    case "queue.add": {
      const track = parseTrack(msg.track);
      return track ? { type: "queue.add", track } : null;
    }
    case "queue.vote":
    case "queue.unvote":
    case "queue.remove":
      return isStr(msg.id, 100) ? { type: msg.type, id: msg.id } : null;
    case "chat.send": {
      const text = typeof msg.text === "string" ? msg.text.trim() : "";
      return text.length > 0 && text.length <= CHAT_MAX_LENGTH ? { type: "chat.send", text } : null;
    }
    case "react":
      return (REACTION_EMOJI as readonly unknown[]).includes(msg.emoji) ? { type: "react", emoji: msg.emoji as ReactionEmoji } : null;
    case "skip.vote":
    case "skip.unvote":
    case "owner.skip":
      return { type: msg.type };
    case "owner.seed": {
      const seed = msg.seed as Record<string, unknown> | null;
      if (!seed || typeof seed !== "object" || !isStr(seed.uri) || !PLAYLIST_URI.test(seed.uri) || !isStr(seed.name)) return null;
      const image = seed.image === null || (isStr(seed.image, 1000) && /^https:\/\//.test(seed.image)) ? (seed.image as string | null) : null;
      if (!Array.isArray(msg.tracks) || msg.tracks.length === 0 || msg.tracks.length > SEED_MAX_TRACKS) return null;
      const seen = new Set<string>();
      const tracks: Track[] = [];
      for (const raw of msg.tracks) {
        const t = parseTrack(raw);
        if (t && !seen.has(t.id)) {
          seen.add(t.id);
          tracks.push(t);
        }
      }
      return tracks.length ? { type: "owner.seed", seed: { uri: seed.uri, name: seed.name, image }, tracks } : null;
    }
    case "owner.unseed":
      return { type: "owner.unseed" };
    case "owner.autodj":
      return typeof msg.enabled === "boolean" ? { type: "owner.autodj", enabled: msg.enabled } : null;
    case "owner.lock":
      return typeof msg.locked === "boolean" ? { type: "owner.lock", locked: msg.locked } : null;
    case "ping":
      return typeof msg.t0 === "number" && Number.isFinite(msg.t0) ? { type: "ping", t0: msg.t0 } : null;
    default:
      return null;
  }
}
