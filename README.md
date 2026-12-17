<p align="center">
  <img src="spotify-listen-along/public/images/listen-along-wordmark-dark.svg" alt="Listen Along" height="64" />
</p>

<p align="center">Private listening rooms for you and your friends.</p>

---

## Music should be shared.

Music connects. Over time, over distance. It can transcend death and bring disparate people together. Music has a way of scratching a visceral itch within us, where rhythm and emotion bind us and words falter.

Communal musical moments are among my deepest and most profound experiences. The goal of this project is to give others a space to find that too.

In this all-too-big, perilous world: thanks for being close.

## What it does

Listen Along gives a small circle of friends a shared queue that anyone in the room can add to and vote on, played in sync on everyone's Spotify.

- **Rooms.** Rooms are persistent and named (`/r/sunday-dinner`). Anyone logged in can create one and invite friends with its link. The person who creates a room owns it.
- **Shared queue.** Anyone can add tracks. The queue is sorted by upvotes, then by the order tracks were added.
- **Synced playback.** Everyone hears the same track at the same position. You can listen right in the browser tab, on any Spotify Connect device, or not at all (just queue and vote).
- **Social.** Room chat, emoji reactions pinned to a moment in the track, and who's here.
- **Control.** Anyone can vote to skip; a skip passes with more than half of the listeners present. The owner can skip, remove any track and lock the queue.
- **Auto-DJ.** When the queue runs dry, it plays from the owner's seed playlist, or shuffles the room's history if there's no seed.
- **History.** A per-room log of what played. You can export a session as a Spotify playlist.
- **Empty rooms pause.** When the last person leaves, the room stops, and it picks up where it left off when someone comes back.

Listening needs **Spotify Premium**. The Spotify app is in development mode, so each listener's account also has to be on its allowlist.

## How it's built

```
Browser (Vite + React SPA)
  ├─ HTTPS ──────▶ Worker (Hono): /auth/*, /api/*, static assets
  ├─ WebSocket ◀─▶ RoomDO: one Durable Object per room
  └─ api.spotify.com + Web Playback SDK (with the user's own short-lived token)

D1:            users, sessions, the room index
RoomDO SQLite: everything inside a room (queue, votes, now playing, history, chat, reactions, settings)
```

- **One Cloudflare Worker** serves the single-page app and the auth and API routes.
- **One Durable Object per room** is the room's source of truth. It keeps hibernating WebSockets open and uses alarms to advance tracks.
- **The server never streams audio.** It decides what plays and when. Each browser then keeps its own player locked to the room's clock and corrects drift as it goes.
- **Stack:** TypeScript throughout, React 19, React Router, Zustand and Hono, with custom CSS and no UI framework. Tests run on Vitest inside the Workers runtime.

## Repo layout

| Path | What |
|---|---|
| [`spotify-listen-along/`](spotify-listen-along/) | The app. Its [README](spotify-listen-along/README.md) covers setup, local development, tests and deploys. |
| [`DESIGN.md`](DESIGN.md) | Product and architecture decisions. |
| `PHASE-1.md` – `PHASE-4.md` | The build plans for each phase, all done. |
| `listen-along-app-next/` | The original 2021 version (Next.js, Express, Socket.io), kept for reference. |

## Quick start

```bash
cd spotify-listen-along
cp .dev.vars.example .dev.vars   # add your Spotify client ID/secret and a TOKEN_ENC_KEY
npm install
npm run db:migrate:local
npm run dev                      # http://127.0.0.1:5173 (use 127.0.0.1, not localhost)
```

The [app README](spotify-listen-along/README.md) has the full setup, including how to configure the Spotify app.

Live at **https://spotify-listen-along.tylercsamuelson.workers.dev**.

---

Made with ♥ by [Tyler Samuelson](http://www.tylercsamuelson.com).
