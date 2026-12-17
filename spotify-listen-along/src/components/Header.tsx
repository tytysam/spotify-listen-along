import { Link, useLocation } from "react-router";
import { useSession } from "../App";
import { loginUrl } from "../lib/api";
import { UserMenu } from "./UserMenu";
import { VisualizerMenu } from "./VisualizerMenu";

export function Header() {
  const { user } = useSession();
  const { pathname } = useLocation();
  return (
    <header className="header">
      <Link to="/" viewTransition={pathname !== "/"} className="wordmark" aria-label="Listen Along home">
        <img src="/images/listen-along-wordmark-dark.svg" alt="Listen Along" height={48} />
      </Link>
      <div className="header-right">
        <VisualizerMenu />
        {user === null && (
          <a className="btn btn-spotify" href={loginUrl()}>
            Log in with Spotify
          </a>
        )}
        {user && <UserMenu user={user} />}
      </div>
    </header>
  );
}
