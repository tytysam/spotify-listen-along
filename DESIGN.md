# Listen Along v2 — design

Status: **Phases 0–3 done and live on workers.dev** (Dec 2026). The current 2021 codebase is described in [README.md](README.md). Phase plans: [PHASE-1.md](PHASE-1.md) (done), [PHASE-2.md](PHASE-2.md) (done), [PHASE-3.md](PHASE-3.md) (done), [PHASE-4.md](PHASE-4.md) (built on `phase-4-history-autodj`, awaiting live check).

## Product

**Private listening rooms for a small circle of friends.** Spotify's Personal tier caps the app at a handful of allowlisted users and requires Premium, so v2 embraces that limit instead of fighting it. There is no public lobby and no strangers.

- **Rooms** are persistent and named (`/r/sunday-dinner`). Any logged-in user can create one; whoever creates it is its **owner**. You join with the link.
- **Shared queue**: anyone in the room can add tracks; the queue is sorted by upvotes, then by the order tracks were queued.
- **Synced playback**: everyone hears the same track at the same position.
- **Social**: room chat, emoji reactions pinned to a moment in the track, and a per-room history.
- **Control**: vote-to-skip (more than half of the listeners present). The owner can skip, remove any track, and lock the queue.
- **Auto-DJ** (replaces "Rob"): when the queue is empty, it plays from the owner's seed playlist, or shuffles the room's history if there isn't one.
- **History export**: turn a session into a Spotify playlist.
- **An empty room pauses.** When the last person leaves, the clock and Auto-DJ stop; the room resumes where it left off when someone rejoins.
- **Look**: keep the brand (Recoleta, the wordmarks, cream `#fdfbf5` / dark `#202020`), modernized and mobile-first with lean custom CSS. No Bootstrap and no Font Awesome.
- **English only.** Strings live in one module so other languages can be added later.

## Architecture

```
Browser (Vite + React SPA)
  ├─ HTTPS → Worker (Hono)
  │    /auth/login, /auth/callback, /auth/token, /auth/logout
  │    /api/me, /api/rooms (list/create), /api/rooms/:slug
  │    /api/rooms/:slug/ws → (checks the session) → RoomDO.fetch (WebSocket upgrade)
  │    everything else → static assets (SPA fallback)
  ├─ WebSocket ↔ RoomDO (one per room, hibernating WebSockets, SQLite storage, alarms)
  └─ api.spotify.com + Web Playback SDK (using a short-lived user access token)

D1:   users, sessions, rooms (index across rooms)
RoomDO SQLite: everything inside a room (queue, votes, now playing, plays, chat, reactions, settings)
```

- **One Worker project** built with `@cloudflare/vite-plugin`, so a single `vite dev` runs the SPA, the Worker and the DO locally. Configured in `wrangler.jsonc`. TypeScript throughout.
- **Tests**: Vitest + `@cloudflare/vitest-plugin` (it replaced `vitest-pool-workers`) for the RoomDO logic (queue, votes, skip, advance, pause/resume).

### Auth

- The Spotify Authorization Code flow runs in the Worker. The redirect URI is `http://127.0.0.1:5173/auth/callback` locally and `https://<domain>/auth/callback` in production.
- The refresh token is stored **encrypted in D1**, using an AES-GCM key held as a Worker secret. The browser only ever holds an **HttpOnly, Secure, SameSite=Lax session cookie** (a random session id; the `sessions` row lives in D1).
- `GET /auth/token` returns a short-lived access token plus its expiry. The browser needs it for the Web Playback SDK, search and Connect calls; it is kept in memory only, never in localStorage.
- Scopes: `streaming user-read-email user-read-private user-read-playback-state user-modify-playback-state playlist-read-private playlist-modify-private`.
- Secrets: `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `TOKEN_ENC_KEY`.

### WebSocket identity

The Worker validates the session cookie, then forwards the upgrade to the room with an internal header carrying `{userId, displayName, image}`. The RoomDO trusts that header; it can't be reached any other way. Each socket's user info is saved with `serializeAttachment` so it survives hibernation.

### Track metadata

The client sends the track summary it already got from search, `{uri, id, name, artists, albumArt, durationMs}`, when it queues a track. The room trusts it, which is fine for a friends-only app, and this removes any need for a server-side client-credentials token.

### Room state (RoomDO SQLite)

As built in Phase 1, the live state (settings, queue with voters, now playing) is **one JSON row**. It's small (the queue is capped at 200), every write is atomic, and the pure functions in `worker/room-logic.ts` operate on the whole state. History is a separate append-only table:

```
room_state(id = 1, json)                       -- RoomState: { settings (queueLocked, autoDj, seed), queue[], nowPlaying, skipVotes[] }
plays(play_id, track_json, queued_by, started_at, ended_at, ended_reason)  -- 'finished' | 'skipped'
chat(seq, id, user_json, text, at)             -- Phase 3; keeps the last 200
reactions(id, play_id, user_json, emoji, offset_ms, at)  -- Phase 3; offset stamped by the room
seed_tracks(track_id, track_json)              -- Phase 4; the owner's seed playlist (settings.seed holds its name/count)
```

### Playback clock

The room is the single source of the clock. Now-playing is just `{track, startedAt}` in room time.

- **Advance**: an alarm is set for `startedAt + durationMs + 1500ms` (a small gap between tracks). When it fires, the room writes the end time to `plays` and picks the next track: the top of the queue, else Auto-DJ (a random seed track, or a random finished track from history once there are 5, avoiding recent plays), else stop.
- **Pause / resume**: when the last socket closes, the room sets `paused_at` and deletes the alarm. On the next join it does `startedAt += now - paused_at`, clears `paused_at`, and sets the alarm again.
- **Clients**: each estimates its clock offset from the room using `ping {t0}` → `pong {t0, serverNow}` (the median of ~5 samples on connect, then one every 30s). The playback position is `serverNow - startedAt`.
  - **Web Playback SDK** (desktop browsers, the default): play the URI on the SDK's own device at that position; re-seek if drift is over ~1.5s.
  - **Spotify Connect** (phones, desktop app, speakers): `PUT /me/player/play` with `position_ms` on the device the user picked; drift correction is looser (~3s).
  - Listeners choose their mode in the UI. The room doesn't care which one is used.
- **Mute** is a client-only "don't drive my player" toggle, as in v1.

### Protocol (JSON over WebSocket, `{type, ...}`)

| Client → room | Payload |
|---|---|
| `queue.add` | `track` |
| `queue.vote` / `queue.unvote` | `id` |
| `queue.remove` | `id` (the person who queued it, or the owner) |
| `skip.vote` / `skip.unvote` | — |
| `owner.skip` / `owner.lock` | — / `locked` |
| `owner.seed` / `owner.unseed` | `seed` + `tracks` (the owner's browser reads the playlist) / — |
| `owner.autodj` | `enabled` |
| `chat.send` | `text` |
| `react` | `emoji` (the room stamps the offset) |
| `ping` | `t0` |

| Room → client | Payload |
|---|---|
| `snapshot` | full state on join: settings, queue, nowPlaying, presence, last 50 chat messages, reactions on the current play, skip votes |
| `queue` | `items` (with voter ids) |
| `nowPlaying` | `track`, `queuedBy`, `startedAt` or `null` |
| `presence` | `users` |
| `chat` | `message` |
| `reaction` | `reaction` |
| `skip` | `votes`, `needed` |
| `settings` | `settings` |
| `pong` | `t0`, `serverNow` |
| `error` | `code`, `message` |

### D1 schema (cross-room)

```
users(id TEXT PK /* spotify id */, display_name, image_url, refresh_token_enc, created_at)
sessions(id TEXT PK, user_id, expires_at)
rooms(slug TEXT PK, name, owner_id, created_at)
room_members(slug, user_id, last_joined_at)   -- PK(slug, user_id); powers "your rooms"
```

### Client

- **Stack**: React 19 + Vite, TypeScript, `react-router` (only for `/`, `/r/:slug`), and a small store (zustand or `useReducer`) fed by the WebSocket.
- **Screens**:
  - Home: log in; your rooms; create a room.
  - Room:
    - Now Playing with progress bar and reactions
    - Queue with votes
    - Search / add
    - People present
    - Chat
    - Owner menu
    - Player-mode picker: "This browser" or a Connect device
- **Reused from v1**: copy (About text), `global-main.css` palette and type, Recoleta fonts, SVG wordmarks, favicons and icons, and the search wildcard trick.

## Phase 0 results (2026-12-16, Premium account, desktop Chrome)

The spike lived in `spotify-listen-along/spike/` (since deleted). **Every endpoint v2 needs works on this app's Personal tier**:

| Area | Result |
|---|---|
| `GET /me` | ✅ product = premium |
| `GET /search`, `GET /tracks/{id}` | ✅ results include uri, id, name, artists, duration_ms, album.images |
| `GET /me/player/devices`, `PUT /me/player` (transfer) | ✅ |
| Web Playback SDK | ✅ device ready |
| `PUT /me/player/play` + `position_ms`, `GET /me/player`, seek, pause | ✅ playback started **~0.7 s behind** the requested position |
| `player.getCurrentState()` | ✅ returns the local position with no network call |
| `GET /me/playlists`, `GET /playlists/{id}/items` (and `/tracks`) | ✅ for owned **and** followed user-made playlists |
| `POST /me/playlists`, `POST /playlists/{id}/items`, `DELETE /playlists/{id}/followers` | ✅ |
| `GET /recommendations` | ❌ 404, as expected |
| Spotify-editorial playlists | not tested (none in the library); assume blocked |

What changes in the design:
- **Use the current endpoint names**: `/playlists/{id}/items` and `POST /me/playlists`.
- **Drift correction** reads `player.getCurrentState()` locally instead of polling `GET /me/player`. It also corrects the start: about 1s after starting a track, if the position is off by more than the threshold, it seeks again.
- **Auto-DJ seed**: accept owned or followed user-made playlists. If reading the playlist fails (for example, a Spotify-editorial playlist), show "this playlist can't be used" and fall back to shuffling the room's history.
- Treat any **2xx** status as success. Seek and pause returned 200, not the documented 204.

## Known risks

1. ~~**Spotify endpoint access on the Personal tier.**~~ Checked in Phase 0: everything needed works. Spotify can still change this later.
2. **Web Playback SDK** works only in desktop browsers, and the tab must stay open. Connect is the fallback.
3. **The user cap**: every friend must be added to the app's allowlist in the Spotify dashboard.

## Phases

0. ✅ **Spotify capability spike** (done; see Phase 0 results above). A throwaway Worker that logs in, then checks: `GET /search`, `GET /me/player/devices`, `PUT /me/player/play` with `position_ms`, starting the Web Playback SDK and playing a track, `GET /playlists/{id}/items` (or `/tracks`), and creating a playlist and adding items. Record what works. **Gate**: adjust the features to the results.
1. ✅ **Skeleton = v1 parity on Cloudflare.** Vite + Worker + Hono auth (D1 users and sessions, encrypted refresh tokens), creating and joining rooms, a RoomDO with queue, votes, remove, alarm-driven advance, pause/resume and presence, playback through Connect, and the brand styling. Includes RoomDO unit tests.
2. ✅ **Web Playback SDK** player mode, clock-offset sync and drift correction.
3. ✅ **Social and control**: chat, reactions, vote-to-skip, owner controls (skip, remove, lock).
4. **History and Auto-DJ**: a room history view, export to a playlist, a seed playlist, and history shuffle.
5. **Ship**: custom domain, production redirect URI, Spotify allowlist, polish.
