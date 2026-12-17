/**
 * The site's "goo" SVG filters, rendered once in the app shell and used from CSS as filter: url(#goo-…).
 * Each blurs its element's shapes together, then sharpens the alpha back up, so shapes that come close melt into
 * one another, joined by a liquid neck. Larger stdDeviation = a thicker, gooier neck that holds on for longer.
 */
export function GooFilters() {
  return (
    <svg className="goo-filters" aria-hidden focusable="false">
      {/* User menu: the pill and the droplet that falls out of it. */}
      <filter id="goo-menu" x="-25%" y="-25%" width="150%" height="150%" colorInterpolationFilters="sRGB">
        <feGaussianBlur in="SourceGraphic" stdDeviation="6" result="blur" />
        <feColorMatrix in="blur" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -8" result="goo" />
        <feComposite in="SourceGraphic" in2="goo" operator="atop" />
      </filter>
      {/* Segmented controls: the selection pill and the liquid it leaves behind. Smaller shapes, so a tighter blur. */}
      <filter id="goo-seg" x="-10%" y="-50%" width="120%" height="200%" colorInterpolationFilters="sRGB">
        <feGaussianBlur in="SourceGraphic" stdDeviation="4" result="blur" />
        <feColorMatrix in="blur" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 16 -6" result="goo" />
        <feComposite in="SourceGraphic" in2="goo" operator="atop" />
      </filter>
    </svg>
  );
}
