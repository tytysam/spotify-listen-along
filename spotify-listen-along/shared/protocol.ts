// WebSocket protocol between the client and a RoomDO. JSON messages with a `type` field.
// Later phases add chat, reactions, skip votes and owner controls (see DESIGN.md).

import type { NowPlaying, QueueItem, RoomSettings, Track, UserSummary } from "./types";

export type ClientMsg =
  | { type: "queue.add"; track: Track }
  | { type: "queue.vote"; id: string }
  | { type: "queue.unvote"; id: string }
  | { type: "queue.remove"; id: string }
  | { type: "ping"; t0: number };

export type ServerMsg =
  | {
      type: "snapshot";
      settings: RoomSettings;
      queue: QueueItem[];
      nowPlaying: NowPlaying | null;
      presence: UserSummary[];
      serverNow: number;
    }
  | { type: "queue"; items: QueueItem[] }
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
  | "queue_full";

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
  if (typeof raw !== "string" || raw.length > 10_000) return null;
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!m || typeof m !== "object") return null;
  const msg = m as Record<string, unknown>;
  switch (msg.type) {
    case "queue.add": {
      const track = parseTrack(msg.track);
      return track ? { type: "queue.add", track } : null;
    }
    case "queue.vote":
    case "queue.unvote":
    case "queue.remove":
      return isStr(msg.id, 100) ? { type: msg.type, id: msg.id } : null;
    case "ping":
      return typeof msg.t0 === "number" && Number.isFinite(msg.t0) ? { type: "ping", t0: msg.t0 } : null;
    default:
      return null;
  }
}
