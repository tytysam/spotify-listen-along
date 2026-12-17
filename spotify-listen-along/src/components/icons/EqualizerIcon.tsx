/** Three rounded bars. They bob (CSS, .eq.is-live) while the visualizer is on, and rest when it's off. */
export function EqualizerIcon({ live }: { live: boolean }) {
  return (
    <span className={`eq ${live ? "is-live" : ""}`} aria-hidden>
      <span className="eq-bar" />
      <span className="eq-bar" />
      <span className="eq-bar" />
    </span>
  );
}
