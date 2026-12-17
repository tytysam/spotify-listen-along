// Color helpers for the visualizer: parse the colors we use (hex, and the hsl() strings album-color.ts produces)
// into linear 0..1 RGB for the shader, and pick the lamp's two colors for the current settings.

import { PALETTES, type VisualizerSettings } from "./settings";

export type Rgb = [number, number, number];

export function hexToRgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** h in degrees, s and l 0..1. */
export function hslToRgb(h: number, s: number, l: number): Rgb {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)];
}

/** Parses "hsl(210 60% 55%)" (album-color.ts's format), with or without commas. */
export function parseHsl(css: string): { h: number; s: number; l: number } | null {
  const m = /hsl\(\s*([\d.]+)[\s,]+([\d.]+)%[\s,]+([\d.]+)%/.exec(css);
  return m ? { h: Number(m[1]), s: Number(m[2]) / 100, l: Number(m[3]) / 100 } : null;
}

/** Two tones from one album accent: the accent itself, and a neighbour a little round the wheel and lighter. */
export function albumPair(accent: string): [Rgb, Rgb] | null {
  const c = parseHsl(accent);
  if (!c) return null;
  return [hslToRgb(c.h, c.s, c.l), hslToRgb((c.h + 32) % 360, Math.min(1, c.s + 0.05), Math.min(0.8, c.l + 0.12))];
}

/** The lamp's two colors. Album mode falls back to the chosen palette until (or unless) there's an album accent. */
export function lampColors(s: VisualizerSettings, albumAccent: string | null): [Rgb, Rgb] {
  if (s.colorMode === "album" && albumAccent) {
    const pair = albumPair(albumAccent);
    if (pair) return pair;
  }
  const [a, b] = s.colorMode === "custom" ? s.custom : PALETTES[s.palette].colors;
  return [hexToRgb(a), hexToRgb(b)];
}
