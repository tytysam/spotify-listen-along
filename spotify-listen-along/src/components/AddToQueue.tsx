import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { ClientMsg } from "../../shared/protocol";
import type { Track } from "../../shared/types";
import { useSession } from "../App";
import { LockIcon } from "./icons/LockIcon";
import { getTrack, parseTrackRef, searchTracks } from "../lib/spotify";
import { useRoom } from "../store";

export function AddToQueue({ send }: { send: (msg: ClientMsg) => boolean }) {
  const { user } = useSession();
  const locked = useRoom((s) => !!s.settings?.queueLocked && s.settings.ownerId !== user?.id);
  if (locked) {
    return (
      <section className="add-to-queue">
        <p className="locked-note">
          <LockIcon size={16} /> Queue locked by the owner. You can still vote on what's up next.
        </p>
      </section>
    );
  }
  return <Search send={send} />;
}

function Search({ send }: { send: (msg: ClientMsg) => boolean }) {
  const [text, setText] = useState("");
  const [results, setResults] = useState<Track[]>([]);
  const [focus, setFocus] = useState(-1);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Debounced search. Links and URIs are handled on Enter instead.
  useEffect(() => {
    const q = text.trim();
    if (!q || parseTrackRef(q)) {
      setResults([]);
      return;
    }
    const t = setTimeout(async () => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      try {
        const tracks = await searchTracks(q, ac.signal);
        if (!ac.signal.aborted) {
          setResults(tracks);
          setFocus(-1);
          setError(null);
        }
      } catch (e) {
        if (!ac.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      }
    }, 250);
    return () => clearTimeout(t);
  }, [text]);

  const queue = (track: Track) => {
    if (!send({ type: "queue.add", track })) {
      setError("Not connected to the room. Try again in a second.");
      return;
    }
    setText("");
    setResults([]);
    setFocus(-1);
  };

  const onKeyDown = async (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setFocus((f) => Math.min(results.length - 1, f + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setFocus((f) => Math.max(-1, f - 1));
    } else if (e.key === "Escape") {
      setResults([]);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const picked = results[focus === -1 ? 0 : focus];
      const ref = parseTrackRef(text);
      if (ref) {
        try {
          queue(await getTrack(ref));
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } else if (picked) {
        queue(picked);
      }
    }
  };

  return (
    <section className="add-to-queue">
      <input
        className="input input-search"
        placeholder="Search for a song, or paste a Spotify link"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        aria-label="Search for a song"
        aria-autocomplete="list"
        aria-controls="search-results"
      />
      {error && <p className="small banner banner-error">{error}</p>}
      {results.length > 0 && (
        <ul className="search-results" id="search-results" role="listbox">
          {results.map((t, i) => (
            <li
              key={t.id}
              role="option"
              aria-selected={i === focus}
              className={`search-result ${i === focus ? "is-focused" : ""}`}
              onMouseEnter={() => setFocus(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                queue(t);
              }}
            >
              {t.albumArt ? <img src={t.albumArt} alt="" /> : <span className="search-art" />}
              <span className="queue-text">
                <span className="queue-track">{t.name}</span>
                <span className="queue-artists muted">{t.artists.join(", ")}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
