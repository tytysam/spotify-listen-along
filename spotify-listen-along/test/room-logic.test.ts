import { describe, expect, it } from "vitest";
import { parseClientMsg, parseTrack } from "../shared/protocol";
import type { Track, UserSummary } from "../shared/types";
import {
  addTrack,
  advance,
  initialState,
  MAX_QUEUE,
  pause,
  positionMs,
  removeTrack,
  resume,
  sortQueue,
  trackEndsAt,
  TRACK_GAP_MS,
  unvote,
  vote,
  type RoomState,
} from "../worker/room-logic";

const owner: UserSummary = { id: "owner", name: "Owner", image: null };
const alice: UserSummary = { id: "alice", name: "Alice", image: null };
const bob: UserSummary = { id: "bob", name: "Bob", image: null };

const track = (n: number, durationMs = 180_000): Track => ({
  uri: `spotify:track:${String(n).padStart(22, "0")}`,
  id: String(n).padStart(22, "0"),
  name: `Track ${n}`,
  artists: ["Artist"],
  albumArt: null,
  durationMs,
});

const fresh = (): RoomState => initialState({ slug: "room-abcd", name: "Room", ownerId: owner.id });

/** Room playing track 1 (started at t=0) with tracks 2 and 3 queued by alice and bob. */
function busyRoom(): RoomState {
  let s = addTrack(fresh(), track(1), owner, 0, "i1", "p1").state;
  s = addTrack(s, track(2), alice, 10, "i2", "p2").state;
  s = addTrack(s, track(3), bob, 20, "i3", "p3").state;
  return s;
}

describe("addTrack", () => {
  it("starts playing immediately when the room is idle", () => {
    const t = addTrack(fresh(), track(1), alice, 1000, "i1", "p1");
    expect(t.nowPlayingChanged).toBe(true);
    expect(t.state.nowPlaying).toMatchObject({ playId: "p1", startedAt: 1000, pausedAt: null, queuedBy: alice });
    expect(t.state.queue).toEqual([]);
  });

  it("queues behind the current track otherwise", () => {
    const s = busyRoom();
    expect(s.nowPlaying?.track.id).toBe(track(1).id);
    expect(s.queue.map((i) => i.id)).toEqual(["i2", "i3"]);
  });

  it("rejects when the queue is full", () => {
    let s = addTrack(fresh(), track(0), alice, 0, "i0", "p0").state;
    for (let n = 1; n <= MAX_QUEUE; n++) s = addTrack(s, track(n), alice, n, `i${n}`, `p${n}`).state;
    const t = addTrack(s, track(999), alice, 9999, "x", "y");
    expect(t.error?.code).toBe("queue_full");
    expect(t.state).toBe(s);
  });
});

describe("votes and sorting", () => {
  it("sorts by votes, then by queue time (ties are stable, not NaN)", () => {
    let s = busyRoom();
    s = vote(s, "i3", alice.id).state;
    expect(s.queue.map((i) => i.id)).toEqual(["i3", "i2"]);
    s = vote(s, "i2", bob.id).state;
    expect(s.queue.map((i) => i.id)).toEqual(["i2", "i3"]); // 1–1 tie → earlier queuedAt wins
  });

  it("allows one vote per user, and not on your own track", () => {
    let s = busyRoom();
    expect(vote(s, "i2", alice.id).error?.code).toBe("forbidden");
    s = vote(s, "i2", bob.id).state;
    expect(vote(s, "i2", bob.id).error?.code).toBe("already_voted");
    expect(vote(s, "nope", bob.id).error?.code).toBe("not_found");
  });

  it("unvote removes the vote and re-sorts", () => {
    let s = vote(busyRoom(), "i3", alice.id).state;
    s = unvote(s, "i3", alice.id).state;
    expect(s.queue.map((i) => i.id)).toEqual(["i2", "i3"]);
    expect(unvote(s, "i3", alice.id).queueChanged).toBe(false);
  });

  it("sortQueue does not mutate its input", () => {
    const s = busyRoom();
    const before = s.queue.map((i) => i.id);
    sortQueue(s.queue);
    expect(s.queue.map((i) => i.id)).toEqual(before);
  });
});

describe("removeTrack", () => {
  it("lets the person who queued it remove it", () => {
    const t = removeTrack(busyRoom(), "i2", alice.id);
    expect(t.error).toBeUndefined();
    expect(t.state.queue.map((i) => i.id)).toEqual(["i3"]);
  });

  it("lets the owner remove anything", () => {
    expect(removeTrack(busyRoom(), "i3", owner.id).state.queue.map((i) => i.id)).toEqual(["i2"]);
  });

  it("forbids everyone else", () => {
    expect(removeTrack(busyRoom(), "i3", alice.id).error?.code).toBe("forbidden");
  });
});

describe("advance", () => {
  it("does nothing before the track is due", () => {
    const s = busyRoom();
    expect(advance(s, 60_000, "pX").state).toBe(s);
  });

  it("ends the track and starts the next one when due", () => {
    const s = busyRoom();
    const due = trackEndsAt(s.nowPlaying)!;
    expect(due).toBe(180_000 + TRACK_GAP_MS);
    const t = advance(s, due, "pNext");
    expect(t.ended).toMatchObject({ playId: "p1", endedReason: "finished", endedAt: due });
    expect(t.state.nowPlaying).toMatchObject({ playId: "pNext", startedAt: due, queuedBy: alice });
    expect(t.state.queue.map((i) => i.id)).toEqual(["i3"]);
    expect(t.queueChanged).toBe(true);
  });

  it("goes idle when the queue is empty", () => {
    const s = addTrack(fresh(), track(1), alice, 0, "i1", "p1").state;
    const t = advance(s, trackEndsAt(s.nowPlaying)!, "p2");
    expect(t.state.nowPlaying).toBeNull();
    expect(t.queueChanged).toBe(false);
    expect(t.nowPlayingChanged).toBe(true);
  });

  it("does not advance while paused", () => {
    const s = pause(busyRoom(), 1000).state;
    expect(trackEndsAt(s.nowPlaying)).toBeNull();
    expect(advance(s, 10_000_000, "p").state).toBe(s);
  });
});

describe("pause / resume", () => {
  it("freezes position while paused and shifts the clock on resume", () => {
    let s = busyRoom(); // track 1 started at 0
    s = pause(s, 30_000).state;
    expect(positionMs(s.nowPlaying!, 500_000)).toBe(30_000);
    s = resume(s, 500_000, "unused").state;
    expect(s.nowPlaying).toMatchObject({ startedAt: 470_000, pausedAt: null });
    expect(positionMs(s.nowPlaying!, 500_000)).toBe(30_000);
    expect(trackEndsAt(s.nowPlaying)).toBe(470_000 + 180_000 + TRACK_GAP_MS);
  });

  it("is a no-op when idle or already in the requested state", () => {
    expect(pause(fresh(), 1).nowPlayingChanged).toBe(false);
    expect(resume(fresh(), 1, "p").nowPlayingChanged).toBe(false);
    expect(resume(busyRoom(), 1, "p").nowPlayingChanged).toBe(false);
    const paused = pause(busyRoom(), 5).state;
    expect(pause(paused, 9).state).toBe(paused);
  });

  it("starts the queue if it somehow resumes idle with tracks waiting", () => {
    const s: RoomState = { ...busyRoom(), nowPlaying: null };
    const t = resume(s, 42, "pR");
    expect(t.state.nowPlaying).toMatchObject({ playId: "pR", startedAt: 42 });
  });
});

describe("protocol validation", () => {
  it("accepts a well-formed track and rejects bad ones", () => {
    expect(parseTrack(track(7))).toEqual(track(7));
    expect(parseTrack({ ...track(7), uri: "spotify:album:" + "0".repeat(22) })).toBeNull();
    expect(parseTrack({ ...track(7), id: "mismatch" })).toBeNull();
    expect(parseTrack({ ...track(7), durationMs: 10 })).toBeNull();
    expect(parseTrack({ ...track(7), artists: [] })).toBeNull();
    expect(parseTrack({ ...track(7), albumArt: "javascript:alert(1)" })).toBeNull();
    expect(parseTrack({ ...track(7), albumArt: "https://i.scdn.co/image/x" })?.albumArt).toBe("https://i.scdn.co/image/x");
  });

  it("parses client messages", () => {
    expect(parseClientMsg(JSON.stringify({ type: "ping", t0: 5 }))).toEqual({ type: "ping", t0: 5 });
    expect(parseClientMsg(JSON.stringify({ type: "queue.vote", id: "abc" }))).toEqual({ type: "queue.vote", id: "abc" });
    expect(parseClientMsg(JSON.stringify({ type: "queue.add", track: track(1) }))).toEqual({ type: "queue.add", track: track(1) });
    expect(parseClientMsg("not json")).toBeNull();
    expect(parseClientMsg(JSON.stringify({ type: "owner.nuke" }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ type: "queue.vote" }))).toBeNull();
  });
});
