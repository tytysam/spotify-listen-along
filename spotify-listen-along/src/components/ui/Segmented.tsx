import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

/**
 * A radio group whose selection is a liquid pill: when it moves, the leading edge races ahead and the
 * trailing edge follows, so it stretches like a droplet and then settles with a spring.
 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  className = "",
}: {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  className?: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const prevIndex = useRef<number | null>(null);
  const index = Math.max(0, options.findIndex((o) => o.value === value));
  const [pill, setPill] = useState<{ left: number; right: number } | null>(null);
  /** Direction of the last move (+1 right, -1 left); 0 until the first change, so the first paint doesn't animate. */
  const [dir, setDir] = useState<-1 | 0 | 1>(0);

  // Position the pill behind the selected option, and keep it there if the control resizes.
  useLayoutEffect(() => {
    const measure = () => {
      const root = rootRef.current;
      const btn = btnRefs.current[index];
      if (root && btn) setPill({ left: btn.offsetLeft, right: root.clientWidth - btn.offsetLeft - btn.offsetWidth });
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (rootRef.current) ro.observe(rootRef.current);
    return () => ro.disconnect();
  }, [index, options.length]);

  // Remember which way it's travelling, for the stretch.
  useLayoutEffect(() => {
    const prev = prevIndex.current;
    if (prev !== null && prev !== index) setDir(index > prev ? 1 : -1);
    prevIndex.current = index;
  }, [index]);

  const onKeyDown = (e: KeyboardEvent) => {
    const delta = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    const to = e.key === "Home" ? 0 : e.key === "End" ? options.length - 1 : delta ? (index + delta + options.length) % options.length : -1;
    if (to < 0) return;
    e.preventDefault();
    onChange(options[to]!.value);
    btnRefs.current[to]?.focus();
  };

  // Leading edge fast, trailing edge slow (and a beat late): the stretch.
  // A softer spring than --ease-spring (about 40% less overshoot), so it settles with less wiggle.
  const fast = "260ms var(--ease-spring-soft)";
  const slow = "460ms var(--ease-spring-soft) 70ms";
  const transition = dir === 0 ? "none" : dir > 0 ? `left ${slow}, right ${fast}` : `left ${fast}, right ${slow}`;

  return (
    <div
      ref={rootRef}
      className={`segmented ${className}`}
      role="radiogroup"
      aria-label={label}
      style={{ gridTemplateColumns: `repeat(${options.length}, 1fr)` }}
      onKeyDown={onKeyDown}
    >
      {pill && <span className="seg-pill" aria-hidden style={{ left: pill.left, right: pill.right, transition }} />}
      {options.map((o, i) => (
        <button
          key={o.value}
          ref={(el) => {
            btnRefs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={i === index}
          tabIndex={i === index ? 0 : -1}
          className={`seg ${i === index ? "is-on" : ""}`}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
