import { useRef } from "react";

/** A number that rolls up (or down) to its new value like an odometer. */
export function RollingNumber({ value }: { value: number }) {
  const prev = useRef(value);
  const dir = value > prev.current ? "up" : value < prev.current ? "down" : null;
  prev.current = value;
  return (
    <span className="rolling" aria-live="off">
      {/* Keyed on value, so each change mounts a fresh span that animates in. */}
      <span key={value} className={dir ? `rolling-${dir}` : undefined}>
        {value}
      </span>
    </span>
  );
}
