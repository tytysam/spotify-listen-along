// One Durable Object per room. Owns the live room: queue, votes, now playing, presence, chat, reactions, skip votes, Auto-DJ.
// - State: one JSON row in SQLite (small; every write is atomic), plus append-only plays/chat/reactions tables.
// - Clock: an alarm fires when the current track ends; RoomDO is the single source of time.
// - WebSockets: hibernation API; each socket's user rides along as an attachment.

import { DurableObject } from "cloudflare:workers";
import { parseClientMsg, type ClientMsg, type ServerMsg } from "../shared/protocol";
import type { ChatMessage, HistoryPage, HistoryPlay, Reaction, RoomSettings, Track, UserSummary } from "../shared/types";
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
  setAutoDj,
  setLock,
  setSeed,
  startIfIdle,
  skipState,
  trackEndsAt,
  unvote,
  unvoteSkip,
  upgradeState,
  vote,
  voteSkip,
  type AutoPick,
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
/** History shuffle needs at least this many distinct finished tracks, or it would loop a handful of songs. */
export const HISTORY_MIN_TRACKS = 5;
const RECENT_MAX = 50;
export const HISTORY_PAGE_MAX = 500;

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
        CREATE TABLE IF NOT EXISTS seed_tracks (
          track_id   TEXT PRIMARY KEY,
          track_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS plays_started ON plays(started_at);
      `);
      const row = ctx.storage.sql.exec<{ json: string }>("SELECT json FROM room_state WHERE id = 1").toArray()[0];
      this.state = row ? upgradeState(JSON.parse(row.json)) : null;
    });
  }

  // ---------- RPC (called by the Worker) ----------

  /** Creates the room. Idempotent: an existing room keeps its state. */
  async init(settings: Pick<RoomSettings, "slug" | "name" | "ownerId">): Promise<void> {
    if (this.state) return;
    this.save(initialState(settings));
  }

  /** For tests and debugging. */
  async getState(): Promise<RoomState | null> {
    return this.state;
  }

  /** Finished and skipped plays, newest first, with reaction counts. `before`/`since` are started_at bounds. */
  async getHistory(opts: { before?: number | null; since?: number | null; limit?: number } = {}): Promise<HistoryPage> {
    const limit = Math.max(1, Math.min(HISTORY_PAGE_MAX, Math.floor(opts.limit ?? 30)));
    const before = opts.before ?? null;
    const since = opts.since ?? null;
    const rows = this.ctx.storage.sql
      .exec<{ play_id: string; track_json: string; queued_by: string; started_at: number; ended_at: number; ended_reason: HistoryPlay["endedReason"] }>(
        `SELECT play_id, track_json, queued_by, started_at, ended_at, ended_reason FROM plays
          WHERE (?1 IS NULL OR started_at < ?1) AND (?2 IS NULL OR started_at >= ?2)
          ORDER BY started_at DESC LIMIT ?3`,
        before,
        since,
        limit + 1,
      )
      .toArray();
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    const counts = new Map<string, { emoji: string; count: number }[]>();
    if (page.length) {
      const reactionRows = this.ctx.storage.sql
        .exec<{ play_id: string; emoji: string; n: number }>(
          `SELECT play_id, emoji, COUNT(*) AS n FROM reactions
            WHERE play_id IN (SELECT value FROM json_each(?)) GROUP BY play_id, emoji ORDER BY n DESC, emoji`,
          JSON.stringify(page.map((r) => r.play_id)),
        )
        .toArray();
      for (const r of reactionRows) {
        const list = counts.get(r.play_id) ?? [];
        list.push({ emoji: r.emoji, count: r.n });
        counts.set(r.play_id, list);
      }
    }
    return {
      plays: page.map((r) => ({
        playId: r.play_id,
        track: JSON.parse(r.track_json) as Track,
        queuedBy: JSON.parse(r.queued_by) as UserSummary,
        startedAt: r.started_at,
        endedAt: r.ended_at,
        endedReason: r.ended_reason,
        reactions: counts.get(r.play_id) ?? [],
      })),
      nextBefore: more ? page[page.length - 1]!.started_at : null,
    };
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

    const t = await this.handle(msg, user);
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
    await this.commit(advance(this.state, Date.now(), crypto.randomUUID(), this.pickAuto()));
  }

  // ---------- internals ----------

  private handle(msg: Exclude<ClientMsg, { type: "ping" | "chat.send" | "react" }>, user: UserSummary): Transition | Promise<Transition> {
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
        return voteSkip(state, user.id, this.presentIds(), now, crypto.randomUUID(), this.pickAuto());
      case "skip.unvote":
        return unvoteSkip(state, user.id);
      case "owner.skip":
        return ownerSkip(state, user.id, now, crypto.randomUUID(), this.pickAuto());
      case "owner.lock":
        return setLock(state, user.id, msg.locked);
      case "owner.autodj":
        return this.thenStartIfIdle(setAutoDj(state, user.id, msg.enabled));
      case "owner.seed": {
        const t = setSeed(state, user.id, { ...msg.seed, trackCount: msg.tracks.length });
        if (t.error) return t;
        this.replaceSeedTracks(msg.tracks);
        return this.thenStartIfIdle(t);
      }
      case "owner.unseed": {
        const t = setSeed(state, user.id, null);
        if (!t.error) this.replaceSeedTracks([]);
        return t;
      }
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
        const t = reconcileSkip(this.state, presentIds, Date.now(), crypto.randomUUID(), true, this.pickAuto());
        await this.commit(t, ws);
      }
    }
    this.broadcastPresence(ws);
  }

  /** After a settings change, an idle room starts Auto-DJ. Folds both into one transition. */
  private async thenStartIfIdle(t: Transition): Promise<Transition> {
    if (t.error || !t.settingsChanged) return t;
    const started = startIfIdle(t.state, Date.now(), crypto.randomUUID(), this.pickAuto(t.state));
    return { ...started, settingsChanged: true, error: undefined };
  }

  private replaceSeedTracks(tracks: Track[]): void {
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM seed_tracks");
    for (const t of tracks) sql.exec("INSERT OR IGNORE INTO seed_tracks (track_id, track_json) VALUES (?, ?)", t.id, JSON.stringify(t));
  }

  /**
   * What Auto-DJ would play next, or null (queue not empty, Auto-DJ off, nothing suitable).
   * Seed playlist first, else the room's finished history. Avoids recent plays and the current track.
   */
  private pickAuto(state: RoomState | null = this.state): AutoPick | null {
    if (!state || state.queue.length > 0 || !state.settings.autoDj) return null;
    const sql = this.ctx.storage.sql;
    const recent = (k: number): string => {
      const ids = sql
        .exec<{ id: string }>("SELECT json_extract(track_json, '$.id') AS id FROM plays ORDER BY ended_at DESC LIMIT ?", k)
        .toArray()
        .map((r) => r.id);
      if (state.nowPlaying) ids.push(state.nowPlaying.track.id);
      return JSON.stringify(ids);
    };
    const one = (query: string, ...args: (string | number)[]): Track | null => {
      const row = sql.exec<{ track_json: string }>(query, ...args).toArray()[0];
      return row ? (JSON.parse(row.track_json) as Track) : null;
    };

    const seedCount = sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM seed_tracks").one().n;
    if (seedCount > 0) {
      const avoid = recent(Math.min(RECENT_MAX, Math.floor(seedCount / 2)));
      const track =
        one("SELECT track_json FROM seed_tracks WHERE track_id NOT IN (SELECT value FROM json_each(?)) ORDER BY RANDOM() LIMIT 1", avoid) ??
        one("SELECT track_json FROM seed_tracks ORDER BY RANDOM() LIMIT 1");
      if (track) return { track, from: "seed" };
    }

    const distinct = sql
      .exec<{ n: number }>("SELECT COUNT(DISTINCT json_extract(track_json, '$.id')) AS n FROM plays WHERE ended_reason = 'finished'")
      .one().n;
    if (distinct < HISTORY_MIN_TRACKS) return null;
    const avoid = recent(Math.min(RECENT_MAX, Math.floor(distinct / 2)));
    const track = one(
      `SELECT track_json FROM plays WHERE ended_reason = 'finished'
         AND json_extract(track_json, '$.id') NOT IN (SELECT value FROM json_each(?)) ORDER BY RANDOM() LIMIT 1`,
      avoid,
    );
    return track ? { track, from: "history" } : null;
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
