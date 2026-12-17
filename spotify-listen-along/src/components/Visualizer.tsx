import { useEffect, useRef, useState } from "react";
import { useAlbumAccent } from "../lib/album-color";
import { lampColors } from "../lib/visualizer/colors";
import { LavaRenderer } from "../lib/visualizer/renderer";
import { useVisualizer, useVisualizerSupport } from "../lib/visualizer/store";
import { useRoom } from "../store";

/**
 * The background lava lamp: one fixed canvas behind every page. Settings come from the visualizer store and are
 * applied to the renderer outside React, so dragging a slider never re-renders the page.
 */
export function Visualizer() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<LavaRenderer | null>(null);
  const enabled = useVisualizer((s) => s.enabled);
  const accent = useAlbumAccent(useRoom((s) => s.nowPlaying?.track.albumArt));
  const accentRef = useRef(accent);
  accentRef.current = accent;
  /** Bumped when the GPU drops our context (driver reset, sleep): a fresh canvas gets a fresh context. */
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!enabled || !canvas) return;
    const r = LavaRenderer.create(canvas);
    if (r === "unsupported") useVisualizerSupport.setState({ supported: false });
    if (typeof r === "string") return;
    const onLost = () => setGeneration((g) => g + 1);
    canvas.addEventListener("webglcontextlost", onLost);
    rendererRef.current = r;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");

    const apply = (first = false) => {
      const s = useVisualizer.getState();
      r.setSettings(s);
      const [a, b] = lampColors(s, accentRef.current);
      r.setColors(a, b, first);
      if (!r.running) r.drawStill();
    };
    // Runs only while the tab is visible, and not at all for people who ask for less motion (one still frame instead).
    const sync = () => {
      if (document.hidden || reduced.matches) r.stop();
      else r.start();
      if (!r.running) r.drawStill();
    };
    apply(true);
    sync();
    const unsubscribe = useVisualizer.subscribe(() => apply());
    document.addEventListener("visibilitychange", sync);
    reduced.addEventListener("change", sync);

    // Pointer: a mouse pulls blobs while it's over the page; a tap pulls them briefly.
    const toUnit = (e: PointerEvent) => ({ x: e.clientX / innerWidth, y: e.clientY / innerHeight });
    const onMove = (e: PointerEvent) => e.pointerType === "mouse" && r.setPointer(toUnit(e));
    const onDown = (e: PointerEvent) => e.pointerType !== "mouse" && r.pulse(toUnit(e).x, toUnit(e).y);
    const onLeave = (e: MouseEvent) => !e.relatedTarget && r.setPointer(null);
    addEventListener("pointermove", onMove, { passive: true });
    addEventListener("pointerdown", onDown, { passive: true });
    document.addEventListener("mouseout", onLeave);

    return () => {
      canvas.removeEventListener("webglcontextlost", onLost);
      unsubscribe();
      document.removeEventListener("visibilitychange", sync);
      reduced.removeEventListener("change", sync);
      removeEventListener("pointermove", onMove);
      removeEventListener("pointerdown", onDown);
      document.removeEventListener("mouseout", onLeave);
      r.destroy();
      rendererRef.current = null;
    };
  }, [enabled, generation]);

  // A new album color (or none, leaving a room) blends in.
  useEffect(() => {
    const r = rendererRef.current;
    if (!r) return;
    const [a, b] = lampColors(useVisualizer.getState(), accent);
    r.setColors(a, b);
    if (!r.running) r.drawStill();
  }, [accent]);

  return enabled ? <canvas key={generation} ref={canvasRef} className="visualizer" aria-hidden /> : null;
}
