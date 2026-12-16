# Phase 1: skeleton, v1 parity on Cloudflare

**Status:** done. Steps 1–9 are built and verified locally, and step 10 is deployed to https://spotify-listen-along.tylercsamuelson.workers.dev (2026-12-16). Production uses its own `TOKEN_ENC_KEY`, separate from the local one.

**Goal:** a logged-in friend can create or join a room, search and queue tracks, vote, remove their own tracks, and hear the same track at the same position through Spotify Connect. The room advances itself and pauses when empty. The app runs locally with `npm run dev` and deploys with `wrangler deploy`.

The Web Playback SDK, drift correction, chat, reactions, vote-to-skip, owner controls, history and Auto-DJ come in later phases (see [DESIGN.md](DESIGN.md)). The protocol and schema leave room for them.

## Project layout: `spotify-listen-along/`

```
spotify-listen-along/
├── package.json  vite.config.ts  wrangler.jsonc  tsconfig.json  index.html
├── migrations/0001_init.sql            # D1: users, sessions, rooms
├── shared/
│   ├── protocol.ts                     # ClientMsg / ServerMsg unions, used by worker and client
│   └── types.ts                        # Track, UserSummary, QueueItem, NowPlaying, RoomSettings
├── worker/
│   ├── index.ts                        # Hono app; exports default fetch + RoomDO
│   ├── auth.ts                         # /auth/login|callback|token|logout, session middleware
│   ├── crypto.ts                       # AES-GCM encrypt/decrypt of the refresh token (TOKEN_ENC_KEY)
│   ├── rooms.ts                        # /api/me, /api/rooms (GET list, POST create), /api/rooms/:slug, /api/rooms/:slug/ws
│   ├── room-do.ts                      # RoomDO: hibernating WebSockets, SQLite, alarm
│   └── room-logic.ts                   # pure functions: sortQueue, addItem, vote, remove, nextTrack, pause/resume math
├── src/                                # React 19 SPA
│   ├── main.tsx  App.tsx               # react-router: "/" Home, "/r/:slug" Room
│   ├── lib/api.ts                      # fetch wrappers for /api/*
│   ├── lib/spotify.ts                  # in-memory access token (refreshed through /auth/token), search, devices, play
│   ├── lib/room-socket.ts              # WS connect/reconnect with backoff, ping/pong clock offset, typed send/on
│   ├── store.ts                        # zustand room store fed by ServerMsg
│   ├── components/                     # Header, NowPlaying, Queue, QueueItem, AddToQueue, People, DevicePicker, About
│   └── styles/                         # tokens.css (v1 palette), global.css, Recoleta @font-face
├── public/                             # fonts/Recoleta (woff only), images/ (v1 SVG wordmarks, favicons, user icon)
├── test/
│   ├── room-logic.test.ts              # plain Vitest
│   └── room-do.test.ts                 # @cloudflare/vitest-plugin: DO + alarms + WebSockets + routes
└── (spike/ — Phase 0, deleted after Phase 1 was verified)
```

**Dependencies:** `vite`, `@cloudflare/vite-plugin`, `@vitejs/plugin-react`, `react`, `react-dom`, `react-router`, `hono`, `zustand`, `typescript`, `wrangler`, `vitest`, `@cloudflare/vitest-plugin`. Types come from `wrangler types` (`worker/worker-configuration.d.ts`).

> **As built:** `@cloudflare/vite-plugin` is pinned to 1.72.x. Version 2 requires `cloudflare.config.ts` and the `cf` CLI instead of `wrangler.jsonc`; migrating is a separate later task.

## `wrangler.jsonc` (key parts)

```jsonc
{
  "name": "spotify-listen-along",
  "main": "worker/index.ts",
  "compatibility_date": "2026-12-01",
  "assets": { "not_found_handling": "single-page-application", "run_worker_first": ["/auth/*", "/api/*"] },
  "d1_databases": [{ "binding": "DB", "database_name": "spotify-listen-along", "database_id": "<filled in at deploy time>", "migrations_dir": "migrations" }],
  "durable_objects": { "bindings": [{ "name": "ROOM", "class_name": "RoomDO" }] },
  "exports": { "RoomDO": { "type": "durable-object", "storage": "sqlite" } }   // new declarative form; replaces "migrations"
}
```

Secrets go in `.dev.vars` locally and in `wrangler secret put` for production: `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `TOKEN_ENC_KEY` (32 random bytes, base64).

## Steps

1. **Scaffold.** Vite + React + `@cloudflare/vite-plugin`, TypeScript config for both worker and client, the wrangler config above, and `npm run dev` on `127.0.0.1:5173` (the redirect URI already registered in the Spotify dashboard). A Hono hello route proves the Worker, the assets and the HMR all run in one dev server.
2. **D1 + auth.** `0001_init.sql` creates `users`, `sessions` and `rooms` (see DESIGN.md). In `auth.ts`:
   - `/auth/login`: random state in a cookie, redirect to Spotify with the full v2 scope list (phase 2–4 scopes included, so nobody has to log in again later).
   - `/auth/callback`: check the state, exchange the code, call `GET /me` (create or update the user row with the encrypted refresh token), create a session row, set an HttpOnly session cookie (`Secure` only over https), redirect to the `returnTo` page.
   - `/auth/token`: refresh using the stored token, and save the new one if Spotify rotates it.
   - `POST /auth/logout`: delete the session.
   - `requireUser` middleware: session cookie → user, or 401.

   Port the code exchange, cookie handling and refresh logic from `spike/src/index.js`.
3. **Rooms API.** `POST /api/rooms {name}` creates a slug (`slugify(name)-xxxx`), a `rooms` row, and initializes the room with its owner and name. `GET /api/rooms` lists the rooms you own plus ones you've joined (joined = a row in a `room_members` table; this adds a 4th D1 table). `GET /api/rooms/:slug` returns room info, or 404. `GET /api/rooms/:slug/ws` runs `requireUser`, then forwards the upgrade to `ROOM.getByName(slug)` with an `X-LA-User` JSON header.
4. **`room-logic.ts`** (pure, test first): the queue sort (votes desc, then `queuedAt` asc, so v1's `NaN` tie-break bug is fixed); `addItem`, which validates the track (`uri` matches `spotify:track:[A-Za-z0-9]{22}`, `durationMs` between 1s and 2h, required fields present); `vote`/`unvote` (one per user, can't vote your own track); `remove` (the person who queued it, or the owner); `nextTrack`; and the pause/resume time math.
5. **`RoomDO`.**
   - Creates its SQLite tables on first run (`settings`, `queue`, `votes`, `now_playing`, `plays`). The chat, reactions and skip-vote tables come in later phases.
   - WebSockets via `ctx.acceptWebSocket`, with the user saved as an attachment so it survives hibernation.
   - `webSocketMessage` validates the message against the `ClientMsg` union, then applies room-logic, saves, and broadcasts.
   - **Presence** comes from `ctx.getWebSockets()`, de-duplicated per user (v1 handled multiple tabs the same way).
   - **Advance**: an alarm at `startedAt + durationMs + 1500`. In `alarm()`, close the play row, take the next track or set now-playing to `null`, broadcast, and set the next alarm.
   - **Pause**: when the last socket closes, set `paused_at` and delete the alarm. **Resume**: on the first join, shift `startedAt`, clear `paused_at`, and set the alarm again.
   - `ping` → `pong {t0, serverNow}`.
   - On join, send a `snapshot`.
6. **Client shell + brand.**
   - Copy the v1 palette, Recoleta (woff) and the SVG assets.
   - Layout: mobile-first CSS grid (Now Playing on top; Queue and Add on one side; People and Device on the other on desktop).
   - **Home:** log-in button, "your rooms", and a create-room form.
   - **Room:** joins over WebSocket; a logged-out visitor goes to `/auth/login?returnTo=/r/:slug`.
7. **Queue UI.** `AddToQueue` does search with a 250 ms debounce, the v1 trailing-`*` trick and keyboard navigation (fixing v1's broken dropdown); pasting a Spotify link or URI also works. `Queue`/`QueueItem` show votes and remove. `People` lists who's present.
8. **Connect playback.** `DevicePicker` lists devices (`GET /me/player/devices`) and remembers the choice in localStorage (only the device id, never tokens). On `nowPlaying`, the client works out `position = serverNow - startedAt` using the ping/pong clock offset (median of 5 samples), then calls `PUT /me/player/play?device_id=…` with `{uris, position_ms}`. A **Mute** toggle stops it driving the player. When the room's now-playing becomes `null`, it pauses.
9. **Tests and checks.**
   - `room-logic.test.ts`: sort and ties, validation, vote rules, remove permissions, next-track, pause/resume math.
   - `room-do.test.ts`: two WebSocket clients get the same `snapshot`/`queue` broadcasts; queueing into an empty room starts playback and sets an alarm; running the alarm advances; closing the last socket pauses (alarm deleted) and rejoining resumes with `startedAt` shifted; presence counts two tabs from one user once.
   - `tsc --noEmit` must be clean.
10. **Deploy.**
    - `wrangler d1 create`, then `wrangler d1 migrations apply --remote`.
    - `wrangler secret put` for the 3 secrets, then `wrangler deploy` to `*.workers.dev`.
    - Add `https://<worker>.workers.dev/auth/callback` to the Spotify redirect URIs.
    - (A custom domain waits for Phase 5.)

## Verification

- `npm test` is green and `tsc` is clean.
- **Local end-to-end:** log in with two browser profiles (you plus an allowlisted friend, or your account on two Connect devices). Then:
  1. Create a room and open its link in the second profile. Both appear in People.
  2. Queue 3 tracks; voting re-orders the queue in both windows.
  3. The first track starts on both devices at about the same position. Removing your own track works; you can't remove someone else's.
  4. Let a track end: the room auto-advances.
  5. Close both tabs, wait, then reopen: the room resumes the same track at the position where it paused.
  6. Restart `npm run dev` mid-track: the room state survives, which v1's `queue.json` didn't manage.
- **Deployed:** repeat steps 1–4 on the `workers.dev` URL.
