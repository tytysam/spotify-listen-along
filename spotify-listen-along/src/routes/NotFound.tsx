import { Link } from "react-router";

export function NotFound({ what = "page" }: { what?: string }) {
  return (
    <section className="empty-state">
      <h1 className="section-title">Nothing here</h1>
      <p className="muted">That {what} doesn't exist (or the link is mistyped).</p>
      <Link to="/" viewTransition className="btn">
        Back home
      </Link>
    </section>
  );
}
