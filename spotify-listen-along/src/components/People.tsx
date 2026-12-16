import { useRoom } from "../store";
import { Avatar } from "./Avatar";

export function People() {
  const presence = useRoom((s) => s.presence);
  const ownerId = useRoom((s) => s.settings?.ownerId);
  return (
    <section className="card">
      <h2 className="card-title">In the room ({presence.length})</h2>
      <ul className="people">
        {presence.map((u) => (
          <li key={u.id} className="person">
            <Avatar user={u} size={28} />
            <span>{u.name}</span>
            {u.id === ownerId && <span className="tag">owner</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
