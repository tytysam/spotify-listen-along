import { useRef } from "react";
import type { ClientMsg } from "../../shared/protocol";
import { useFlip } from "../lib/useFlip";
import { useSession } from "../App";
import { useRoom } from "../store";
import { Avatar } from "./Avatar";
import { LockIcon } from "./icons/LockIcon";
import { RollingNumber } from "./ui/RollingNumber";

export function Queue({ send }: { send: (msg: ClientMsg) => boolean }) {
  const { user } = useSession();
  const queue = useRoom((s) => s.queue);
  const ownerId = useRoom((s) => s.settings?.ownerId);
  const locked = useRoom((s) => !!s.settings?.queueLocked);
  const isOwner = !!user && ownerId === user.id;
  const listRef = useRef<HTMLOListElement>(null);
  // Rows glide to their new spots when votes reorder the queue.
  useFlip(listRef, queue.map((q) => q.id).join(","));

  return (
    <section className="card">
      <div className="card-head">
        <h2 className="card-title">Up next</h2>
        {isOwner ? (
          <button
            className={`btn btn-sm btn-toggle ${locked ? "is-on" : ""}`}
            aria-pressed={locked}
            title={locked ? "Let everyone add tracks again" : "Only you can add tracks while locked"}
            onClick={() => send({ type: "owner.lock", locked: !locked })}
          >
            <LockIcon open={!locked} />
            {locked ? "Locked" : "Lock queue"}
          </button>
        ) : (
          locked && (
            <span className="muted small locked-badge">
              <LockIcon /> Locked
            </span>
          )
        )}
      </div>
      {queue.length === 0 ? (
        <p className="muted">The queue is empty. Search for a song above.</p>
      ) : (
        <ol className="queue" ref={listRef}>
          {queue.map((item, i) => {
            const mine = item.queuedBy.id === user?.id;
            const voted = !!user && item.voters.includes(user.id);
            const canRemove = mine || ownerId === user?.id;
            return (
              <li key={item.id} className="queue-item" data-flip-key={item.id}>
                <span className="queue-pos muted">{i + 1}</span>
                {item.track.albumArt ? <img className="queue-art" src={item.track.albumArt} alt="" /> : <span className="queue-art" />}
                <span className="queue-text">
                  <span className="queue-track">{item.track.name}</span>
                  <span className="queue-artists muted">{item.track.artists.join(", ")}</span>
                </span>
                <span className="queue-by" title={`Queued by ${item.queuedBy.name}`}>
                  <Avatar user={item.queuedBy} size={22} />
                </span>
                <span className="queue-votes">
                  {mine ? (
                    <span className="vote-count muted" title="Votes">
                      ▲ <RollingNumber value={item.voters.length} />
                    </span>
                  ) : (
                    <button
                      className={`btn btn-vote ${voted ? "is-voted" : ""}`}
                      aria-pressed={voted}
                      title={voted ? "Remove your vote" : "Vote this up"}
                      onClick={() => send({ type: voted ? "queue.unvote" : "queue.vote", id: item.id })}
                    >
                      ▲ <RollingNumber value={item.voters.length} />
                    </button>
                  )}
                </span>
                <span className="queue-remove">
                  {canRemove && (
                    <button className="btn btn-icon" title="Remove from queue" aria-label={`Remove ${item.track.name}`} onClick={() => send({ type: "queue.remove", id: item.id })}>
                      ✕
                    </button>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
