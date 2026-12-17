# Listen Along v2 (`spotify-listen-along`)

Private listening rooms for a small circle of friends: a shared, vote-sorted Spotify queue, played in sync on everyone's device.
Design: [`../DESIGN.md`](../DESIGN.md) · phase plans (all done): [`../PHASE-1.md`](../PHASE-1.md) – [`../PHASE-4.md`](../PHASE-4.md).

**Stack:**
- **One Cloudflare Worker** (Hono) that serves a Vite + React 19 SPA and the `/auth/*` and `/api/*` routes.
- **One Durable Object per room** (`RoomDO`). It holds the queue, votes and now-playing in SQLite, keeps hibernating WebSockets open, and advances tracks with alarms.
- **D1** for users, sessions and the room index.

## Setup

1. **Spotify app.** Create one in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and log in with a Premium account.
   - Redirect URI: `http://127.0.0.1:5173/auth/callback`. Use `127.0.0.1`, not `localhost`.
   - Every friend who joins must be added under the app's *User Management*.
2. **Secrets.** Run `cp .dev.vars.example .dev.vars`, then fill in:
   - `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` (from the Spotify dashboard);
   - `TOKEN_ENC_KEY`: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.
3. `npm install`
4. `npm run db:migrate:local`

## Develop

```bash
npm run dev         # http://127.0.0.1:5173. SPA + Worker + RoomDO + local D1 in one Vite server
npm test            # Vitest in the Workers runtime: room logic, RoomDO (WebSockets, alarms, pause/resume), routes
npm run typecheck   # tsc -b over the client, the worker and the tests
```

Open **http://127.0.0.1:5173** (not `localhost`). To try it with two people locally, use a second browser profile logged in as another allowlisted account. Then create a room, share the invite link, and pick how to listen in the **Listen** panel:
- **This browser** (desktop): click **Start listening**; the tab is the player. The panel shows the measured offset ("In sync · +0.2s").
- **Spotify device**: pick a Connect device (Spotify must be open on it).
- **Off**: just queue and vote.

Drift rules live in `src/lib/sync.ts` (thresholds: 0.75s in browser, 2.5s for Connect).

After changing `wrangler.jsonc`, run `npm run cf-typegen`.

## Deploy

Live at **https://spotify-listen-along.tylercsamuelson.workers.dev** (first deployed 2026-12-16). D1 and the secrets are already set up; redeploy with `npm run deploy`.

First-time setup, for reference:

```bash
npx wrangler d1 create spotify-listen-along     # paste the database_id into wrangler.jsonc
npm run db:migrate:remote
npx wrangler secret put SPOTIFY_CLIENT_ID       # and SPOTIFY_CLIENT_SECRET, TOKEN_ENC_KEY
npm run deploy
```

Then add `https://<worker>.workers.dev/auth/callback` to the Spotify app's redirect URIs.

## Layout

| Path | What |
|---|---|
| `shared/` | Types and the WebSocket protocol, used by both worker and client (including `parseTrack` / `parseClientMsg` validation) |
| `worker/room-logic.ts` | Pure room state transitions: add, vote, remove, advance, pause, resume, vote-to-skip, owner skip, queue lock, Auto-DJ |
| `worker/room-do.ts` | `RoomDO`: persistence, broadcasts, presence, alarm, chat, reactions, rate limits, Auto-DJ picks, history |
| `worker/auth.ts` | Spotify OAuth, encrypted refresh tokens, sessions, `/auth/token` |
| `worker/rooms.ts` | `/api/me`, `/api/rooms`, the WebSocket hand-off (the Worker sets the user identity header) |
| `src/lib/room-socket.ts` | WebSocket with reconnect + ping/pong clock offset |
| `src/lib/playback-controller.ts` | Keeps the listener's player locked to the room clock: start, drift loop, external pause, tab handoff |
| `src/lib/sync.ts` | Pure drift rules + observation normalizing (unit-tested) |
| `src/lib/web-player.ts` | Spotify Web Playback SDK wrapper (this tab as a device) |
| `src/lib/spotify.ts` | Browser Spotify calls: in-memory token, search, devices, play/pause, playlists (seed + export) |

## Tooling notes

- `@cloudflare/vite-plugin` is **pinned to 1.72.x**. Version 2 drops `wrangler.jsonc` in favor of `cloudflare.config.ts` and the `cf` CLI. Moving to it is a separate future task (`cf migrate --bundler vite --dry-run` previews it; the D1 and DO entries need hand-porting).
- Tests use `@cloudflare/vitest-plugin` (it replaced `vitest-pool-workers`). Miniflare fires DO alarms in real time, so the advance test uses 1-second tracks.
