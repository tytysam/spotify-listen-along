import { useEffect, useId, useRef, useState } from "react";
import type { UserSummary } from "../../shared/types";
import { logout } from "../lib/api";
import { Avatar } from "./Avatar";

/**
 * The profile pill, with "Log out" tucked inside it. Hovering with a mouse (or clicking/tapping the pill, or Enter on it)
 * opens it. CSS picks the animation: the pill stretches down on desktop; on narrow screens a droplet falls out of the
 * round badge and spreads into a pill, joined to it by a liquid neck (the SVG goo filter below).
 */
export function UserMenu({ user }: { user: UserSummary }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const isMouse = (e: { nativeEvent: Event }) => (e.nativeEvent as PointerEvent).pointerType === "mouse";

  return (
    <div
      ref={ref}
      className={`user-menu ${open ? "is-open" : ""}`}
      onPointerEnter={(e) => e.pointerType === "mouse" && setOpen(true)}
      onPointerLeave={(e) => e.pointerType === "mouse" && setOpen(false)}
      onBlur={(e) => {
        if (!ref.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          setOpen(false);
          triggerRef.current?.focus();
        }
      }}
    >
      {/* The goo filter for the narrow-screen version: blur the shapes together, then sharpen the alpha back up. */}
      <svg className="user-menu-goo-defs" aria-hidden focusable="false">
        <filter id="user-menu-goo" x="-25%" y="-25%" width="150%" height="150%" colorInterpolationFilters="sRGB">
          <feGaussianBlur in="SourceGraphic" stdDeviation="6" result="blur" />
          <feColorMatrix in="blur" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -8" result="goo" />
          <feComposite in="SourceGraphic" in2="goo" operator="atop" />
        </filter>
      </svg>
      <span className="user-menu-blob" aria-hidden />
      <button
        ref={triggerRef}
        type="button"
        className="user-menu-trigger"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`${user.name}, account`}
        // A mouse already opened it on hover, so a click keeps it open; taps and keys toggle.
        onClick={(e) => setOpen((o) => (isMouse(e) ? true : !o))}
      >
        <Avatar user={user} size={30} />
        <span className="user-menu-name">{user.name}</span>
      </button>
      <div id={panelId} className="user-menu-panel">
        <button
          type="button"
          className="user-menu-logout"
          onClick={async () => {
            await logout().catch(() => {});
            location.assign("/");
          }}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" />
            <path d="M10 17l5-5-5-5" />
            <path d="M15 12H4" />
          </svg>
          Log out
        </button>
      </div>
    </div>
  );
}
