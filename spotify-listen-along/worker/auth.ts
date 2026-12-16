// Spotify Authorization Code flow + sessions.
// The refresh token never leaves the server: it is stored AES-GCM encrypted in D1.
// The browser holds only an HttpOnly session cookie and asks /auth/token for short-lived access tokens.

import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { UserSummary } from "../shared/types";
import { decryptString, encryptString, randomToken, sha256Hex } from "./crypto";

export type AppEnv = { Bindings: Env; Variables: { user: UserSummary } };

const SESSION_COOKIE = "la_session";
const OAUTH_COOKIE = "la_oauth";
const SESSION_TTL_S = 30 * 24 * 3600;

// Everything v2 will need, so nobody has to re-consent in later phases.
const SCOPES = [
  "streaming",
  "user-read-email",
  "user-read-private",
  "user-read-playback-state",
  "user-modify-playback-state",
  "playlist-read-private",
  "playlist-modify-private",
].join(" ");

const isHttps = (url: string) => url.startsWith("https:");

/** Only same-site relative paths, so /auth/login can't be used as an open redirect. */
export function safeReturnTo(v: string | undefined): string {
  return v && v.startsWith("/") && !v.startsWith("//") && !v.startsWith("/\\") ? v : "/";
}

interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
}

async function spotifyToken(env: Env, form: Record<string, string>): Promise<{ ok: true; body: TokenResponse } | { ok: false; status: number; error: string }> {
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${btoa(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`)}`,
    },
    body: new URLSearchParams(form),
  });
  const body = (await res.json().catch(() => ({}))) as Partial<TokenResponse> & { error?: string; error_description?: string };
  if (!res.ok || !body.access_token) {
    return { ok: false, status: res.status, error: body.error_description || body.error || `HTTP ${res.status}` };
  }
  return { ok: true, body: body as TokenResponse };
}

/** Resolves the session cookie to a user, or null. */
export async function sessionUser(env: Env, cookieValue: string | undefined): Promise<UserSummary | null> {
  if (!cookieValue) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.display_name, u.image_url FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id_hash = ? AND s.expires_at > ?`,
  )
    .bind(await sha256Hex(cookieValue), Date.now())
    .first<{ id: string; display_name: string; image_url: string | null }>();
  return row ? { id: row.id, name: row.display_name, image: row.image_url } : null;
}

export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const user = await sessionUser(c.env, getCookie(c, SESSION_COOKIE));
  if (!user) return c.json({ error: "not_logged_in" }, 401);
  c.set("user", user);
  await next();
});

export const auth = new Hono<AppEnv>();

auth.get("/login", (c) => {
  const state = randomToken(16);
  const returnTo = safeReturnTo(c.req.query("returnTo"));
  setCookie(c, OAUTH_COOKIE, JSON.stringify({ state, returnTo }), {
    httpOnly: true,
    sameSite: "Lax",
    secure: isHttps(c.req.url),
    path: "/auth",
    maxAge: 600,
  });
  const params = new URLSearchParams({
    response_type: "code",
    client_id: c.env.SPOTIFY_CLIENT_ID,
    scope: SCOPES,
    redirect_uri: new URL("/auth/callback", c.req.url).toString(),
    state,
  });
  return c.redirect(`https://accounts.spotify.com/authorize?${params}`);
});

auth.get("/callback", async (c) => {
  let saved: { state?: string; returnTo?: string } = {};
  try {
    saved = JSON.parse(getCookie(c, OAUTH_COOKIE) ?? "{}");
  } catch {
    // fall through to mismatch
  }
  deleteCookie(c, OAUTH_COOKIE, { path: "/auth" });

  const error = c.req.query("error");
  if (error) return c.redirect(`/?auth_error=${encodeURIComponent(error)}`);
  const code = c.req.query("code");
  if (!code || !saved.state || c.req.query("state") !== saved.state) return c.redirect("/?auth_error=state_mismatch");

  const tok = await spotifyToken(c.env, {
    grant_type: "authorization_code",
    code,
    redirect_uri: new URL("/auth/callback", c.req.url).toString(),
  });
  if (!tok.ok || !tok.body.refresh_token) return c.redirect(`/?auth_error=${encodeURIComponent(tok.ok ? "no_refresh_token" : tok.error)}`);

  const meRes = await fetch("https://api.spotify.com/v1/me", { headers: { Authorization: `Bearer ${tok.body.access_token}` } });
  if (!meRes.ok) return c.redirect(`/?auth_error=${encodeURIComponent(`profile_${meRes.status}`)}`);
  const me = (await meRes.json()) as { id: string; display_name?: string | null; images?: { url: string }[] };

  const now = Date.now();
  const refreshEnc = await encryptString(tok.body.refresh_token, c.env.TOKEN_ENC_KEY);
  const sessionId = randomToken(32);
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO users (id, display_name, image_url, refresh_token_enc, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name, image_url = excluded.image_url,
         refresh_token_enc = excluded.refresh_token_enc, updated_at = excluded.updated_at`,
    ).bind(me.id, me.display_name || me.id, me.images?.[0]?.url ?? null, refreshEnc, now, now),
    c.env.DB.prepare("INSERT INTO sessions (id_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").bind(
      await sha256Hex(sessionId),
      me.id,
      now,
      now + SESSION_TTL_S * 1000,
    ),
    c.env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
  ]);

  setCookie(c, SESSION_COOKIE, sessionId, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isHttps(c.req.url),
    path: "/",
    maxAge: SESSION_TTL_S,
  });
  return c.redirect(safeReturnTo(saved.returnTo));
});

/** Short-lived Spotify access token for the browser (search, devices, playback). */
auth.get("/token", requireUser, async (c) => {
  const user = c.get("user");
  const row = await c.env.DB.prepare("SELECT refresh_token_enc FROM users WHERE id = ?").bind(user.id).first<{ refresh_token_enc: string }>();
  if (!row) return c.json({ error: "not_logged_in" }, 401);
  const tok = await spotifyToken(c.env, {
    grant_type: "refresh_token",
    refresh_token: await decryptString(row.refresh_token_enc, c.env.TOKEN_ENC_KEY),
  });
  if (!tok.ok) {
    // Revoked or expired grant: force a fresh login.
    return c.json({ error: "reauth_required", detail: tok.error }, 401);
  }
  if (tok.body.refresh_token) {
    // Spotify rotated the refresh token; keep the new one.
    await c.env.DB.prepare("UPDATE users SET refresh_token_enc = ?, updated_at = ? WHERE id = ?")
      .bind(await encryptString(tok.body.refresh_token, c.env.TOKEN_ENC_KEY), Date.now(), user.id)
      .run();
  }
  c.header("Cache-Control", "no-store");
  return c.json({ accessToken: tok.body.access_token, expiresIn: tok.body.expires_in });
});

auth.post("/logout", async (c) => {
  const sid = getCookie(c, SESSION_COOKIE);
  if (sid) await c.env.DB.prepare("DELETE FROM sessions WHERE id_hash = ?").bind(await sha256Hex(sid)).run();
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.json({ ok: true });
});
