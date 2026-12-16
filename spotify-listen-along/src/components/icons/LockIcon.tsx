/** Outline padlock matching the app's other stroke icons. `open` swings the shackle up and off to the left. */
export function LockIcon({ open = false, size = 14 }: { open?: boolean; size?: number }) {
  return (
    <svg
      className="icon-lock"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="4.5" y="10.5" width="15" height="10" rx="2.5" />
      <path d={open ? "M8 10.5V7.5a4 4 0 0 1 7.6-1.8" : "M8 10.5V7.5a4 4 0 0 1 8 0v3"} />
      <path d="M12 14.6v2" />
    </svg>
  );
}
