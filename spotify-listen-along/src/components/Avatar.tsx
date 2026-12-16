import type { UserSummary } from "../../shared/types";

export function Avatar({ user, size = 28 }: { user: UserSummary; size?: number }) {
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
