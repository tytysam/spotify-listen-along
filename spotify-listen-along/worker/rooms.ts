// /api routes: current user, rooms, and the WebSocket hand-off to a room's Durable Object.

import { Hono } from "hono";
import type { RoomSummary } from "../shared/types";
import { requireUser, type AppEnv } from "./auth";
import { randomSuffix } from "./crypto";
import { USER_HEADER } from "./room-do";

export function slugify(name: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return `${base || "room"}-${randomSuffix()}`;
}

interface RoomRow {
  slug: string;
  name: string;
  owner_id: string;
  created_at: number;
}

const toSummary = (r: RoomRow): RoomSummary => ({ slug: r.slug, name: r.name, ownerId: r.owner_id, createdAt: r.created_at });

export const api = new Hono<AppEnv>();

api.use("*", requireUser);

api.get("/me", (c) => c.json(c.get("user")));

/** Rooms you own or have joined, most recently used first. */
api.get("/rooms", async (c) => {
  const uid = c.get("user").id;
  const { results } = await c.env.DB.prepare(
    `SELECT r.slug, r.name, r.owner_id, r.created_at
       FROM rooms r LEFT JOIN room_members m ON m.slug = r.slug AND m.user_id = ?
      WHERE r.owner_id = ? OR m.user_id IS NOT NULL
      ORDER BY COALESCE(m.last_joined_at, r.created_at) DESC
      LIMIT 100`,
  )
    .bind(uid, uid)
    .all<RoomRow>();
  return c.json(results.map(toSummary));
});

api.post("/rooms", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { name?: unknown } | null;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (name.length < 1 || name.length > 60) return c.json({ error: "invalid_name", message: "Room names are 1–60 characters." }, 400);

  const user = c.get("user");
  const now = Date.now();
  // Retry on the (unlikely) slug collision.
  for (let attempt = 0; attempt < 5; attempt++) {
    const slug = slugify(name);
    const inserted = await c.env.DB.prepare("INSERT OR IGNORE INTO rooms (slug, name, owner_id, created_at) VALUES (?, ?, ?, ?)")
      .bind(slug, name, user.id, now)
      .run();
    if (!inserted.meta.changes) continue;
    await c.env.DB.prepare("INSERT OR REPLACE INTO room_members (slug, user_id, last_joined_at) VALUES (?, ?, ?)").bind(slug, user.id, now).run();
    await c.env.ROOM.getByName(slug).init({ slug, name, ownerId: user.id });
    return c.json(toSummary({ slug, name, owner_id: user.id, created_at: now }), 201);
  }
  return c.json({ error: "slug_collision", message: "Couldn't create the room, try again." }, 500);
});

async function findRoom(env: Env, slug: string): Promise<RoomRow | null> {
  return env.DB.prepare("SELECT slug, name, owner_id, created_at FROM rooms WHERE slug = ?").bind(slug).first<RoomRow>();
}

api.get("/rooms/:slug", async (c) => {
  const room = await findRoom(c.env, c.req.param("slug"));
  if (!room) return c.json({ error: "not_found" }, 404);
  return c.json(toSummary(room));
});

/** The room's play history, newest first. `before`/`since` are ms timestamps; `limit` ≤ 500. */
api.get("/rooms/:slug/history", async (c) => {
  const room = await findRoom(c.env, c.req.param("slug"));
  if (!room) return c.json({ error: "not_found" }, 404);
  const num = (v: string | undefined) => (v && /^\d{1,15}$/.test(v) ? Number(v) : null);
  const page = await c.env.ROOM.getByName(room.slug).getHistory({
    before: num(c.req.query("before")),
    since: num(c.req.query("since")),
    limit: num(c.req.query("limit")) ?? 30,
  });
  return c.json(page);
});

api.get("/rooms/:slug/ws", async (c) => {
  if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") return c.json({ error: "expected_websocket" }, 426);
  const room = await findRoom(c.env, c.req.param("slug"));
  if (!room) return c.json({ error: "not_found" }, 404);

  const user = c.get("user");
  await c.env.DB.prepare(
    "INSERT INTO room_members (slug, user_id, last_joined_at) VALUES (?, ?, ?) ON CONFLICT(slug, user_id) DO UPDATE SET last_joined_at = excluded.last_joined_at",
  )
    .bind(room.slug, user.id, Date.now())
    .run();

  // Build the forwarded request ourselves so a client can't smuggle its own identity header.
  const headers = new Headers(c.req.raw.headers);
  headers.set(USER_HEADER, JSON.stringify(user));
  return c.env.ROOM.getByName(room.slug).fetch(new Request(c.req.url, { headers }));
});
