import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { useDismiss } from "../lib/useDismiss";
import { COUNT_MAX, COUNT_MIN, PALETTES, PRESET_IDS, type ColorMode } from "../lib/visualizer/settings";
import { useVisualizer, useVisualizerSupport } from "../lib/visualizer/store";
import { EqualizerIcon } from "./icons/EqualizerIcon";
import { Segmented } from "./ui/Segmented";
import { Slider } from "./ui/Slider";
import { Switch } from "./ui/Switch";

/** Matches --pill-h in base.css. */
const BADGE = 38;
const PANEL_W = 320;
/** Narrow screens: the panel becomes a sheet, full width minus the page padding. */
const NARROW = 520;
const PAGE_PAD = 16;

/**
 * The equalizer badge in the header, and the visualizer's control panel. Opening, the panel drops out of the badge
 * and spreads to full size, joined by a liquid neck: the same goo trick as the account menu (goo-menu filter).
 * Changes go straight to the visualizer store, so the background updates live while you tune it.
 */
export function VisualizerMenu() {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const fadeRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrollFades(fadeRef, scrollRef);
  const panelId = useId();
  const titleId = useId();
  const dismiss = useDismiss(open, () => setOpen(false), triggerRef);
  const s = useVisualizer();
  const supported = useVisualizerSupport((v) => v.supported);

  // The goo shapes are sized by CSS variables: where the panel sits relative to the badge, and how big it is.
  useLayoutEffect(() => {
    const root = dismiss.ref.current;
    const panel = panelRef.current;
    if (!root || !panel) return;
    const place = () => {
      const narrow = innerWidth <= NARROW;
      const w = narrow ? innerWidth - PAGE_PAD * 2 : PANEL_W;
      const x = narrow ? PAGE_PAD - root.getBoundingClientRect().left : BADGE - w;
      root.style.setProperty("--panel-x", `${x}px`);
      root.style.setProperty("--panel-w", `${w}px`);
      root.style.setProperty("--panel-h", `${panel.offsetHeight}px`);
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(panel);
    addEventListener("resize", place);
    return () => {
      ro.disconnect();
      removeEventListener("resize", place);
    };
  }, [dismiss.ref, open]);

  // Opening moves focus into the panel, so keyboard users land on its first control.
  useEffect(() => {
    if (open) panelRef.current?.querySelector<HTMLElement>("button, input")?.focus({ preventScroll: true });
  }, [open]);

  const live = s.enabled && supported;

  return (
    <div {...dismiss} className={`viz-menu ${open ? "is-open" : ""}`}>
      <span className="viz-menu-blob" aria-hidden />
      <button
        ref={triggerRef}
        type="button"
        className="viz-trigger"
        aria-label="Visualizer"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
      >
        <EqualizerIcon live={live} />
      </button>

      <div ref={panelRef} id={panelId} className="viz-panel" role="dialog" aria-labelledby={titleId}>
        <div className="viz-panel-head">
          <h2 id={titleId} className="viz-title">
            Visualizer
          </h2>
          <Switch label="Visualizer on" checked={s.enabled} disabled={!supported} onChange={(enabled) => s.update({ enabled })} />
        </div>
        {!supported && <p className="muted small viz-note">This device can't run the visualizer (it needs WebGL2).</p>}

        {/* Only this part scrolls, inset from the card's rounded corners so the scrollbar stays inside them.
            The wrap draws a soft fade at whichever edge has more to scroll to. */}
        <div ref={fadeRef} className="viz-scroll-wrap">
          <div ref={scrollRef} className="viz-scroll">
            <fieldset className="viz-body" disabled={!live}>
              <section className="viz-section">
                <div className="viz-section-head">
                  <span className="viz-label">Presets</span>
                  <button type="button" className="viz-link" onClick={s.reset}>
                    Reset
                  </button>
                </div>
                <div className="viz-chips">
                  {PRESET_IDS.map((id) => (
                    <button key={id} type="button" className={`viz-chip ${s.preset === id ? "is-on" : ""}`} aria-pressed={s.preset === id} onClick={() => s.applyPreset(id)}>
                      <Dots colors={PALETTES[id].colors} />
                      {PALETTES[id].label}
                    </button>
                  ))}
                  {s.preset === "custom" && <span className="viz-chip is-on is-static">Custom</span>}
                </div>
              </section>

              <section className="viz-section">
                <span className="viz-label">Color</span>
                <Segmented<ColorMode>
                  label="Color source"
                  value={s.colorMode}
                  onChange={(colorMode) => s.update({ colorMode })}
                  options={[
                    { value: "palette", label: "Palette" },
                    { value: "album", label: "Album" },
                    { value: "custom", label: "Custom" },
                  ]}
                />
                {s.colorMode === "palette" && (
                  <div className="viz-swatches">
                    {PRESET_IDS.map((id) => (
                      <button
                        key={id}
                        type="button"
                        className={`viz-swatch ${s.palette === id ? "is-on" : ""}`}
                        aria-pressed={s.palette === id}
                        aria-label={`${PALETTES[id].label} palette`}
                        title={PALETTES[id].label}
                        style={{ "--a": PALETTES[id].colors[0], "--b": PALETTES[id].colors[1] } as CSSProperties}
                        onClick={() => s.update({ palette: id })}
                      />
                    ))}
                  </div>
                )}
                {s.colorMode === "custom" && (
                  <div className="viz-swatches">
                    {([0, 1] as const).map((i) => (
                      <label key={i} className="viz-color">
                        <input
                          type="color"
                          value={s.custom[i]}
                          onChange={(e) => s.update({ custom: i === 0 ? [e.target.value, s.custom[1]] : [s.custom[0], e.target.value] })}
                        />
                        <span>Color {i + 1}</span>
                      </label>
                    ))}
                  </div>
                )}
                {s.colorMode === "album" && <p className="muted small viz-note">Uses the room's album art; falls back to your palette elsewhere.</p>}
              </section>

              <section className="viz-section">
                <span className="viz-label">Motion</span>
                <Slider label="Speed" value={s.speed} onChange={(speed) => s.update({ speed })} />
                <Slider label="Blobs" value={s.count} min={COUNT_MIN} max={COUNT_MAX} step={1} format={String} onChange={(count) => s.update({ count })} />
                <Slider label="Size" value={s.size} onChange={(size) => s.update({ size })} />
              </section>

              <section className="viz-section">
                <span className="viz-label">Look</span>
                <Slider label="Intensity" value={s.intensity} onChange={(intensity) => s.update({ intensity })} />
                <Slider label="Gooeyness" value={s.gooeyness} onChange={(gooeyness) => s.update({ gooeyness })} />
                <Slider label="Softness" value={s.softness} onChange={(softness) => s.update({ softness })} />
              </section>

              <label className="viz-row">
                <span>Blobs follow your cursor or tap</span>
                <Switch label="Blobs follow your cursor or tap" checked={s.interactive} onChange={(interactive) => s.update({ interactive })} />
              </label>
            </fieldset>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Marks `wrap` with data-fade-top / data-fade-bottom while `scroller` has more to scroll in that direction, and sets
 * --sbw to the scrollbar's width so the fades stop short of it. Written straight to the DOM: scrolling never re-renders.
 */
function useScrollFades(wrapRef: RefObject<HTMLElement | null>, scrollerRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const wrap = wrapRef.current;
    const el = scrollerRef.current;
    if (!wrap || !el) return;
    const update = () => {
      wrap.toggleAttribute("data-fade-top", el.scrollTop > 1);
      wrap.toggleAttribute("data-fade-bottom", el.scrollTop + el.clientHeight < el.scrollHeight - 1);
      wrap.style.setProperty("--sbw", `${el.offsetWidth - el.clientWidth}px`);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    // The panel's height (window size) and the content's (switching color modes) both change what can scroll.
    const ro = new ResizeObserver(update);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", update);
      ro.disconnect();
    };
  }, [wrapRef, scrollerRef]);
}

function Dots({ colors }: { colors: readonly [string, string] }) {
  return (
    <span className="viz-dots" aria-hidden>
      <span style={{ background: colors[0] }} />
      <span style={{ background: colors[1] }} />
    </span>
  );
}
