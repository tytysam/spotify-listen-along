import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { ClientMsg, ServerMsg } from "../shared/protocol";
import type { Track, UserSummary } from "../shared/types";
import { sha256Hex } from "../worker/crypto";
import { TRACK_GAP_MS } from "../worker/room-logic";
import { USER_HEADER } from "../worker/room-do";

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
