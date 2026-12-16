// Room state on the client, fed entirely by ServerMsg from the RoomDO.

import { create } from "zustand";
import type { ServerMsg } from "../shared/protocol";
import type { ChatMessage, NowPlaying, QueueItem, Reaction, RoomSettings, SkipState, UserSummary } from "../shared/types";
import type { SocketStatus } from "./lib/room-socket";

const CHAT_CAP = 200;
const REACTIONS_CAP = 500;

interface RoomStore {
  status: SocketStatus;
  settings: RoomSettings | null;
  queue: QueueItem[];
  nowPlaying: NowPlaying | null;
  presence: UserSummary[];
  chat: ChatMessage[];
  /** Reactions on the current play (cleared when the track changes). */
  reactions: Reaction[];
  /** Reactions that just arrived, for the floating animation. Consumers remove them when done. */
  floating: Reaction[];
  skip: SkipState;
  /** Last error the room sent us (cleared after a few seconds by the UI). */
  error: { message: string; at: number } | null;
  /** Reads the room's clock (set by the Room page once the socket exists). */
  clock: () => number;

  apply: (msg: ServerMsg) => void;
  setStatus: (status: SocketStatus) => void;
  setClock: (clock: () => number) => void;
  clearError: () => void;
  dropFloating: (id: string) => void;
  reset: () => void;
}

const empty = {
  status: "connecting" as SocketStatus,
  settings: null,
  queue: [],
  nowPlaying: null,
  presence: [],
  chat: [],
  reactions: [],
  floating: [],
  skip: { votes: [], needed: 1 },
  error: null,
  clock: () => Date.now(),
};

export const useRoom = create<RoomStore>()((set) => ({
  ...empty,
  apply: (msg) => {
    switch (msg.type) {
      case "snapshot":
        return set({
          settings: msg.settings,
          queue: msg.queue,
          nowPlaying: msg.nowPlaying,
          presence: msg.presence,
          chat: msg.chat,
          reactions: msg.reactions,
          skip: msg.skip,
        });
      case "queue":
        return set({ queue: msg.items });
      case "nowPlaying":
        return set((s) => ({
          nowPlaying: msg.nowPlaying,
          // A different play means a different track: its reactions start fresh.
          reactions: s.nowPlaying?.playId === msg.nowPlaying?.playId ? s.reactions : [],
        }));
      case "presence":
        return set({ presence: msg.users });
      case "chat":
        return set((s) => ({ chat: [...s.chat, msg.message].slice(-CHAT_CAP) }));
      case "reaction":
        return set((s) =>
          s.nowPlaying?.playId !== msg.reaction.playId
            ? {}
            : { reactions: [...s.reactions, msg.reaction].slice(-REACTIONS_CAP), floating: [...s.floating, msg.reaction].slice(-30) },
        );
      case "skip":
        return set({ skip: msg.skip });
      case "settings":
        return set({ settings: msg.settings });
      case "error":
        return set({ error: { message: msg.message, at: Date.now() } });
      case "pong":
        return;
    }
  },
  setStatus: (status) => set({ status }),
  setClock: (clock) => set({ clock }),
  clearError: () => set({ error: null }),
  dropFloating: (id) => set((s) => ({ floating: s.floating.filter((r) => r.id !== id) })),
  reset: () => set(empty),
}));
