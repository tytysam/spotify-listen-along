// Room state on the client, fed entirely by ServerMsg from the RoomDO.

import { create } from "zustand";
import type { ServerMsg } from "../shared/protocol";
import type { NowPlaying, QueueItem, RoomSettings, UserSummary } from "../shared/types";
import type { SocketStatus } from "./lib/room-socket";

interface RoomStore {
  status: SocketStatus;
  settings: RoomSettings | null;
  queue: QueueItem[];
  nowPlaying: NowPlaying | null;
  presence: UserSummary[];
  /** Last error the room sent us (cleared after a few seconds by the UI). */
  error: { message: string; at: number } | null;
  /** Reads the room's clock (set by the Room page once the socket exists). */
  clock: () => number;

  apply: (msg: ServerMsg) => void;
  setStatus: (status: SocketStatus) => void;
  setClock: (clock: () => number) => void;
  clearError: () => void;
  reset: () => void;
}

const empty = {
  status: "connecting" as SocketStatus,
  settings: null,
  queue: [],
  nowPlaying: null,
  presence: [],
  error: null,
  clock: () => Date.now(),
};

export const useRoom = create<RoomStore>()((set) => ({
  ...empty,
  apply: (msg) => {
    switch (msg.type) {
      case "snapshot":
        return set({ settings: msg.settings, queue: msg.queue, nowPlaying: msg.nowPlaying, presence: msg.presence });
      case "queue":
        return set({ queue: msg.items });
      case "nowPlaying":
        return set({ nowPlaying: msg.nowPlaying });
      case "presence":
        return set({ presence: msg.users });
      case "error":
        return set({ error: { message: msg.message, at: Date.now() } });
      case "pong":
        return;
    }
  },
  setStatus: (status) => set({ status }),
  setClock: (clock) => set({ clock }),
  clearError: () => set({ error: null }),
  reset: () => set(empty),
}));
