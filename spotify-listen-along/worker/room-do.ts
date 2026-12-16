// One Durable Object per room. Owns the live room: queue, votes, now playing, presence, chat, reactions, skip votes.
// - State: one JSON row in SQLite (small; every write is atomic), plus append-only plays/chat/reactions tables.
// - Clock: an alarm fires when the current track ends; RoomDO is the single source of time.
// - WebSockets: hibernation API; each socket's user rides along as an attachment.

import { DurableObject } from "cloudflare:workers";
import { parseClientMsg, type ClientMsg, type ServerMsg } from "../shared/protocol";
import type { ChatMessage, Reaction, RoomSettings, UserSummary } from "../shared/types";
import {
  addTrack,
  advance,
  initialState,
  ownerSkip,
  pause,
  positionMs,
  reconcileSkip,
  removeTrack,
  resume,
  setLock,
  skipState,
  trackEndsAt,
  unvote,
  unvoteSkip,
  upgradeState,
  vote,
  voteSkip,
  type PlayRecord,
  type RoomState,
  type Transition,
} from "./room-logic";

/** Header the Worker sets (after checking the session) when forwarding a WebSocket upgrade. */
export const USER_HEADER = "X-LA-User";

export const CHAT_KEEP = 200;
export const CHAT_ON_JOIN = 50;
const CHAT_MIN_INTERVAL_MS = 500;
const REACT_MIN_INTERVAL_MS = 1_000;

interface Attachment {
  user: UserSummary;
}

export class RoomDO extends DurableObject<Env> {
  private state: RoomState | null = null;
  /** Per-socket rate limiting. In memory only: resetting on hibernation is fine. */
  private lastChatAt = new WeakMap<WebSocket, number>();
  private lastReactAt = new WeakMap<WebSocket, number>();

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
        CREATE TABLE IF NOT EXISTS chat (
          seq       INTEGER PRIMARY KEY AUTOINCREMENT,
          id        TEXT NOT NULL UNIQUE,
          user_json TEXT NOT NULL,
          text      TEXT NOT NULL,
          at        INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS reactions (
          id        TEXT PRIMARY KEY,
          play_id   TEXT NOT NULL,
          user_json TEXT NOT NULL,
          emoji     TEXT NOT NULL,
          offset_ms INTEGER NOT NULL,
          at        INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS reactions_play ON reactions(play_id, offset_ms);
      `);
      const row = ctx.storage.sql.exec<{ json: string }>("SELECT json FROM room_state WHERE id = 1").toArray()[0];
      this.state = row ? upgradeState(JSON.parse(row.json)) : null;
    });
  }

  // ---------- RPC (called by the Worker) ----------

  /** Creates the room. Idempotent: an existing room keeps its state. */
  async init(settings: Omit<RoomSettings, "queueLocked">): Promise<void> {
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
    // A new listener raises the bar for skipping; tell everyone the new "needed".
    this.broadcastSkip();

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const msg = parseClientMsg(typeof message === "string" ? message : null);
    if (!msg) return this.send(ws, { type: "error", code: "bad_message", message: "Malformed message." });
    if (msg.type === "ping") return this.send(ws, { type: "pong", t0: msg.t0, serverNow: Date.now() });

    const user = (ws.deserializeAttachment() as Attachment).user;
    if (msg.type === "chat.send") return this.handleChat(ws, user, msg.text);
    if (msg.type === "react") return this.handleReaction(ws, user, msg.emoji);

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

  private handle(msg: Exclude<ClientMsg, { type: "ping" | "chat.send" | "react" }>, user: UserSummary): Transition {
    const state = this.state!;
    const now = Date.now();
    switch (msg.type) {
      case "queue.add":
        return addTrack(state, msg.track, user, now, crypto.randomUUID(), crypto.randomUUID());
      case "queue.vote":
        return vote(state, msg.id, user.id);
      case "queue.unvote":
        return unvote(state, msg.id, user.id);
      case "queue.remove":
        return removeTrack(state, msg.id, user.id);
      case "skip.vote":
        return voteSkip(state, user.id, this.presentIds(), now, crypto.randomUUID());
      case "skip.unvote":
        return unvoteSkip(state, user.id);
      case "owner.skip":
        return ownerSkip(state, user.id, now, crypto.randomUUID());
      case "owner.lock":
        return setLock(state, user.id, msg.locked);
    }
  }

  private handleChat(ws: WebSocket, user: UserSummary, text: string): void {
    const now = Date.now();
    if (now - (this.lastChatAt.get(ws) ?? 0) < CHAT_MIN_INTERVAL_MS) {
      return this.send(ws, { type: "error", code: "rate_limited", message: "Slow down a little." });
    }
    this.lastChatAt.set(ws, now);
    const message: ChatMessage = { id: crypto.randomUUID(), user, text, at: now };
    const sql = this.ctx.storage.sql;
    sql.exec("INSERT INTO chat (id, user_json, text, at) VALUES (?, ?, ?, ?)", message.id, JSON.stringify(user), text, now);
    sql.exec("DELETE FROM chat WHERE seq <= (SELECT MAX(seq) FROM chat) - ?", CHAT_KEEP);
    this.broadcast({ type: "chat", message });
  }

  private handleReaction(ws: WebSocket, user: UserSummary, emoji: Reaction["emoji"]): void {
    const now = Date.now();
    const np = this.state?.nowPlaying;
    if (!np || np.pausedAt !== null) return this.send(ws, { type: "error", code: "nothing_playing", message: "Nothing is playing." });
    if (now - (this.lastReactAt.get(ws) ?? 0) < REACT_MIN_INTERVAL_MS) return; // silently drop button-mashing
    this.lastReactAt.set(ws, now);
    const offsetMs = Math.max(0, Math.min(np.track.durationMs, positionMs(np, now)));
    const reaction: Reaction = { id: crypto.randomUUID(), playId: np.playId, user, emoji, offsetMs, at: now };
    this.ctx.storage.sql.exec(
      "INSERT INTO reactions (id, play_id, user_json, emoji, offset_ms, at) VALUES (?, ?, ?, ?, ?, ?)",
      reaction.id,
      reaction.playId,
      JSON.stringify(user),
      emoji,
      offsetMs,
      now,
    );
    this.broadcast({ type: "reaction", reaction });
  }

  private async onSocketGone(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      // Reply to the close handshake (harmless if the runtime already auto-replied).
      if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) ws.close(code, reason);
      else ws.close();
    } catch {
      // already closed
    }
    const presentIds = this.presentIds(ws);
    if (this.state) {
      if (presentIds.length === 0) {
        await this.commit(pause(this.state, Date.now()));
      } else {
        // Someone leaving lowers the bar; the remaining votes might now be enough.
        const t = reconcileSkip(this.state, presentIds, Date.now(), crypto.randomUUID(), true);
        await this.commit(t, ws);
      }
    }
    this.broadcastPresence(ws);
  }

  /** Persist first, then broadcast, then (re)arm the alarm to match the new state. */
  private async commit(t: Transition, exclude?: WebSocket): Promise<void> {
    if (t.ended) this.recordPlay(t.ended);
    if (t.queueChanged || t.nowPlayingChanged || t.skipChanged || t.settingsChanged) this.save(t.state);
    if (t.settingsChanged) this.broadcast({ type: "settings", settings: t.state.settings }, exclude);
    if (t.queueChanged) this.broadcast({ type: "queue", items: t.state.queue }, exclude);
    if (t.nowPlayingChanged) this.broadcast({ type: "nowPlaying", nowPlaying: t.state.nowPlaying, serverNow: Date.now() }, exclude);
    if (t.skipChanged || t.nowPlayingChanged) this.broadcastSkip(exclude);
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

  private presentIds(exclude?: WebSocket): string[] {
    return this.presence(exclude).map((u) => u.id);
  }

  private recentChat(): ChatMessage[] {
    return this.ctx.storage.sql
      .exec<{ id: string; user_json: string; text: string; at: number }>("SELECT id, user_json, text, at FROM chat ORDER BY seq DESC LIMIT ?", CHAT_ON_JOIN)
      .toArray()
      .reverse()
      .map((r) => ({ id: r.id, user: JSON.parse(r.user_json) as UserSummary, text: r.text, at: r.at }));
  }

  private currentReactions(): Reaction[] {
    const playId = this.state?.nowPlaying?.playId;
    if (!playId) return [];
    return this.ctx.storage.sql
      .exec<{ id: string; user_json: string; emoji: Reaction["emoji"]; offset_ms: number; at: number }>(
        "SELECT id, user_json, emoji, offset_ms, at FROM reactions WHERE play_id = ? ORDER BY offset_ms LIMIT 500",
        playId,
      )
      .toArray()
      .map((r) => ({ id: r.id, playId, user: JSON.parse(r.user_json) as UserSummary, emoji: r.emoji, offsetMs: r.offset_ms, at: r.at }));
  }

  private snapshot(): ServerMsg {
    const s = this.state!;
    return {
      type: "snapshot",
      settings: s.settings,
      queue: s.queue,
      nowPlaying: s.nowPlaying,
      presence: this.presence(),
      chat: this.recentChat(),
      reactions: this.currentReactions(),
      skip: skipState(s, this.presentIds()),
      serverNow: Date.now(),
    };
  }

  private broadcastPresence(exclude?: WebSocket): void {
    this.broadcast({ type: "presence", users: this.presence(exclude) }, exclude);
  }

  private broadcastSkip(exclude?: WebSocket): void {
    if (!this.state) return;
    this.broadcast({ type: "skip", skip: skipState(this.state, this.presentIds(exclude)) }, exclude);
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
