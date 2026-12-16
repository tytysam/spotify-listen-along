// One Durable Object per room. Owns the live room: queue, votes, now playing, presence.
// - State: one JSON row in SQLite (small, and every write is atomic), plus an append-only `plays` history table.
// - Clock: an alarm fires when the current track ends; RoomDO is the single source of time.
// - WebSockets: hibernation API; each socket's user rides along as an attachment.

import { DurableObject } from "cloudflare:workers";
import { parseClientMsg, type ClientMsg, type ServerMsg } from "../shared/protocol";
import type { RoomSettings, UserSummary } from "../shared/types";
import {
  addTrack,
  advance,
  initialState,
  pause,
  removeTrack,
  resume,
  trackEndsAt,
  unvote,
  vote,
  type PlayRecord,
  type RoomState,
  type Transition,
} from "./room-logic";

/** Header the Worker sets (after checking the session) when forwarding a WebSocket upgrade. */
export const USER_HEADER = "X-LA-User";

interface Attachment {
  user: UserSummary;
}

export class RoomDO extends DurableObject<Env> {
  private state: RoomState | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS room_state (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS plays (
          play_id      TEXT PRIMARY KEY,
          track_json   TEXT NOT NULL,
          queued_by    TEXT NOT NULL,
          started_at   INTEGER NOT NULL,
          ended_at     INTEGER NOT NULL,
          ended_reason TEXT NOT NULL
        );
      `);
      const row = ctx.storage.sql.exec<{ json: string }>("SELECT json FROM room_state WHERE id = 1").toArray()[0];
      this.state = row ? (JSON.parse(row.json) as RoomState) : null;
    });
  }

  // ---------- RPC (called by the Worker) ----------

  /** Creates the room. Idempotent: an existing room keeps its state. */
  async init(settings: RoomSettings): Promise<void> {
    if (this.state) return;
    this.save(initialState(settings));
  }

  /** For tests and debugging. */
  async getState(): Promise<RoomState | null> {
    return this.state;
  }

  // ---------- WebSocket lifecycle ----------

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket upgrade", { status: 426 });
    }
    if (!this.state) return new Response("Room not initialized", { status: 404 });
    let user: UserSummary;
    try {
      user = JSON.parse(request.headers.get(USER_HEADER) ?? "") as UserSummary;
      if (!user?.id) throw new Error("no user");
    } catch {
      return new Response("Missing user", { status: 400 });
    }

    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    const wasEmpty = this.ctx.getWebSockets().length === 0;
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ user } satisfies Attachment);

    if (wasEmpty) await this.commit(resume(this.state, Date.now(), crypto.randomUUID()));
    this.send(server, this.snapshot());
    this.broadcastPresence();

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const msg = parseClientMsg(typeof message === "string" ? message : null);
    if (!msg) return this.send(ws, { type: "error", code: "bad_message", message: "Malformed message." });
    if (msg.type === "ping") return this.send(ws, { type: "pong", t0: msg.t0, serverNow: Date.now() });

    const user = (ws.deserializeAttachment() as Attachment).user;
    const t = this.handle(msg, user);
    if (t.error) this.send(ws, { type: "error", ...t.error });
    await this.commit(t);
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    await this.onSocketGone(ws, code, reason);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.onSocketGone(ws, 1011, "error");
  }

  // ---------- alarm: the current track ended ----------

  async alarm(): Promise<void> {
    if (!this.state) return;
    await this.commit(advance(this.state, Date.now(), crypto.randomUUID()));
  }

  // ---------- internals ----------

  private handle(msg: Exclude<ClientMsg, { type: "ping" }>, user: UserSummary): Transition {
    const state = this.state!;
    switch (msg.type) {
      case "queue.add":
        return addTrack(state, msg.track, user, Date.now(), crypto.randomUUID(), crypto.randomUUID());
      case "queue.vote":
        return vote(state, msg.id, user.id);
      case "queue.unvote":
        return unvote(state, msg.id, user.id);
      case "queue.remove":
        return removeTrack(state, msg.id, user.id);
    }
  }

  private async onSocketGone(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      // Reply to the close handshake (harmless if the runtime already auto-replied).
      if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) ws.close(code, reason);
      else ws.close();
    } catch {
      // already closed
    }
    const remaining = this.ctx.getWebSockets().filter((s) => s !== ws);
    if (remaining.length === 0 && this.state) {
      await this.commit(pause(this.state, Date.now()));
    }
    this.broadcastPresence(ws);
  }

  /** Persist first, then broadcast, then (re)arm the alarm to match the new state. */
  private async commit(t: Transition): Promise<void> {
    if (t.ended) this.recordPlay(t.ended);
    if (t.queueChanged || t.nowPlayingChanged) this.save(t.state);
    if (t.queueChanged) this.broadcast({ type: "queue", items: t.state.queue });
    if (t.nowPlayingChanged) this.broadcast({ type: "nowPlaying", nowPlaying: t.state.nowPlaying, serverNow: Date.now() });
    await this.syncAlarm();
  }

  private async syncAlarm(): Promise<void> {
    const due = trackEndsAt(this.state?.nowPlaying ?? null);
    const current = await this.ctx.storage.getAlarm();
    if (due === null) {
      if (current !== null) await this.ctx.storage.deleteAlarm();
    } else if (current !== due) {
      await this.ctx.storage.setAlarm(due);
    }
  }

  private save(state: RoomState): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO room_state (id, json) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json",
      JSON.stringify(state),
    );
    this.state = state;
  }

  private recordPlay(p: PlayRecord): void {
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO plays (play_id, track_json, queued_by, started_at, ended_at, ended_reason) VALUES (?, ?, ?, ?, ?, ?)",
      p.playId,
      JSON.stringify(p.track),
      JSON.stringify(p.queuedBy),
      p.startedAt,
      p.endedAt,
      p.endedReason,
    );
  }

  /** One entry per user, however many tabs they have open. */
  private presence(exclude?: WebSocket): UserSummary[] {
    const byId = new Map<string, UserSummary>();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      const a = ws.deserializeAttachment() as Attachment | null;
      if (a?.user) byId.set(a.user.id, a.user);
    }
    return [...byId.values()];
  }

  private snapshot(): ServerMsg {
    const s = this.state!;
    return {
      type: "snapshot",
      settings: s.settings,
      queue: s.queue,
      nowPlaying: s.nowPlaying,
      presence: this.presence(),
      serverNow: Date.now(),
    };
  }

  private broadcastPresence(exclude?: WebSocket): void {
    this.broadcast({ type: "presence", users: this.presence(exclude) }, exclude);
  }

  private broadcast(msg: ServerMsg, exclude?: WebSocket): void {
    const data = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      try {
        ws.send(data);
      } catch {
        // socket is closing; webSocketClose will clean up
      }
    }
  }

  private send(ws: WebSocket, msg: ServerMsg): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // ignore
    }
  }
}
