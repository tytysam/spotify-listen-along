# Phase 2: in-browser player + drift correction

**Status:** built on branch `phase-2-web-player`. Unit tests, typecheck and build pass; the live check with Spotify (verification steps 2–5) is still to do.

**Goal:** on a desktop browser, a listener clicks **Start listening** and hears the room in that tab, with no Spotify device to pick. They stay within about 1 second of the room clock. Spotify Connect stays available for phones, the desktop app and speakers, and it gets looser drift correction too.

Builds on Phase 1's room clock (`RoomSocket.now()`, which estimates the room's time via ping/pong) and `nowPlaying {track, startedAt}`. **No server changes:** the RoomDO and the protocol stay as they are.

## What Phase 0 told us

- The Web Playback SDK works for this app. `player.getCurrentState()` gives the local position with no network call, so the drift loop can run every second without touching Spotify's rate limits.
- `PUT /me/player/play` with `position_ms` started playback **about 0.7s late**, so we compensate for start latency.

## Design

### Player modes (per listener, saved in localStorage)

| Mode | When | How |
|---|---|---|
| **This browser** (default on desktop) | The Web Playback SDK loads and reports `ready` | SDK device; drift is checked locally every 1s |
| **Spotify device** (Connect, Phase 1) | Phones, the desktop app, speakers, or wherever the SDK isn't available | `PUT /me/player/play` on the chosen device; drift checked every 10s with `GET /me/player` |
| **Don't play** | Browsing or a muted room | Nothing |

The SDK doesn't support mobile browsers. If it fails to initialize, the "This browser" option is hidden and the panel defaults to Connect.

### Starting playback

1. `src/lib/web-player.ts` loads `https://sdk.scdn.co/spotify-player.js` once and creates a `Spotify.Player` named `Listen Along · <room name>`. It gets tokens from the existing `getAccessToken()` and resolves the `device_id` on `ready`. It surfaces `account_error` ("needs Premium"), `authentication_error` (refresh the token once, then send to re-login) and `playback_error`.
2. Browsers block audio until the user interacts with the page, so the first time the panel shows a **Start listening** button. Its click calls `player.activateElement()`, then starts playback.
3. Play at `target = (clock() - startedAt) + startLatency`. `startLatency` starts at 700ms and is learned per session as a moving average of the error measured about 1.2s after each start.

### Drift correction (a pure function plus a small loop)

`src/lib/sync.ts` exports `decideSync(input) → action`. It has no I/O, so it gets unit tests:

```
input:  { expectedMs, actualMs | null, actualUri | null, wantUri, paused, mode, msSinceStart, lastCorrectionMsAgo }
action: "ok" | "seek" (with target) | "replay" | "external-pause" | "external-track"
```

- **Grace period (as built):** a freshly started device can take up to 5s to show as Spotify's active player, so "our device isn't playing" only counts after that.
- **Thresholds:** in browser mode, seek when off by more than **750ms**. In Connect mode, seek when off by more than **2500ms** (measured position is noisier). There's a 3s cooldown after any correction, so it never loops.
- **Actual position** in browser mode is `state.position + (now - state.timestamp)` while playing. In Connect mode it's `progress_ms` from `GET /me/player`, corrected by half the request's round-trip time.
- **Respect the user:** if playback was paused, or a different track was started from outside Listen Along (the Spotify app, a keyboard media key), we **stop driving** instead of fighting them. The panel then shows "Paused outside Listen Along · Resume". Resume re-syncs.
- On a room `nowPlaying` change, the next track starts immediately and corrections are suppressed for 1.2s while it settles.

### One player per account

Two tabs from the same Spotify account in browser mode would steal playback from each other. A `BroadcastChannel("listen-along-player")` lets the newest tab that clicks Start take over; the other tab shows "Playing in another tab". Different friends use different accounts, so they're unaffected.

### Visible sync status

The panel shows the measured offset, for example **"In sync · +0.2s"** or **"Catching up…"**. You can see it working, and it gives us real numbers to tune thresholds with.

## Files

| File | Change |
|---|---|
| `src/lib/web-player.ts` | **New.** Loads the SDK, owns the player lifecycle and readiness |
| `src/lib/sync.ts` | **New.** `decideSync` and the start-latency average (pure) |
| `src/lib/playback-controller.ts` | **New (as built).** A plain class that owns start, the drift loop, external pause/track detection and the multi-tab handoff |
| `src/lib/usePlayback.ts` | Thin React glue around the controller |
| `src/lib/spotify.ts` | Add `getPlaybackState()` and `seekDevice()` |
| `src/components/PlayerPanel.tsx` | Mode picker (This browser / Spotify device / Don't play), Start listening, sync status, "paused outside" state |
| `src/types/spotify-sdk.d.ts` | **New.** Minimal typings for `window.Spotify.Player` |
| `test/sync.test.ts` | **New.** Thresholds, cooldown, external pause and track, Connect vs browser, latency average |
| `DESIGN.md`, `README.md` | Mark Phase 2; document modes and thresholds |

## Verification

1. `npm test` and `npm run typecheck` pass, including the new `sync.test.ts`.
2. **Local, one account:**
   - Desktop Chrome → Start listening → a track plays in the tab, and the status settles at "In sync" within about 2s.
   - Seek in the Spotify app (or with `player.seek` from devtools): it snaps back within about 1s.
   - Pause from the Spotify app: the panel shows "Paused outside", and nothing fights you.
   - Resume: it re-syncs.
   - With two tabs, Start in tab B takes over from tab A.
3. **Two accounts** (you plus an allowlisted friend, or a second Premium account), side by side:
   - Both show "In sync" within ±0.75s.
   - By ear, no audible echo when two laptops sit next to each other.
4. **Connect mode** on a phone: plays, and corrects after you scrub the phone.
5. Deploy with `npm run deploy` and repeat steps 2–3 on workers.dev.
