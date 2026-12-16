# Phase 4: history, playlist export, Auto-DJ

**Status:** done. Merged to `main` and deployed to https://spotify-listen-along.tylercsamuelson.workers.dev (2026-12-16).

**Goal:** a room never just goes quiet. When the queue runs dry, Auto-DJ keeps it going, and everything the room played can be looked back on and saved to Spotify.

## Decisions

| Topic | Rule |
|---|---|
| **Where Spotify is called** | Only in the browser, using each person's own token, the same way adding a track already works. The owner's browser reads the seed playlist and sends its tracks to the room. The server never calls Spotify. This changes DESIGN.md's `owner.seed {playlistUri}`. |
| **Seed playlist** | Owner only. Chosen from the owner's playlists or by pasting a playlist link. Up to **500** tracks (local files and podcast episodes are skipped). Stored in the room (`seed_tracks` table). If Spotify won't let us read it (for example, an editorial playlist), the owner sees "This playlist can't be used". |
| **When Auto-DJ plays** | When a track ends or is skipped and the queue is empty. It also starts right away if the room is idle when Auto-DJ is turned on or a seed is set. Anything people queue always goes ahead of Auto-DJ. |
| **What Auto-DJ picks** | A random track from the seed, avoiding recent plays: the last `min(50, half the seed)` plays. With no seed, a random track from the room's **history**, using only tracks that finished (skipped tracks are left out). This needs at least **5** distinct tracks and avoids recent plays the same way. Otherwise the room stops. |
| **Auto-DJ on/off** | Owner toggle, **on** by default. Auto-DJ tracks show "Auto-DJ · from {playlist}" or "Auto-DJ · from room history". Everyone can vote to skip them as usual. |
| **History** | Every finished or skipped play, newest first, 30 per page, grouped by day. Each shows who queued it (or Auto-DJ), whether it was skipped, and reaction counts. Anyone who can open the room can see it. |
| **Export** | Anyone can save the history to a **private** playlist in **their own** account, named "{room} · {date}". Options: last 24 hours or everything, and whether to leave out skipped tracks (on by default). Duplicates are removed, up to 500 tracks, and the result links to "Open in Spotify". |

## Protocol and API

- Client → room:
  - `owner.seed` with `seed: {uri, name, image}` and `tracks: Track[]` (each validated, 1–500)
  - `owner.unseed`
  - `owner.autodj` with `enabled`
- `RoomSettings` gains `autoDj: boolean` and `seed: {uri, name, image, trackCount} | null`. Changes go out as the existing `settings` message.
- `NowPlaying` gains `autoDj?: "seed" | "history"`. The Auto-DJ track is queued by a fixed user, `AUTO_DJ` (`id: "auto-dj"`).
- `GET /api/rooms/:slug/history?before=&since=&limit=` returns `{plays: HistoryPlay[], nextBefore}`, newest first. `limit` is at most 500.

## Server

- **`room-logic.ts`**: `AutoPick = {track, from}`. These functions take an optional `auto` pick, which is used only when the queue is empty and Auto-DJ is on: `advance`, `voteSkip`, `reconcileSkip`, `ownerSkip`, and the new `startIfIdle`. Also new: `setAutoDj` and `setSeed`. `upgradeState` defaults to `autoDj: true, seed: null`.
- **`room-do.ts`**:
  - a new `seed_tracks` table;
  - `pickAuto()` in SQL (`ORDER BY RANDOM()`, excluding recent plays with `json_extract`/`json_each`);
  - the new message handlers;
  - a `getHistory` RPC that adds reaction counts.
- **`rooms.ts`**: the history route.

## Client

- **`spotify.ts`**: `getMyPlaylists`, `getPlaylist`, `getPlaylistTracks`, `parsePlaylistRef`, `createPlaylist` and `addToPlaylist` (in batches of 100).
- **`AutoDj`** card in the sidebar: shows the status. The owner gets the on/off toggle, a seed picker (their playlists plus a paste-link box) and Remove seed.
- **Room main column**: an **Up next / History** switch. `History` shows the day-grouped list with Load more and the export bar.
- **`NowPlaying`**: Auto-DJ attribution.

## Tests

- **`room-logic.test.ts`**:
  - Auto-DJ starts only when the queue is empty and it's on, and the queue goes ahead of it;
  - skip and owner skip use the auto pick;
  - `startIfIdle`;
  - the owner-only rules;
  - upgrading older saved state.
- **`room-do.test.ts`**:
  - a seed is stored and starts an idle room;
  - Auto-DJ picks from the seed when a track ends and avoids repeats;
  - with no seed it shuffles history (at least 5 tracks) and leaves out skipped ones;
  - turning Auto-DJ off stops it;
  - the history RPC pages correctly and includes reaction counts.
- **`protocol`**: `owner.seed` validation.

## Verification

`npm test` and `npm run typecheck` pass. Then, locally:
1. Set a seed playlist and the room starts playing from it.
2. Queue a track: it plays next, then Auto-DJ resumes.
3. Remove the seed: Auto-DJ shuffles the room's history.
4. Open History and export it: the playlist appears in Spotify.
5. Deploy and repeat on workers.dev.
