import { useEffect, useRef, type FocusEvent, type KeyboardEvent, type RefObject } from "react";

/**
 * Closing behaviour for the header's pop-out menus: a pointerdown outside, Escape (focus goes back to the trigger),
 * or focus moving to something outside. Spread the returned props on the menu's root element.
 *
 * Blur only closes when focus lands on another element: opening a native picker (an <input type="color">) blurs
 * with no related target, and that shouldn't close the menu.
 */
export function useDismiss(open: boolean, close: () => void, triggerRef: RefObject<HTMLElement | null>) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) closeRef.current();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  return {
    ref,
    onBlur: (e: FocusEvent) => {
      const to = e.relatedTarget as Node | null;
      if (to && !ref.current?.contains(to)) close();
    },
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === "Escape" && open) {
        close();
        triggerRef.current?.focus();
      }
    },
  };
}
