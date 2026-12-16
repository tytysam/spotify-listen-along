// FLIP: when list items change place, animate each from where it was to where it is now.
// Children opt in with a data-flip-key attribute. New children fade in; nothing animates on first render.

import { useLayoutEffect, useRef, type RefObject } from "react";

const reduceMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export function useFlip(container: RefObject<HTMLElement | null>, order: string) {
  const prev = useRef<Map<string, number> | null>(null);
  useLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    const next = new Map<string, number>();
    const origin = el.getBoundingClientRect().top; // relative positions, so scrolling between renders doesn't count as movement
    const items = Array.from(el.querySelectorAll<HTMLElement>(":scope > [data-flip-key]"));
    for (const item of items) next.set(item.dataset.flipKey!, item.getBoundingClientRect().top - origin);
    const before = prev.current;
    prev.current = next;
    if (!before || reduceMotion()) return;
    for (const item of items) {
      const was = before.get(item.dataset.flipKey!);
      const now = next.get(item.dataset.flipKey!)!;
      if (was === undefined) {
        item.animate([{ opacity: 0, transform: "translateY(8px) scale(0.98)" }, { opacity: 1, transform: "none" }], { duration: 420, easing: "cubic-bezier(0.34, 1.56, 0.64, 1)" });
      } else if (Math.abs(was - now) > 1) {
        item.animate([{ transform: `translateY(${was - now}px)` }, { transform: "none" }], { duration: 560, easing: "cubic-bezier(0.34, 1.4, 0.64, 1)" });
      }
    }
  }, [container, order]);
}
