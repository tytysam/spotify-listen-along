// Domain types shared by the Worker, the RoomDO and the React client.

/** The track summary the client sends when queueing (taken from Spotify search). */
export interface Track {
  uri: string; // spotify:track:<22 base62 chars>
  id: string;
  name: string;
  artists: string[];
  albumArt: string | null;
  durationMs: number;
}

export interface UserSummary {
  id: string; // Spotify user id
  name: string;
  image: string | null;
}

export interface QueueItem {
  id: string;
  track: Track;
  queuedBy: UserSummary;
  queuedAt: number;
  voters: string[]; // user ids
}

export interface NowPlaying {
  playId: string;
  track: Track;
  queuedBy: UserSummary;
  /** Room-clock ms timestamp at which position 0 of the track would have played. */
  startedAt: number;
  /** Set while the room is empty; playback is frozen at (pausedAt - startedAt). */
  pausedAt: number | null;
}

export interface RoomSettings {
  slug: string;
  name: string;
  ownerId: string;
  /** While true, only the owner can add tracks. */
  queueLocked: boolean;
}

export interface ChatMessage {
  id: string;
  user: UserSummary;
  text: string;
  at: number;
}

export const REACTION_EMOJI = ["🔥", "❤️", "😂", "🙌", "😮", "💀"] as const;
export type ReactionEmoji = (typeof REACTION_EMOJI)[number];

export interface Reaction {
  id: string;
  playId: string;
  user: UserSummary;
  emoji: ReactionEmoji;
  /** Position in the track when it was sent, stamped by the room. */
  offsetMs: number;
  at: number;
}

export interface SkipState {
  /** User ids of present listeners who voted to skip the current track. */
  votes: string[];
  needed: number;
}

export interface RoomSummary {
  slug: string;
  name: string;
  ownerId: string;
  createdAt: number;
}
