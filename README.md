# Listen Along — current setup (2021 codebase)

> This README describes the codebase **as it exists today**. It is the starting point for a rebuild on Cloudflare (Vite + React SPA, Hono, Durable Objects). The original product README lives in [`listen-along-app-next/README.md`](listen-along-app-next/README.md).

## What it is

Listen Along is a shared listening room. Everyone on the site is in **one global room** and sees:

- a **shared queue** that anyone logged in can add to, and that is sorted by **upvotes**;
- **Now Playing**, with a progress bar and the name of whoever queued the track;
- the list of **online users**.

Playback is synced through **Spotify Connect**. The server doesn't stream audio. It decides what plays and when, then tells every connected browser "play track X at offset Y". Each browser calls the Spotify Web API with its own user's token to start that track on the user's active Spotify device. Controlling playback through the Web API requires **Spotify Premium**.

It used to be deployed at `listen-along-spotify-next-app.herokuapp.com`. That site has been dead since Heroku ended its free tier in Nov 2022.

## Repo layout

```
Listen-Along/
├── listen-along-app-next/    ✅ The version that worked and was deployed (Next.js + custom Express server)
└── listen-along-app-react/   ❌ Unfinished port to CRA + a separate Express backend. Never ran (see below)
```

This is not a git repo.

---

## `listen-along-app-next` — architecture

```
            Browser (React 17 + Redux 3, one page)
   ┌─────────────────────────────────────────────────────┐
   │ pages/index.js → components/*                        │
   │ store/store.js → features/*/…Middleware.js           │
   │   ├─ socket.io-client ───────────────┐               │
   │   ├─ fetch /api/*, /auth/token ──────┤               │
   │   └─ fetch api.spotify.com (user token): search,    │
   │      play, seek, devices, /me                       │
   └──────────────────────────────────────┼───────────────┘
                                          │
          Node 14 — server/server.js (Express 4 + http server)
   ┌──────────────────────────────────────┼───────────────┐
   │ /auth  → server/authorization.js  (Spotify OAuth)    │
   │ /api   → server/api.js  (REST + Socket.io handlers)  │
   │ *      → Next 9.3 request handler (+ locale detect)  │
   │                                                     │
   │ In-memory, one global room:                         │
   │   QueueManager  (queue, votes, setTimeout advance,  │
   │                  persisted to ./queue.json)          │
   │   users[]       (Spotify profile + socketIdArray)    │
   │   Robot "Rob"   (recommendations when queue empty)  │
   │   spotifyApi    (client-credentials token)          │
   └─────────────────────────────────────────────────────┘
```

### Server (`server/`)

- **`server.js`**: an Express app that wraps Next 9.3 (Pages Router) and Socket.io 2 on a single HTTP server. Middleware: `compression`, `cookie-parser`, `body-parser` (1 KB JSON limit), and EJS views for the OAuth callback page. In the catch-all route it picks a locale from `Accept-Language`, matched against `lang/*.json` (en, es, fr, sv), and attaches the react-intl 2 locale data and messages to `req` for `_document.js` and `components/ReactIntl.js`.
- **`authorization.js`**: the Spotify **Authorization Code** flow.
  - `GET /auth/login` sets a `spotify_auth_state` cookie and redirects to Spotify. Scopes: `user-read-playback-state user-modify-playback-state`.
  - `GET /auth/callback` checks the state, exchanges the code (using the client secret) and renders `views/pages/callback.ejs`. That page `postMessage`s `{access_token, expires_in, refresh_token}` to `window.opener` and closes the popup. The refresh token is also set as a cookie.
  - `POST /auth/token` exchanges a `refresh_token` for a new access token.
- **`api.js`**: holds all the room state and the Socket.io handlers.
  - REST: `GET /api/now-playing`, `/api/queue`, `/api/users` (fetched for the initial render), plus broken `/api` and `/api/me` routes (see bugs).
  - The server's own Spotify access uses a **client-credentials** token (`spotify-web-api-node`), refreshed on a timer. It's used for `getTrack` when queueing and for recommendations.
- **`models/QueueManager.js`**: the queue array and `playingContext {track, user, startTimestamp}`. It sorts by vote count, then by queued time. `play()` shifts the head of the queue and schedules the next `play()` with `setTimeout(duration_ms + 2000)`. When the queue empties it calls `onQueueEnded` (which asks Rob). Every change is synced to `./queue.json` on disk.
- **`models/QueueItem.js`**: `{id (uuid v4), track, user, voters[], startTimestamp}`.
- **`models/RecommendationRobot.js`**: "Rob", a bot user that is always present. It seeds `GET /recommendations` with tracks that humans played and queues the results.

### Socket.io protocol

| Direction | Event | Payload | Effect |
|---|---|---|---|
| client → server | `user login` | Spotify `/me` profile | Adds the user (or a socket to an existing user) and broadcasts `update users`. A new user is sent `play track` with the current offset |
| client → server | `queue track` | track ID | Server `getTrack` → `QueueManager.addItem` |
| client → server | `vote up` | queue item id | Adds a voter (once per user), then re-sorts |
| client → server | `remove track` | queue item id | Allowed only if you queued it |
| server → client | `update queue` | queue[] | |
| server → client | `update users` | users[] | |
| server → client | `play track` | track, user, position? | Sent to each user's **first** socket. The client calls Spotify play (and seek) |
| server → client | `update now playing` | track, user | Sent to the user's other tabs (UI only, no playback) |
| (client listens) | `queue ended` | — | The server never emits this |

### Client

- **`pages/index.js`**: the only page. It's wrapped with `next-redux-wrapper` and `PageWithIntl`, and `getInitialProps` fetches the queue, users and now-playing from `${HOST}/api/*`.
- **`components/`**: `Header` (login button, avatar, mute toggle), `NowPlaying` (progress bar ticking every 300 ms), `Queue`/`QueueItem` (vote ▲, remove ✕), `AddToQueue` (search box with keyboard navigation; it also accepts a pasted track URL or URI), `Users`, `Devices` (list and transfer Spotify Connect devices), `About`, `Layout`.
- **State**: Redux 3 + `redux-thunk`. `ROOT-REDUCER/index.js` combines `queue, playback, session, users, search, devices`. Side effects live in custom middlewares under `features/*/…Middleware.js`:
  - `session`: `LOAD` reads tokens from **localStorage** and refreshes them if needed; `LOGIN` opens the OAuth popup and listens for the `postMessage`.
  - `sockets`: connects to `HOST` and maps socket events to and from actions.
  - `playback`: `PLAY_TRACK` → `PUT /me/player/play` and then `/seek`. Mute just skips playing; unmute resumes at the computed offset.
  - `search`: `GET /search?type=track&limit=10`, with a trailing `*` wildcard trick.
  - `devices`: `GET /me/player/devices`, `PUT /me/player`.
- **Styling**: `public/styles/global-main.css` (CSS variables: cream `#fdfbf5`, dark `#202020`, Spotify green), the self-hosted **Recoleta** font in `public/styles/Recoleta/`, Bootstrap 5.0.0-beta1 and a Font Awesome kit from CDNs (in `_document.js`), and SVG wordmarks, favicons and icons in `public/images/`.

### Config and env vars

`listen-along-app-next/.env` (git-ignored; values not reproduced here):

| Var | Used by |
|---|---|
| `HOST` | Base URL for the OAuth redirect (`${HOST}/auth/callback`) and every client fetch and socket connection. **Baked into the client bundle** by webpack `EnvironmentPlugin` in `next.config.js` |
| `CLIENT_ID` / `CLIENT_SECRET` | Spotify app credentials (server only) |
| `PORT` | Express listen port (default 3000) |

`config/app.js` and `config/authorization.js` just re-export these.

### Running it (historical)

```bash
cd listen-along-app-next
yarn            # pinned: next 9.3.3, socket.io 2.0.3, react-intl 2.4.0, redux 3.7.2 …
yarn dev        # node server/server.js (Next in dev mode)
yarn build && yarn start
```

`package.json` pins Node `14.15.3`. With 2021-era dependencies (Next 9, webpack 4, `request`), expect trouble installing or building on current Node without an old Node version (for example, via `nvm`). `yarn-error.log` is from a typo'd `react--intl` install and can be ignored.

---

## Known bugs (found while reviewing)

| Where | Problem | Effect |
|---|---|---|
| `features/search/searchActions.js` | `searchTracksSuccess` returns `types:`, not `type:` | Redux throws on dispatch, so the search dropdown never fills. Pasting a track URL, URI or ID and pressing Enter still works |
| `features/devices/devicesMiddleware.js` | `action.decideId` (typo for `deviceId`) | Transfer playback sends `[undefined]` |
| `features/devices/devicesActions.js` | `transferPlaybackToDeviceError` references an undefined `err` | Throws `ReferenceError` on the error path |
| `features/logger/loggerMiddleware.js` | Doesn't `return result` | `dispatch()` returns `undefined` for anything passing through it |
| `server/models/QueueItem.js` | `toJSON()` drops `queuedTimestamp` | The tie-break sort compares `undefined - undefined` → `NaN`, so the order of tied items is unstable |
| `server/api.js` (disconnect) | Broadcasts `users.map(u => u.user)` | Clients receive an array of `undefined` until the next `update users` |
| `server/api.js` | `globalSocket` = the last socket to connect, used for queue broadcasts | Works by accident (`emit` + `broadcast.emit`). Breaks if that socket disconnects |
| `server/api.js` | `GET /api` references an undefined `version`; `/api/me` doesn't `await` and uses an app-only token | Both routes are broken (they appear unused) |
| `server/models/QueueManager.js` | State is held in memory and in `./queue.json` | Lost whenever the Heroku dyno restarted, and on boot `initialize()` calls `play()`, which skips the restored now-playing track and goes straight to the next one |
| `features/users/usersReducer.js` | Initial state is four hard-coded placeholder users | Flashes fake users before the fetch arrives |
| `server/views/pages/callback.ejs` | `postMessage(..., "*")`; tokens live in localStorage and the refresh token is also in a non-HttpOnly cookie | Weak token handling (security) |
| `components/Devices.js` | Rows have no `key`; uses `class=` instead of `className=` | React warnings |

## What has changed since 2021 (affects any revival)

- **Heroku's free tier is gone** (Nov 2022).
- **Spotify `/recommendations` is unavailable to new apps** (deprecated Nov 27, 2024), so Rob can't work on a new Spotify app.
- **Spotify redirect URIs**: `localhost` aliases are no longer allowed. Use `http://127.0.0.1:<port>/…` locally, and HTTPS in production. The implicit grant was also removed (this app uses the Authorization Code flow, which is fine).
- **Spotify Personal tier (formerly "Development Mode")**: since Feb 2026 the app owner must have Premium, and the app is capped at a handful of authorized users (5 at the time of the change). Development Mode was renamed Personal in Dec 2026. Check the dashboard for the current limits. In practice this makes Listen Along a "small group of allowlisted friends" app.

---

## `listen-along-app-react` — why it never ran

This was an attempt to split the app into a CRA frontend (`listen-along-frontend/`) and a plain Express backend (`listen-along-backend/`). Most of the code was copied from the Next app. It fails for structural reasons:

1. **`listen-along-backend/server.js`** calls `app.prepare()`. That's a Next.js API, and it doesn't exist on an Express app, so the server crashes at startup.
2. It `require`s `./authorization.js` and `./api.js`, but those files are in `views/`. It also uses `compression`, `cookie-parser` and `body-parser`, which aren't in the backend's `package.json`.
3. The **Redux store, actions, reducers and middleware** were moved into the *backend* folder (`listen-along-backend/{store,actions,reducers,middleware}`). They are browser code and belong in the frontend.
4. The frontend imports them with `../../../listen-along-backend/...`. CRA refuses imports from outside `src/`. `src/index.js` imports `./store/store.js`, which doesn't exist.
5. `components/Main.js` calls `connect(initStore, mapStateToProps, null)` (wrong arguments) and turns `getInitialProps` into a `static defaultProps(...)` function. That function never runs, so the initial data is never fetched.
6. `mongoose` is listed as a dependency but is never used.

Nothing here is worth salvaging beyond what's already in the Next app.

---

## Rebuild direction (decided, not started)

- **One Cloudflare Worker** (Wrangler, `wrangler.jsonc`) that serves a **Vite + React SPA** as static assets, plus a small **Hono** API for Spotify OAuth (`/auth/login`, `/auth/callback`, `/auth/token`). `CLIENT_SECRET` is a Worker secret.
- **A Durable Object per room** replaces Express, Socket.io, `QueueManager` and `users[]`. It uses WebSockets with hibernation, stores state in DO storage, and advances tracks with **alarms** instead of `setTimeout`.
- Drop Redux for a small store driven by WebSocket messages. Port the copy, CSS, Recoleta, wordmarks and i18n strings.
- Open UX questions: the Spotify Web Playback SDK (the browser tab becomes the player) vs. Connect device control, shareable rooms, chat, what replaces Rob, sync-drift correction, and how the Personal-tier user cap shapes joining.
