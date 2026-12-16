import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { ClientMsg, ServerMsg } from "../shared/protocol";
import { AUTO_DJ, type Track, type UserSummary } from "../shared/types";
import { sha256Hex } from "../worker/crypto";
import { TRACK_GAP_MS } from "../worker/room-logic";
import { CHAT_KEEP, CHAT_ON_JOIN, HISTORY_MIN_TRACKS, USER_HEADER } from "../worker/room-do";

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

let roomCounter = 0;
async function newRoom(ownerId = alice.id) {
  const slug = `test-room-${++roomCounter}-${crypto.randomUUID().slice(0, 8)}`;
  const stub = env.ROOM.getByName(slug);
  await stub.init({ slug, name: "Test room", ownerId });
  return { slug, stub };
}

type Msg<T extends ServerMsg["type"]> = Extract<ServerMsg, { type: T }>;

/** A WebSocket client that records every message and lets tests await the next one of a type. */
class TestSocket {
  private msgs: ServerMsg[] = [];
  private cursor = 0;
  constructor(readonly ws: WebSocket) {
    ws.addEventListener("message", (e) => this.msgs.push(JSON.parse(e.data as string) as ServerMsg));
  }

  static async open(stub: DurableObjectStub, user: UserSummary): Promise<TestSocket> {
    const res = await stub.fetch("http://room/ws", { headers: { Upgrade: "websocket", [USER_HEADER]: JSON.stringify(user) } });
    expect(res.status).toBe(101);
    const ws = res.webSocket!;
    const s = new TestSocket(ws);
    ws.accept();
    return s;
  }

  send(msg: ClientMsg) {
    this.ws.send(JSON.stringify(msg));
  }

  /** Resolves with the next unread message of `type` (skipping others). */
  async next<T extends ServerMsg["type"]>(type: T, where: (m: Msg<T>) => boolean = () => true, timeoutMs = 2000): Promise<Msg<T>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      for (let i = this.cursor; i < this.msgs.length; i++) {
        const m = this.msgs[i]!;
        if (m.type === type && where(m as Msg<T>)) {
          this.cursor = i + 1;
          return this.msgs[i] as Msg<T>;
        }
      }
      if (Date.now() > deadline) throw new Error(`timed out waiting for "${type}"; got ${this.msgs.map((m) => m.type).join(", ")}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  close() {
    this.ws.close(1000, "bye");
  }
}

const getAlarm = (stub: DurableObjectStub) => runInDurableObject(stub, (_i, state) => state.storage.getAlarm());

async function waitFor<T>(fn: () => Promise<T>, ok: (v: T) => boolean, timeoutMs = 2000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() > deadline) throw new Error(`condition not met; last value: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("RoomDO", () => {
  it("sends a snapshot on join and shares broadcasts between clients", async () => {
    const { stub } = await newRoom();
    const a = await TestSocket.open(stub, alice);
    const snapA = await a.next("snapshot");
    expect(snapA.queue).toEqual([]);
    expect(snapA.nowPlaying).toBeNull();
    expect(snapA.presence).toEqual([alice]);

    const b = await TestSocket.open(stub, bob);
    expect((await b.next("snapshot")).presence.map((u) => u.id).sort()).toEqual(["alice", "bob"]);
    expect((await a.next("presence", (m) => m.users.length === 2)).users.map((u) => u.id).sort()).toEqual(["alice", "bob"]);

    a.send({ type: "queue.add", track: track(1) });
    const npA = await a.next("nowPlaying");
    const npB = await b.next("nowPlaying");
    expect(npA.nowPlaying?.track.id).toBe(track(1).id);
    expect(npB.nowPlaying?.playId).toBe(npA.nowPlaying?.playId);

    b.send({ type: "queue.add", track: track(2) });
    const qA = await a.next("queue", (m) => m.items.length === 1);
    const qB = await b.next("queue", (m) => m.items.length === 1);
    expect(qA.items[0]?.queuedBy).toEqual(bob);
    expect(qB.items).toEqual(qA.items);
    a.close();
    b.close();
  });

  it("starts playback on first add and arms the alarm for the end of the track", async () => {
    const { stub } = await newRoom();
    const a = await TestSocket.open(stub, alice);
    await a.next("snapshot");
    a.send({ type: "queue.add", track: track(1, 200_000) });
    const np = (await a.next("nowPlaying")).nowPlaying!;
    expect(await getAlarm(stub)).toBe(np.startedAt + 200_000 + TRACK_GAP_MS);
    a.close();
  });

  it("advances to the next track when the alarm fires, then goes idle", async () => {
    const { stub } = await newRoom();
    const a = await TestSocket.open(stub, alice);
    await a.next("snapshot");
    a.send({ type: "queue.add", track: track(1, 1_000) }); // shortest allowed track
    const np1 = (await a.next("nowPlaying")).nowPlaying!;
    a.send({ type: "queue.add", track: track(2, 1_000) });
    await waitFor(() => stub.getState(), (s) => s?.queue.length === 1);

    // Miniflare fires alarms in real time: wait for the room to advance on its own.
    const np2 = (await a.next("nowPlaying", (m) => m.nowPlaying?.playId !== np1.playId, 5_000)).nowPlaying!;
    expect(np2.track.id).toBe(track(2).id);
    expect(np2.startedAt).toBeGreaterThanOrEqual(np1.startedAt + 1_000 + TRACK_GAP_MS - 250);
    expect((await stub.getState())?.queue).toEqual([]);

    expect((await a.next("nowPlaying", (m) => m.nowPlaying === null, 5_000)).nowPlaying).toBeNull();
    expect(await getAlarm(stub)).toBeNull();

    const plays = await runInDurableObject(stub, (_i, state) => state.storage.sql.exec("SELECT ended_reason FROM plays").toArray());
    expect(plays).toEqual([{ ended_reason: "finished" }, { ended_reason: "finished" }]);
    a.close();
  }, 15_000);

  it("ignores an early alarm and re-arms it", async () => {
    const { stub } = await newRoom();
    const a = await TestSocket.open(stub, alice);
    await a.next("snapshot");
    a.send({ type: "queue.add", track: track(1) });
    const np = (await a.next("nowPlaying")).nowPlaying!;
    expect(await runDurableObjectAlarm(stub)).toBe(true); // fires way too early
    expect((await stub.getState())?.nowPlaying?.playId).toBe(np.playId);
    expect(await getAlarm(stub)).toBe(np.startedAt + np.track.durationMs + TRACK_GAP_MS);
    a.close();
  });

  it("pauses when the last listener leaves and resumes with the clock shifted", async () => {
    const { stub } = await newRoom();
    const a = await TestSocket.open(stub, alice);
    await a.next("snapshot");
    a.send({ type: "queue.add", track: track(1) });
    const started = (await a.next("nowPlaying")).nowPlaying!;
    a.close();

    const paused = await waitFor(() => stub.getState(), (s) => s?.nowPlaying?.pausedAt != null);
    expect(await getAlarm(stub)).toBeNull();

    await new Promise((r) => setTimeout(r, 50));
    const b = await TestSocket.open(stub, bob);
    const snap = await b.next("snapshot");
    const np = snap.nowPlaying!;
    expect(np.pausedAt).toBeNull();
    const frozen = paused!.nowPlaying!.pausedAt! - started.startedAt;
    // Position right after resume ≈ position at pause time.
    expect(snap.serverNow - np.startedAt).toBeGreaterThanOrEqual(frozen);
    expect(snap.serverNow - np.startedAt).toBeLessThan(frozen + 1000);
    expect(np.startedAt).toBeGreaterThan(started.startedAt);
    expect(await getAlarm(stub)).toBe(np.startedAt + np.track.durationMs + TRACK_GAP_MS);
    b.close();
  });

  it("counts one user with two tabs once, and keeps them present until both close", async () => {
    const { stub } = await newRoom();
    const t1 = await TestSocket.open(stub, alice);
    const t2 = await TestSocket.open(stub, alice);
    expect((await t2.next("snapshot")).presence).toEqual([alice]);
    t1.close();
    expect((await t2.next("presence")).users).toEqual([alice]);
    t2.close();
  });

  it("enforces permissions and reports errors to the sender only", async () => {
    const { stub } = await newRoom("owner-x");
    const a = await TestSocket.open(stub, alice);
    const b = await TestSocket.open(stub, bob);
    await a.next("snapshot");
    await b.next("snapshot");
    a.send({ type: "queue.add", track: track(1) });
    a.send({ type: "queue.add", track: track(2) });
    const item = await waitFor(() => stub.getState(), (s) => (s?.queue.length ?? 0) === 1).then((s) => s!.queue[0]!);

    b.send({ type: "queue.remove", id: item.id });
    expect((await b.next("error")).code).toBe("forbidden");
    a.send({ type: "queue.vote", id: item.id });
    expect((await a.next("error")).code).toBe("forbidden"); // own track
    b.send({ type: "queue.vote", id: item.id });
    await waitFor(() => stub.getState(), (s) => s?.queue[0]?.voters.includes("bob") === true);

    b.ws.send("garbage");
    expect((await b.next("error")).code).toBe("bad_message");
    a.close();
    b.close();
  });

  it("answers pings with the room clock", async () => {
    const { stub } = await newRoom();
    const a = await TestSocket.open(stub, alice);
    a.send({ type: "ping", t0: 123 });
    const pong = await a.next("pong");
    expect(pong.t0).toBe(123);
    expect(Math.abs(pong.serverNow - Date.now())).toBeLessThan(1000);
    a.close();
  });
});

describe("Worker routes", () => {
  async function seedSession(user: UserSummary): Promise<string> {
    const sid = `sid-${crypto.randomUUID()}`;
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT OR IGNORE INTO users (id, display_name, image_url, refresh_token_enc, created_at, updated_at) VALUES (?, ?, ?, 'x', ?, ?)",
      ).bind(user.id, user.name, user.image, now, now),
      env.DB.prepare("INSERT INTO sessions (id_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").bind(
        await sha256Hex(sid),
        user.id,
        now,
        now + 60_000,
      ),
    ]);
    return `la_session=${sid}`;
  }

  it("rejects /api without a session", async () => {
    const res = await exports.default.fetch("http://app/api/me");
    expect(res.status).toBe(401);
  });

  it("creates, lists and joins rooms, with identity set by the Worker", async () => {
    const cookie = await seedSession(alice);
    expect(await (await exports.default.fetch("http://app/api/me", { headers: { cookie } })).json()).toEqual(alice);

    const bad = await exports.default.fetch("http://app/api/rooms", { method: "POST", headers: { cookie }, body: JSON.stringify({ name: "" }) });
    expect(bad.status).toBe(400);

    const created = await exports.default.fetch("http://app/api/rooms", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Sunday Dinner!" }),
    });
    expect(created.status).toBe(201);
    const room = (await created.json()) as { slug: string; ownerId: string };
    expect(room.slug).toMatch(/^sunday-dinner-[a-z0-9]{4}$/);
    expect(room.ownerId).toBe("alice");

    const list = (await (await exports.default.fetch("http://app/api/rooms", { headers: { cookie } })).json()) as { slug: string }[];
    expect(list.map((r) => r.slug)).toContain(room.slug);

    expect((await exports.default.fetch("http://app/api/rooms/nope-0000", { headers: { cookie } })).status).toBe(404);

    // A client-supplied identity header must be overwritten.
    const ws = await exports.default.fetch(`http://app/api/rooms/${room.slug}/ws`, {
      headers: { cookie, Upgrade: "websocket", [USER_HEADER]: JSON.stringify(bob) },
    });
    expect(ws.status).toBe(101);
    const sock = new TestSocket(ws.webSocket!);
    ws.webSocket!.accept();
    expect((await sock.next("snapshot")).presence).toEqual([alice]);
    sock.close();
  });

  it("refuses a WebSocket to an unknown room, and /auth/token without a session", async () => {
    const cookie = await seedSession(bob);
    const res = await exports.default.fetch("http://app/api/rooms/missing-zzzz/ws", { headers: { cookie, Upgrade: "websocket" } });
    expect(res.status).toBe(404);
    expect((await exports.default.fetch("http://app/auth/token")).status).toBe(401);
  });

  it("only redirects back to same-site paths after login", async () => {
    const res = await exports.default.fetch("http://app/auth/login?returnTo=//evil.example", { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toMatch(/^https:\/\/accounts\.spotify\.com\/authorize\?/);
    expect(res.headers.get("set-cookie")).toContain(encodeURIComponent('"returnTo":"/"'));
  });
});

describe("RoomDO: social + controls (Phase 3)", () => {
  const carol: UserSummary = { id: "carol", name: "Carol", image: null };

  async function playing(ownerId = alice.id) {
    const room = await newRoom(ownerId);
    const a = await TestSocket.open(room.stub, alice);
    await a.next("snapshot");
    a.send({ type: "queue.add", track: track(1) });
    a.send({ type: "queue.add", track: track(2) });
    const np = (await a.next("nowPlaying")).nowPlaying!;
    await waitFor(() => room.stub.getState(), (s) => s?.queue.length === 1);
    return { ...room, a, np };
  }

  it("broadcasts chat, includes recent chat in the snapshot, and rate-limits", async () => {
    const { stub } = await newRoom();
    const a = await TestSocket.open(stub, alice);
    const b = await TestSocket.open(stub, bob);
    await a.next("snapshot");
    await b.next("snapshot");
    a.send({ type: "chat.send", text: "  hello room  " });
    const got = (await b.next("chat")).message;
    expect(got).toMatchObject({ text: "hello room", user: alice });
    a.send({ type: "chat.send", text: "too fast" });
    expect((await a.next("error")).code).toBe("rate_limited");

    const c = await TestSocket.open(stub, carol);
    expect((await c.next("snapshot")).chat.map((m) => m.text)).toEqual(["hello room"]);
    a.close();
    b.close();
    c.close();
  });

  it(`keeps only the last ${CHAT_KEEP} messages and sends the last ${CHAT_ON_JOIN} on join`, async () => {
    const { stub } = await newRoom();
    await runInDurableObject(stub, (_i, state) => {
      for (let n = 0; n < CHAT_KEEP + 10; n++) {
        state.storage.sql.exec("INSERT INTO chat (id, user_json, text, at) VALUES (?, ?, ?, ?)", `m${n}`, JSON.stringify(alice), `msg ${n}`, n);
      }
    });
    const a = await TestSocket.open(stub, alice);
    await a.next("snapshot");
    a.send({ type: "chat.send", text: "newest" });
    await a.next("chat");
    const count = await runInDurableObject(stub, (_i, state) => state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM chat").one().n);
    expect(count).toBe(CHAT_KEEP);
    a.close();
    const b = await TestSocket.open(stub, bob);
    const chat = (await b.next("snapshot")).chat;
    expect(chat).toHaveLength(CHAT_ON_JOIN);
    expect(chat.at(-1)?.text).toBe("newest");
    b.close();
  });

  it("stamps reactions with the room's position, includes them in the snapshot, and rejects them when idle", async () => {
    const idle = await newRoom();
    const i = await TestSocket.open(idle.stub, alice);
    await i.next("snapshot");
    i.send({ type: "react", emoji: "🔥" });
    expect((await i.next("error")).code).toBe("nothing_playing");
    i.close();

    const { stub, a, np } = await playing();
    a.send({ type: "react", emoji: "🔥" });
    const r = (await a.next("reaction")).reaction;
    expect(r).toMatchObject({ playId: np.playId, emoji: "🔥", user: alice });
    expect(r.offsetMs).toBeGreaterThanOrEqual(0);
    expect(r.offsetMs).toBeLessThan(5_000);
    a.send({ type: "react", emoji: "😂" }); // within 1s: dropped silently
    const b = await TestSocket.open(stub, bob);
    expect((await b.next("snapshot")).reactions.map((x) => x.emoji)).toEqual(["🔥"]);
    a.close();
    b.close();
  });

  it("skips when a majority of people present vote, and reports progress", async () => {
    const { stub, a, np } = await playing();
    const b = await TestSocket.open(stub, bob);
    const c = await TestSocket.open(stub, carol);
    await b.next("snapshot");
    expect((await c.next("snapshot")).skip).toEqual({ votes: [], needed: 2 });

    b.send({ type: "skip.vote" });
    expect((await c.next("skip", (m) => m.skip.votes.length === 1)).skip).toEqual({ votes: ["bob"], needed: 2 });
    c.send({ type: "skip.vote" });
    const next = (await a.next("nowPlaying", (m) => m.nowPlaying?.playId !== np.playId)).nowPlaying!;
    expect(next.track.id).toBe(track(2).id);
    expect((await a.next("skip", (m) => m.skip.votes.length === 0)).skip.votes).toEqual([]);
    const plays = await runInDurableObject(stub, (_i, state) => state.storage.sql.exec("SELECT ended_reason FROM plays").toArray());
    expect(plays).toEqual([{ ended_reason: "skipped" }]);
    a.close();
    b.close();
    c.close();
  });

  it("skips when someone leaving makes the existing votes a majority", async () => {
    const { stub, a, np } = await playing();
    const b = await TestSocket.open(stub, bob);
    const c = await TestSocket.open(stub, carol);
    const d = await TestSocket.open(stub, { id: "dave", name: "Dave", image: null });
    await d.next("snapshot");
    // 4 present, needs 3; 2 votes.
    a.send({ type: "skip.vote" });
    b.send({ type: "skip.vote" });
    await waitFor(() => stub.getState(), (s) => s?.skipVotes.length === 2);
    expect((await stub.getState())?.nowPlaying?.playId).toBe(np.playId);
    // Dave leaves: 3 present, needs 2.
    d.close();
    await a.next("nowPlaying", (m) => m.nowPlaying?.playId !== np.playId);
    a.close();
    b.close();
    c.close();
  });

  it("lets only the owner skip directly and lock the queue", async () => {
    const { stub, a, np } = await playing(alice.id);
    const b = await TestSocket.open(stub, bob);
    await b.next("snapshot");
    b.send({ type: "owner.skip" });
    expect((await b.next("error")).code).toBe("forbidden");
    a.send({ type: "owner.skip" });
    await b.next("nowPlaying", (m) => m.nowPlaying?.playId !== np.playId);

    a.send({ type: "owner.lock", locked: true });
    expect((await b.next("settings")).settings.queueLocked).toBe(true);
    b.send({ type: "queue.add", track: track(5) });
    expect((await b.next("error")).code).toBe("queue_locked");
    a.send({ type: "queue.add", track: track(6) });
    await waitFor(() => stub.getState(), (s) => s?.queue.some((q) => q.track.id === track(6).id) === true);
    a.close();
    b.close();
  });
});

describe("RoomDO: history + Auto-DJ (Phase 4)", () => {
  const seedInfo = { uri: "spotify:playlist:" + "s".repeat(22), name: "Sunday Mix", image: null };

  /** Writes finished (or skipped) plays straight into the room's history. */
  async function addPlays(stub: DurableObjectStub, plays: { n: number; at: number; reason?: "finished" | "skipped"; reactions?: string[] }[]) {
    await runInDurableObject(stub, (_i, state) => {
      for (const p of plays) {
        const playId = `hist-${p.n}-${p.at}`;
        state.storage.sql.exec(
          "INSERT INTO plays (play_id, track_json, queued_by, started_at, ended_at, ended_reason) VALUES (?, ?, ?, ?, ?, ?)",
          playId,
          JSON.stringify(track(p.n)),
          JSON.stringify(alice),
          p.at,
          p.at + 1000,
          p.reason ?? "finished",
        );
        for (const [i, e] of (p.reactions ?? []).entries()) {
          state.storage.sql.exec(
            "INSERT INTO reactions (id, play_id, user_json, emoji, offset_ms, at) VALUES (?, ?, ?, ?, ?, ?)",
            `${playId}-r${i}`,
            playId,
            JSON.stringify(alice),
            e,
            100,
            p.at,
          );
        }
      }
    });
  }

  it("a seed is stored, starts an idle room, and only the owner can set it", async () => {
    const { stub } = await newRoom(alice.id);
    const a = await TestSocket.open(stub, alice);
    const b = await TestSocket.open(stub, bob);
    await a.next("snapshot");
    await b.next("snapshot");
    b.send({ type: "owner.seed", seed: seedInfo, tracks: [track(1)] });
    expect((await b.next("error")).code).toBe("forbidden");

    a.send({ type: "owner.seed", seed: seedInfo, tracks: [track(1), track(2), track(3)] });
    expect((await b.next("settings")).settings.seed).toEqual({ ...seedInfo, trackCount: 3 });
    const np = (await b.next("nowPlaying")).nowPlaying!;
    expect(np.queuedBy).toEqual(AUTO_DJ);
    expect(np.autoDj).toBe("seed");
    expect([1, 2, 3].map((n) => track(n).id)).toContain(np.track.id);

    a.send({ type: "owner.unseed" });
    expect((await b.next("settings", (m) => m.settings.seed === null)).settings.seed).toBeNull();
    expect(await runInDurableObject(stub, (_i, st) => st.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM seed_tracks").one().n)).toBe(0);
    a.close();
    b.close();
  });

  it("picks from the seed when the queue runs dry, without repeating recent tracks", async () => {
    const { stub } = await newRoom(alice.id);
    const a = await TestSocket.open(stub, alice);
    await a.next("snapshot");
    a.send({ type: "owner.seed", seed: seedInfo, tracks: [1, 2, 3, 4].map((n) => track(n)) });
    const ids = [(await a.next("nowPlaying")).nowPlaying!.track.id];
    for (let i = 0; i < 8; i++) {
      a.send({ type: "owner.skip" });
      const np = (await a.next("nowPlaying")).nowPlaying!;
      expect(np.autoDj).toBe("seed");
      // 4 tracks: the current one and the last 2 plays are avoided.
      expect(ids.slice(-2)).not.toContain(np.track.id);
      ids.push(np.track.id);
    }
    a.close();
  });

  it("queued tracks go ahead of Auto-DJ, which picks up again afterwards", async () => {
    const { stub } = await newRoom(alice.id);
    const a = await TestSocket.open(stub, alice);
    await a.next("snapshot");
    a.send({ type: "owner.seed", seed: seedInfo, tracks: [track(1), track(2)] });
    await a.next("nowPlaying");
    a.send({ type: "queue.add", track: track(9) });
    await a.next("queue", (m) => m.items.length === 1);
    a.send({ type: "owner.skip" });
    expect((await a.next("nowPlaying")).nowPlaying).toMatchObject({ track: track(9), queuedBy: alice });
    a.send({ type: "owner.skip" });
    expect((await a.next("nowPlaying")).nowPlaying?.autoDj).toBe("seed");
    a.close();
  });

  it(`shuffles finished history (at least ${HISTORY_MIN_TRACKS} tracks) when there's no seed, never skipped ones`, async () => {
    const { stub } = await newRoom(alice.id);
    await addPlays(stub, [1, 2, 3, 4].map((n) => ({ n, at: n * 10_000 })));
    await addPlays(stub, [{ n: 99, at: 50_000, reason: "skipped" }]);
    const a = await TestSocket.open(stub, alice);
    await a.next("snapshot");
    // Only 4 distinct finished tracks: toggling Auto-DJ doesn't start anything.
    a.send({ type: "owner.autodj", enabled: false });
    a.send({ type: "owner.autodj", enabled: true });
    await a.next("settings", (m) => m.settings.autoDj);
    expect((await stub.getState())?.nowPlaying).toBeNull();

    await addPlays(stub, [{ n: 5, at: 60_000 }]);
    a.send({ type: "owner.autodj", enabled: false });
    a.send({ type: "owner.autodj", enabled: true });
    let np = (await a.next("nowPlaying")).nowPlaying!;
    for (let i = 0; i < 6; i++) {
      expect(np.autoDj).toBe("history");
      expect(np.track.id).not.toBe(track(99).id);
      a.send({ type: "owner.skip" });
      np = (await a.next("nowPlaying")).nowPlaying!;
    }
    a.close();
  });

  it("stops when Auto-DJ is off", async () => {
    const { stub } = await newRoom(alice.id);
    const a = await TestSocket.open(stub, alice);
    await a.next("snapshot");
    a.send({ type: "owner.seed", seed: seedInfo, tracks: [track(1), track(2)] });
    await a.next("nowPlaying");
    a.send({ type: "owner.autodj", enabled: false });
    await a.next("settings", (m) => !m.settings.autoDj);
    a.send({ type: "owner.skip" });
    expect((await a.next("nowPlaying")).nowPlaying).toBeNull();
    a.close();
  });

  it("pages history newest first with reaction counts, and serves it over /api", async () => {
    const { stub, slug } = await newRoom(alice.id);
    await addPlays(
      stub,
      Array.from({ length: 35 }, (_, i) => ({ n: i + 1, at: (i + 1) * 1000, reactions: i === 34 ? ["🔥", "🔥", "😂"] : [] })),
    );
    const first = await stub.getHistory();
    expect(first.plays).toHaveLength(30);
    expect(first.plays[0]?.track.id).toBe(track(35).id);
    expect(first.plays[0]?.reactions).toEqual([
      { emoji: "🔥", count: 2 },
      { emoji: "😂", count: 1 },
    ]);
    expect(first.nextBefore).toBe(6_000);
    const second = await stub.getHistory({ before: first.nextBefore });
    expect(second.plays.map((p) => p.startedAt)).toEqual([5000, 4000, 3000, 2000, 1000]);
    expect(second.nextBefore).toBeNull();
    expect((await stub.getHistory({ since: 33_000, limit: 500 })).plays).toHaveLength(3);

    // Over HTTP, through the Worker (needs a room row in D1).
    const now = Date.now();
    const sid = `sid-${crypto.randomUUID()}`;
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO users (id, display_name, image_url, refresh_token_enc, created_at, updated_at) VALUES (?, ?, ?, 'x', ?, ?)").bind(alice.id, alice.name, null, now, now),
      env.DB.prepare("INSERT INTO sessions (id_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").bind(await sha256Hex(sid), alice.id, now, now + 60_000),
      env.DB.prepare("INSERT INTO rooms (slug, name, owner_id, created_at) VALUES (?, ?, ?, ?)").bind(slug, "Test room", alice.id, now),
    ]);
    const res = await exports.default.fetch(`http://app/api/rooms/${slug}/history?limit=2&before=10000`, { headers: { cookie: `la_session=${sid}` } });
    expect(res.status).toBe(200);
    const page = (await res.json()) as { plays: { startedAt: number }[]; nextBefore: number };
    expect(page.plays.map((p) => p.startedAt)).toEqual([9000, 8000]);
    expect(page.nextBefore).toBe(8000);
  });
});
