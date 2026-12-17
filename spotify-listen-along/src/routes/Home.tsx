import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import type { RoomSummary } from "../../shared/types";
import { useSession } from "../App";
import { About } from "../components/About";
import { createRoom, listRooms, loginUrl } from "../lib/api";

export function Home() {
  const { user } = useSession();
  const authError = new URLSearchParams(location.search).get("auth_error");

  if (user === undefined) return <p className="muted">Loading…</p>;

  return (
    <div className="home">
      {authError && <p className="banner banner-error">Login didn't work ({authError}). Try again?</p>}
      {user ? (
        <Rooms />
      ) : (
        <section className="hero">
          <h1 className="hero-title">Private listening rooms for you and your friends.</h1>
          <p className="hero-sub">A shared queue anyone in the room can add to and vote on, played in sync on everyone's Spotify.</p>
          <a className="btn btn-spotify btn-lg" href={loginUrl("/")}>
            Log in with Spotify
          </a>
          <p className="muted small">Needs Spotify Premium. Your Spotify account must be on this app's allowlist.</p>
        </section>
      )}
      <About />
    </div>
  );
}

/** The last list we fetched, so coming back from a room renders it at once (and the page transition has it to fade in). */
let cachedRooms: RoomSummary[] | null = null;

function Rooms() {
  const navigate = useNavigate();
  const [rooms, setRooms] = useState<RoomSummary[] | null>(cachedRooms);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listRooms()
      .then((list) => {
        cachedRooms = list;
        setRooms(list);
      })
      .catch(() => setRooms((current) => current ?? []));
  }, []);

  const onCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const room = await createRoom(name.trim());
      navigate(`/r/${room.slug}`, { state: { room }, viewTransition: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <section className="rooms">
      <h1 className="section-title">Your rooms</h1>
      <form className="create-room" onSubmit={onCreate}>
        <input className="input" placeholder="Name a new room, e.g. Sunday dinner" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <button className="btn" disabled={busy || !name.trim()}>
          Create room
        </button>
      </form>
      {error && <p className="banner banner-error">{error}</p>}
      {rooms === null ? (
        <p className="muted">Loading rooms…</p>
      ) : rooms.length === 0 ? (
        <p className="muted">No rooms yet. Create one, then share its link with friends.</p>
      ) : (
        <ul className="room-list">
          {rooms.map((r) => (
            <li key={r.slug}>
              <Link to={`/r/${r.slug}`} state={{ room: r }} viewTransition className="room-link">
                <span className="room-name">{r.name}</span>
                <span className="muted small">/r/{r.slug}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
