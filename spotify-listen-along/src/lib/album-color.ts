// Picks a lively accent colour from album art (Spotify's image CDN allows cross-origin reads).
// Returns null for art that's essentially greyscale, or if the image can't be read.

import { useEffect, useState } from "react";

const cache = new Map<string, Promise<string | null>>();

export function albumAccent(url: string): Promise<string | null> {
  let p = cache.get(url);
  if (!p) {
    p = compute(url).catch(() => null);
    cache.set(url, p);
  }
  return p;
}

async function compute(url: string): Promise<string | null> {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.decoding = "async";
  img.src = url;
  await img.decode();
  const size = 16;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, size, size);
  const { data } = ctx.getImageData(0, 0, size, size);

  // Average hue as a vector, weighted towards saturated mid-tones.
  let x = 0, y = 0, sat = 0, light = 0, total = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [h, s, l] = rgbToHsl(data[i]!, data[i + 1]!, data[i + 2]!);
    if (l < 0.12 || l > 0.92) continue;
    const w = s * s * (1 - Math.abs(l - 0.5) * 1.2);
    if (w <= 0) continue;
    x += Math.cos(h) * w;
    y += Math.sin(h) * w;
    sat += s * w;
    light += l * w;
    total += w;
  }
  if (total < 2) return null;
  const hue = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  const s = clamp((sat / total) * 100, 45, 85);
  const l = clamp((light / total) * 100, 52, 64);
  return `hsl(${hue.toFixed(0)} ${s.toFixed(0)}% ${l.toFixed(0)}%)`;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Hue in radians, saturation and lightness 0..1. */
function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h / 6) * Math.PI * 2, s, l];
}

/** The accent for the current art, or null until known / for greyscale art. */
export function useAlbumAccent(url: string | null | undefined): string | null {
  const [accent, setAccent] = useState<string | null>(null);
  useEffect(() => {
    if (!url) return setAccent(null);
    let cancelled = false;
    void albumAccent(url).then((c) => !cancelled && setAccent(c));
    return () => {
      cancelled = true;
    };
  }, [url]);
  return accent;
}
