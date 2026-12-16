# Phase 3: chat, reactions, vote-to-skip, owner controls

**Status:** done. Merged to `main` and deployed to https://spotify-listen-along.tylercsamuelson.workers.dev (2026-12-16).

**Goal:** the room feels social and stays fair. People can chat, react to the moment in a song, and skip a track together. The owner has the final say.

## Decisions

| Feature | Rule |
|---|---|
| **Chat** | 1–500 characters, trimmed. The room keeps the last **200** messages and new joiners get the last **50**. Limited to 1 message per 500ms per connection. |
| **Reactions** | A fixed set: 🔥 ❤️ 😂 🙌 😮 💀. The **room** stamps the offset in the track (clients can't fake it). Stored with the play for history (Phase 4). Limited to 1 per second per connection. Rejected when nothing is playing. |
| **Vote-to-skip** | One vote per person for the current track; votes can be withdrawn. Skips when votes from people **present** reach **more than half** of those present (`floor(n/2) + 1`): 1 of 1, 2 of 2, 2 of 3, 3 of 4. A vote stops counting if that person leaves, and someone leaving can push the count over the line. Votes reset when the track changes. |
| **Owner skip** | Skips immediately and is recorded in history as `skipped`. |
| **Lock queue** | Owner only. While locked, only the owner can **add** tracks. Voting and removing your own tracks still work. |
| **Pause/resume** | Unchanged. Skip votes in an empty room are dropped when it pauses. |

## Protocol additions (`shared/protocol.ts`)

| Client → room | | Room → client | |
|---|---|---|---|
| `chat.send` | `text` | `chat` | `message` |
| `react` | `emoji` | `reaction` | `reaction` (`playId`, `user`, `emoji`, `offsetMs`) |
| `skip.vote` / `skip.unvote` | — | `skip` | `votes` (user ids), `needed` |
| `owner.skip` | — | `settings` | `settings` (now includes `queueLocked`) |
| `owner.lock` | `locked` | | |

The `snapshot` message also includes `chat` (last 50), `reactions` (for the current play) and `skip`.

## Server

- **`worker/room-logic.ts`** (pure, tested):
  - `RoomState` gains `skipVotes`. `RoomSettings` gains `queueLocked`. Older saved state is upgraded on load.
  - New functions: `voteSkip`, `unvoteSkip`, `reconcileSkip` (when presence changes), `ownerSkip`, `setLock`. `addTrack` respects the lock.
  - Starting a track clears skip votes.
- **`worker/room-do.ts`**: new `chat` and `reactions` tables, the message handlers, per-connection rate limits, a presence-change hook for skip votes, and `ended_reason = "skipped"` for skips.

## Client

- **Store**: chat, current-play reactions, skip state, lock setting.
- **`NowPlaying`**: a reaction bar (emoji buttons, with emoji floating up when anyone reacts, and small markers on the progress bar for this play), plus a **Skip · 1/2** vote button. The owner also gets **Skip now**.
- **`Chat`**: a new card that scrolls to the newest message and has an input box. It goes under People in the sidebar, and below the queue on mobile.
- **Queue**: an owner-only **Lock queue** toggle. When the queue is locked and you aren't the owner, the search box is replaced by "Queue locked by the owner".

## Tests

- **`room-logic.test.ts`**: the skip threshold table, withdrawing a vote, someone leaving pushing the count over, votes resetting on track change, owner skip, lock permissions, and loading older state.
- **`room-do.test.ts`**:
  - chat reaches everyone, shows up in the snapshot, and is trimmed to 200;
  - reactions are stamped with the room's offset, rejected when idle, and rate-limited;
  - two people voting skips;
  - someone leaving triggers a skip;
  - owner skip and lock.

## Verification

`npm test` and `npm run typecheck` pass. Then, locally with two profiles:
1. Chat back and forth.
2. Send reactions: they float up for both people and leave markers on the progress bar.
3. Both people vote to skip and the track advances. With 3 people, 2 votes are enough.
4. The owner locks the queue and the other person can't add.
5. The owner's Skip now works.
6. Deploy and repeat on workers.dev.
