import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

/**
 * A radio group whose selection is a liquid pill: when it moves, the leading edge races ahead and the
 * trailing edge follows, so it stretches like a droplet and then settles with a spring. Some liquid stays
 * behind in the old spot (the tail) and is drawn along after it as a thinning strand; the goo-seg filter
 * (ui/GooFilters.tsx) melts the two together.
 *
 * The tail is a bridge with two edges. Its front edge runs on exactly the pill's trailing-edge timing and starts and
 * ends inside the pill, so the two overlap the whole way and stay joined over any distance. Its back edge starts
 * at the old spot and drains in behind, slowly and then faster, until it disappears into the pill.
 */
/** --ease-spring-soft: a softer spring than --ease-spring (about 40% less overshoot), so it settles with less wiggle. */
const SPRING_SOFT = "cubic-bezier(0.34, 1.34, 0.64, 1)";
/** The pill's leading edge. */
const LEAD = { duration: 260, delay: 0, easing: SPRING_SOFT };
/** The pill's trailing edge, and the tail's front edge: they must match, or the strand can come away from the pill. */
const TRAIL = { duration: 460, delay: 70, easing: SPRING_SOFT };
/** The tail's back edge and thinning: holds for a beat, then accelerates into the pill. Ends after TRAIL does. */
const DRAIN = { duration: 475, delay: 70, easing: "cubic-bezier(0.55, 0, 0.75, 0.3)" };
/** How far the tail's front edge sits inside the pill, so the goo blends the joint. */
const TAIL_OVERLAP = 12;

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
  const tailRef = useRef<HTMLSpanElement>(null);
  /** Direction of the last move (+1 right, -1 left); 0 until the first change, so the first paint doesn't animate. */
  const [dir, setDir] = useState<-1 | 0 | 1>(0);

  // Remember which way it's travelling, for the stretch, and draw the tail from the old spot to the new one.
  useLayoutEffect(() => {
    const prev = prevIndex.current;
    prevIndex.current = index;
    if (prev === null || prev === index) return;
    const d = index > prev ? 1 : -1;
    setDir(d);

    const root = rootRef.current;
    const tail = tailRef.current;
    const from = btnRefs.current[prev];
    const to = btnRefs.current[index];
    if (!root || !tail || !from || !to || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    tail.getAnimations().forEach((a) => a.cancel());

    // Everything as x positions from the root's left edge; `right` is converted at the end.
    const w = root.clientWidth;
    const old = { l: from.offsetLeft, r: from.offsetLeft + from.offsetWidth };
    const next = { l: to.offsetLeft, r: to.offsetLeft + to.offsetWidth };
    // Moving right, the back edge is the tail's left and the front edge its right; moving left, the reverse.
    const backFrom = d > 0 ? old.l : old.r;
    const backTo = d > 0 ? next.l : next.r; // the pill's trailing edge, where the strand ends up
    const frontFrom = d > 0 ? old.r : old.l;
    const frontTo = backTo + d * TAIL_OVERLAP; // just inside the pill
    const [backProp, frontProp] = d > 0 ? (["left", "right"] as const) : (["right", "left"] as const);
    const css = (prop: "left" | "right", x: number) => `${prop === "left" ? x : w - x}px`;

    tail.style.display = "block";
    tail.animate({ [frontProp]: [css(frontProp, frontFrom), css(frontProp, frontTo)] }, { ...TRAIL, fill: "both" });
    tail.animate({ [backProp]: [css(backProp, backFrom), css(backProp, backTo)] }, { ...DRAIN, fill: "both" });
    tail
      .animate({ transform: ["scaleY(1)", "scaleY(0.5)", "scaleY(0.3)"], offset: [0, 0.35, 1] }, { ...DRAIN, fill: "both" })
      .finished.then(() => {
        tail.style.display = "none";
        tail.getAnimations().forEach((a) => a.cancel());
      })
      .catch(() => {}); // cancelled by a newer move
  }, [index]);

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

  const onKeyDown = (e: KeyboardEvent) => {
    const delta = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    const to = e.key === "Home" ? 0 : e.key === "End" ? options.length - 1 : delta ? (index + delta + options.length) % options.length : -1;
    if (to < 0) return;
    e.preventDefault();
    onChange(options[to]!.value);
    btnRefs.current[to]?.focus();
  };

  // Leading edge fast, trailing edge slow (and a beat late): the stretch.
  const fast = `${LEAD.duration}ms ${LEAD.easing}`;
  const slow = `${TRAIL.duration}ms ${TRAIL.easing} ${TRAIL.delay}ms`;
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
      <span className="seg-goo" aria-hidden>
        <span ref={tailRef} className="seg-tail" />
        {pill && <span className="seg-pill" style={{ left: pill.left, right: pill.right, transition }} />}
      </span>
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
