import { Link, useLocation } from "react-router";
import { useSession } from "../App";
import { loginUrl, logout } from "../lib/api";
import { Avatar } from "./Avatar";

export function Header() {
  const { user } = useSession();
  const { pathname } = useLocation();
  return (
    <header className="header">
      <Link to="/" viewTransition={pathname !== "/"} className="wordmark" aria-label="Listen Along home">
        <img src="/images/listen-along-wordmark-dark.svg" alt="Listen Along" height={48} />
      </Link>
      <div className="header-right">
        {user === null && (
          <a className="btn btn-spotify" href={loginUrl()}>
            Log in with Spotify
          </a>
        )}
        {user && (
          <>
            <span className="header-user">
              <Avatar user={user} size={30} />
              <span className="header-name">{user.name}</span>
            </span>
            <button
              className="btn btn-ghost btn-sm"
              onClick={async () => {
                await logout().catch(() => {});
                location.assign("/");
              }}
            >
              Log out
            </button>
          </>
        )}
      </div>
    </header>
  );
}
