// Fake room data for /dev/styles. Covers are drawn on a canvas so they need no network (and the
// album-colour code can read them); one track uses a real Spotify image to exercise that path.

import type { ChatMessage, HistoryPlay, QueueItem, Reaction, RoomSettings, Track, UserSummary } from "../../shared/types";

export const me: UserSummary = { id: "me", name: "Tyler Charles Samuelson", image: null };
export const nate: UserSummary = { id: "nate", name: "Nate Faflick", image: null };
export const trey: UserSummary = { id: "trey", name: "treycullins64", image: null };
export const people = [me, nate, trey];

function cover(a: string, b: string, c: string, seed: number): string {
  const size = 300;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const g = ctx.createLinearGradient(0, 0, size, size);
  g.addColorStop(0, a);
  g.addColorStop(1, b);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  let r = seed;
  const rand = () => ((r = (r * 9301 + 49297) % 233280) / 233280);
  for (let i = 0; i < 5; i++) {
    ctx.globalAlpha = 0.25 + rand() * 0.4;
    ctx.fillStyle = i % 2 ? c : "#fdfbf5";
    ctx.beginPath();
    ctx.arc(rand() * size, rand() * size, 20 + rand() * 90, 0, Math.PI * 2);
    ctx.fill();
  }
  return canvas.toDataURL("image/png");
}

const t = (n: number, name: string, artists: string[], art: string | null, mins = 3.4): Track => ({
  uri: `spotify:track:${String(n).padStart(22, "0")}`,
  id: String(n).padStart(22, "0"),
  name,
  artists,
  albumArt: art,
  durationMs: Math.round(mins * 60_000),
});

export function makeTracks(): Track[] {
  return [
    t(1, "Young Adult", ["Ritt Momney"], "https://i.scdn.co/image/ab67616d00001e02ff9ca10b55ce82ae553c8228", 3.6),
    t(2, "Bam Bam", ["Sister Nancy"], cover("#f9d423", "#e65c00", "#2b1b0e", 3), 3.5),
    t(3, "Last", ["Tourist", "The Range"], cover("#1d4e89", "#00b2ca", "#f79256", 7), 4.1),
    t(4, "Pink + White", ["Frank Ocean"], cover("#ffafbd", "#ffc3a0", "#6a3d9a", 11), 3.1),
    t(5, "A Long Song Title That Keeps Going To Test Wrapping In The Card", ["Somebody", "Somebody Else", "A Third Person"], cover("#134e5e", "#71b280", "#fdfbf5", 19), 5.2),
    t(6, "Greyscale", ["No Colour"], cover("#2b2b2b", "#bdbdbd", "#ffffff", 23), 2.8),
    t(7, "No Art", ["Mystery"], null, 3),
  ];
}

export const settingsFor = (ownerId: string): RoomSettings => ({
  slug: "sunday-dinner-ab12",
  name: "Sunday Dinner",
  ownerId,
  queueLocked: false,
  autoDj: true,
  seed: { uri: "spotify:playlist:" + "a".repeat(22), name: "Late Night Drive", image: null, trackCount: 87 },
});

export function makeQueue(tracks: Track[]): QueueItem[] {
  const now = Date.now();
  return [
    { id: "q1", track: tracks[1]!, queuedBy: nate, queuedAt: now - 300_000, voters: ["me", "trey"] },
    { id: "q2", track: tracks[2]!, queuedBy: me, queuedAt: now - 200_000, voters: [] },
    { id: "q3", track: tracks[3]!, queuedBy: trey, queuedAt: now - 100_000, voters: ["nate"] },
    { id: "q4", track: tracks[4]!, queuedBy: nate, queuedAt: now - 50_000, voters: [] },
  ];
}

export function makeChat(): ChatMessage[] {
  const now = Date.now();
  return [
    { id: "c1", user: nate, text: "this room is so back", at: now - 600_000 },
    { id: "c2", user: nate, text: "who queued the sister nancy 🙌", at: now - 590_000 },
    { id: "c3", user: me, text: "guilty", at: now - 400_000 },
    { id: "c4", user: trey, text: "skip-voting anything under 120bpm tonight, fair warning", at: now - 90_000 },
  ];
}

export function makeReactions(playId: string, durationMs: number): Reaction[] {
  const emoji = ["🔥", "❤️", "😂", "🙌", "😮"] as const;
  return [0.08, 0.15, 0.16, 0.31, 0.44].map((f, i) => ({
    id: `r${i}`,
    playId,
    user: people[i % 3]!,
    emoji: emoji[i]!,
    offsetMs: Math.round(durationMs * f),
    at: Date.now(),
  }));
}

export function makeHistory(tracks: Track[]): HistoryPlay[] {
  const now = Date.now();
  const day = 86_400_000;
  const rows: [number, number, UserSummary, "finished" | "skipped", { emoji: string; count: number }[]][] = [
    [2, 20 * 60_000, nate, "finished", [{ emoji: "🔥", count: 4 }, { emoji: "🙌", count: 2 }]],
    [3, 26 * 60_000, { id: "auto-dj", name: "Auto-DJ", image: null }, "skipped", []],
    [4, 31 * 60_000, trey, "finished", [{ emoji: "❤️", count: 3 }]],
    [5, day + 60_000, me, "finished", [{ emoji: "😂", count: 1 }]],
    [6, day + 9 * 60_000, nate, "finished", []],
  ];
  return rows.map(([i, ago, by, reason, reactions]) => ({
    playId: `h${i}`,
    track: tracks[i - 1]!,
    queuedBy: by,
    startedAt: now - ago,
    endedAt: now - ago + 180_000,
    endedReason: reason,
    reactions,
  }));
}
