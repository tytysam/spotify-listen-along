import { AUTO_DJ, type UserSummary } from "../../shared/types";

export function Avatar({ user, size = 28 }: { user: UserSummary; size?: number }) {
  if (user.id === AUTO_DJ.id) {
    // Auto-DJ gets a record instead of a profile picture.
    return (
      <span className="avatar avatar-dj" style={{ width: size, height: size }} title="Auto-DJ">
        <svg viewBox="0 0 24 24" width={size * 0.7} height={size * 0.7} aria-hidden fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="12" cy="12" r="9" />
          <circle cx="12" cy="12" r="2.5" />
        </svg>
      </span>
    );
  }
  return (
    <img
      className="avatar"
      src={user.image || "/images/user-icon.svg"}
      width={size}
      height={size}
      alt=""
      title={user.name}
      referrerPolicy="no-referrer"
    />
  );
}
