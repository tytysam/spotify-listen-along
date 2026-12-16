import { describe, expect, it } from "vitest";
import { parseClientMsg, parseTrack } from "../shared/protocol";
import { AUTO_DJ, type Track, type UserSummary } from "../shared/types";
import {
  addTrack,
  advance,
  initialState,
  MAX_QUEUE,
  ownerSkip,
  reconcileSkip,
  setAutoDj,
  setLock,
  setSeed,
  startIfIdle,
  skipNeeded,
  skipState,
  unvoteSkip,
  upgradeState,
  voteSkip,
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

describe("vote-to-skip", () => {
  it("needs more than half of the people present", () => {
    expect([1, 2, 3, 4, 5, 6].map(skipNeeded)).toEqual([1, 2, 2, 3, 3, 4]);
  });

  it("skips when the threshold is reached, recording the play as skipped", () => {
    const present = ["owner", "alice", "bob"];
    let t = voteSkip(busyRoom(), "alice", present, 5_000, "pA");
    expect(t.nowPlayingChanged).toBe(false);
    expect(t.skipChanged).toBe(true);
    expect(skipState(t.state, present)).toEqual({ votes: ["alice"], needed: 2 });
    t = voteSkip(t.state, "bob", present, 6_000, "pB");
    expect(t.ended).toMatchObject({ playId: "p1", endedReason: "skipped", endedAt: 6_000 });
    expect(t.state.nowPlaying).toMatchObject({ playId: "pB", startedAt: 6_000 });
    expect(t.state.skipVotes).toEqual([]);
  });

  it("a lone listener skips with one vote", () => {
    expect(voteSkip(busyRoom(), "alice", ["alice"], 1, "pX").ended?.endedReason).toBe("skipped");
  });

  it("ignores duplicate votes and supports withdrawing", () => {
    const present = ["owner", "alice", "bob"];
    const s = voteSkip(busyRoom(), "alice", present, 1, "x").state;
    expect(voteSkip(s, "alice", present, 2, "y").skipChanged).toBeFalsy();
    const t = unvoteSkip(s, "alice");
    expect(t.state.skipVotes).toEqual([]);
    expect(unvoteSkip(t.state, "alice").skipChanged).toBeFalsy();
  });

  it("only counts people present, and someone leaving can push it over the line", () => {
    // 4 present: needs 3. Two votes are not enough…
    let s = voteSkip(busyRoom(), "alice", ["owner", "alice", "bob", "carol"], 1, "x").state;
    s = voteSkip(s, "bob", ["owner", "alice", "bob", "carol"], 2, "y").state;
    expect(s.nowPlaying?.playId).toBe("p1");
    // …until carol leaves: 3 present, needs 2.
    const t = reconcileSkip(s, ["owner", "alice", "bob"], 3, "pZ");
    expect(t.ended?.endedReason).toBe("skipped");
    // A voter who left doesn't count.
    expect(skipState(s, ["owner", "bob", "carol"]).votes).toEqual(["bob"]);
  });

  it("resets on every new track and is rejected when idle or paused", () => {
    const s = voteSkip(busyRoom(), "alice", ["owner", "alice", "bob"], 1, "x").state;
    const next = advance(s, trackEndsAt(s.nowPlaying)!, "p2");
    expect(next.state.skipVotes).toEqual([]);
    expect(voteSkip(fresh(), "alice", ["alice"], 1, "x").error?.code).toBe("nothing_playing");
    expect(voteSkip(pause(busyRoom(), 5).state, "alice", ["alice"], 6, "x").error?.code).toBe("nothing_playing");
  });

  it("pausing drops skip votes", () => {
    const s = voteSkip(busyRoom(), "alice", ["owner", "alice", "bob"], 1, "x").state;
    const t = pause(s, 10);
    expect(t.state.skipVotes).toEqual([]);
    expect(t.skipChanged).toBe(true);
  });
});

describe("owner controls", () => {
  it("owner skip ends the track immediately; others can't", () => {
    expect(ownerSkip(busyRoom(), "alice", 1, "x").error?.code).toBe("forbidden");
    const t = ownerSkip(busyRoom(), owner.id, 1, "pS");
    expect(t.ended?.endedReason).toBe("skipped");
    expect(t.state.nowPlaying?.playId).toBe("pS");
    expect(ownerSkip(fresh(), owner.id, 1, "x").error?.code).toBe("nothing_playing");
  });

  it("lock lets only the owner add; voting and removing your own still work", () => {
    expect(setLock(busyRoom(), "alice", true).error?.code).toBe("forbidden");
    const locked = setLock(busyRoom(), owner.id, true);
    expect(locked.settingsChanged).toBe(true);
    const s = locked.state;
    expect(addTrack(s, track(9), alice, 99, "i9", "p9").error?.code).toBe("queue_locked");
    expect(addTrack(s, track(9), owner, 99, "i9", "p9").error).toBeUndefined();
    expect(vote(s, "i3", alice.id).error).toBeUndefined();
    expect(removeTrack(s, "i2", alice.id).error).toBeUndefined();
    expect(setLock(s, owner.id, true).settingsChanged).toBeFalsy();
    expect(setLock(s, owner.id, false).state.settings.queueLocked).toBe(false);
  });
});

describe("upgradeState", () => {
  it("fills in fields that Phase 1 rooms didn't save", () => {
    const old = { settings: { slug: "r", name: "R", ownerId: "o" }, queue: [], nowPlaying: null };
    expect(upgradeState(old)).toEqual({
      settings: { slug: "r", name: "R", ownerId: "o", queueLocked: false, autoDj: true, seed: null },
      queue: [],
      nowPlaying: null,
      skipVotes: [],
    });
  });
});

describe("Auto-DJ", () => {
  const pick = { track: track(50), from: "seed" as const };
  const ended = (s: RoomState) => advance(s, trackEndsAt(s.nowPlaying)!, "pNext", pick);

  it("plays the pick when the queue runs dry, queued by AUTO_DJ", () => {
    const s = addTrack(fresh(), track(1), alice, 0, "i1", "p1").state;
    const t = ended(s);
    expect(t.ended?.endedReason).toBe("finished");
    expect(t.state.nowPlaying).toMatchObject({ playId: "pNext", track: track(50), queuedBy: AUTO_DJ, autoDj: "seed" });
  });

  it("the queue always goes first", () => {
    const t = ended(busyRoom());
    expect(t.state.nowPlaying?.track.id).toBe(track(2).id);
    expect(t.state.nowPlaying?.autoDj).toBeUndefined();
  });

  it("does nothing when off", () => {
    const s = setAutoDj(addTrack(fresh(), track(1), alice, 0, "i1", "p1").state, owner.id, false).state;
    expect(ended(s).state.nowPlaying).toBeNull();
  });

  it("is used by vote-skip, owner skip and someone leaving", () => {
    const s = addTrack(fresh(), track(1), alice, 0, "i1", "p1").state;
    expect(voteSkip(s, "alice", ["alice"], 5, "pV", pick).state.nowPlaying?.queuedBy).toEqual(AUTO_DJ);
    expect(ownerSkip(s, owner.id, 5, "pO", pick).state.nowPlaying?.queuedBy).toEqual(AUTO_DJ);
    const voted = voteSkip(s, "alice", ["alice", "bob", "carol", "dan"], 5, "x").state;
    const v2 = voteSkip(voted, "bob", ["alice", "bob", "carol", "dan"], 6, "y").state;
    expect(reconcileSkip(v2, ["alice", "bob", "carol"], 7, "pR", false, pick).state.nowPlaying?.autoDj).toBe("seed");
  });

  it("startIfIdle starts only an idle room with Auto-DJ on and a pick", () => {
    expect(startIfIdle(fresh(), 1, "p", pick).state.nowPlaying?.track.id).toBe(track(50).id);
    expect(startIfIdle(fresh(), 1, "p", null).nowPlayingChanged).toBe(false);
    expect(startIfIdle(busyRoom(), 1, "p", pick).nowPlayingChanged).toBe(false);
    expect(startIfIdle(setAutoDj(fresh(), owner.id, false).state, 1, "p", pick).nowPlayingChanged).toBe(false);
  });

  it("only the owner changes Auto-DJ and the seed", () => {
    const seed = { uri: "spotify:playlist:" + "a".repeat(22), name: "Mix", image: null, trackCount: 3 };
    expect(setAutoDj(fresh(), "alice", false).error?.code).toBe("forbidden");
    expect(setSeed(fresh(), "alice", seed).error?.code).toBe("forbidden");
    expect(setSeed(fresh(), owner.id, seed).state.settings.seed).toEqual(seed);
    expect(setAutoDj(fresh(), owner.id, true).settingsChanged).toBeFalsy();
  });
});

describe("parseClientMsg owner.seed", () => {
  const seed = { uri: "spotify:playlist:" + "a".repeat(22), name: "Mix", image: null };
  it("validates the playlist and tracks, deduping and dropping bad tracks", () => {
    const msg = parseClientMsg(JSON.stringify({ type: "owner.seed", seed, tracks: [track(1), track(1), { ...track(2), uri: "nope" }, track(3)] }));
    expect(msg).toEqual({ type: "owner.seed", seed, tracks: [track(1), track(3)] });
    expect(parseClientMsg(JSON.stringify({ type: "owner.seed", seed: { ...seed, uri: "spotify:album:x" }, tracks: [track(1)] }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ type: "owner.seed", seed, tracks: [] }))).toBeNull();
  });
  it("accepts a 500-track seed but keeps other messages small", () => {
    const tracks = Array.from({ length: 500 }, (_, i) => ({ ...track(i + 1), albumArt: "https://i.scdn.co/image/" + "x".repeat(40) }));
    expect((parseClientMsg(JSON.stringify({ type: "owner.seed", seed, tracks })) as { tracks: unknown[] }).tracks).toHaveLength(500);
    expect(parseClientMsg(JSON.stringify({ type: "chat.send", text: "hi", pad: "x".repeat(20_000) }))).toBeNull();
  });
});
