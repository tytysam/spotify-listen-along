import { describe, expect, it } from "vitest";
import { albumPair, hexToRgb, lampColors, parseHsl } from "../src/lib/visualizer/colors";
import { applyPreset, COUNT_MAX, COUNT_MIN, DEFAULT_SETTINGS, PRESETS, sanitize, tweak } from "../src/lib/visualizer/settings";
import { advance, blobsAt, seedBlobs } from "../src/lib/visualizer/sim";

describe("sanitize", () => {
  it("returns the defaults for missing or junk data", () => {
    expect(sanitize(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(sanitize(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitize("nope")).toEqual(DEFAULT_SETTINGS);
    expect(sanitize({})).toEqual(DEFAULT_SETTINGS);
  });

  it("clamps numbers into range and rounds the blob count", () => {
    const s = sanitize({ speed: 4, size: -1, intensity: Number.NaN, count: 99.4 });
    expect(s.speed).toBe(1);
    expect(s.size).toBe(0);
    expect(s.intensity).toBe(DEFAULT_SETTINGS.intensity);
    expect(s.count).toBe(COUNT_MAX);
    expect(sanitize({ count: 0 }).count).toBe(COUNT_MIN);
    expect(sanitize({ count: 6.6 }).count).toBe(7);
  });

  it("drops unknown enum values, bad colors and extra fields", () => {
    const s = sanitize({ colorMode: "rainbow", palette: "neon", preset: "x", custom: ["red", "#ABCDEF"], extra: 1 });
    expect(s.colorMode).toBe(DEFAULT_SETTINGS.colorMode);
    expect(s.palette).toBe(DEFAULT_SETTINGS.palette);
    expect(s.preset).toBe(DEFAULT_SETTINGS.preset);
    expect(s.custom).toEqual([DEFAULT_SETTINGS.custom[0], "#abcdef"]);
    expect("extra" in s).toBe(false);
  });

  it("keeps valid stored values", () => {
    const stored = { ...applyPreset(DEFAULT_SETTINGS, "ocean"), enabled: false, interactive: false };
    expect(sanitize(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
  });
});

describe("presets", () => {
  it("applies a preset's whole bundle and names it", () => {
    const s = applyPreset({ ...DEFAULT_SETTINGS, speed: 0.99 }, "lava");
    expect(s).toMatchObject({ ...PRESETS.lava, preset: "lava" });
  });

  it("becomes custom when a preset field changes, but not for on/off or interaction", () => {
    const lava = applyPreset(DEFAULT_SETTINGS, "lava");
    expect(tweak(lava, { speed: 0.1 }).preset).toBe("custom");
    expect(tweak(lava, { palette: "ocean" }).preset).toBe("custom");
    expect(tweak(lava, { enabled: false }).preset).toBe("lava");
    expect(tweak(lava, { interactive: false }).preset).toBe("lava");
    expect(tweak(lava, { speed: lava.speed }).preset).toBe("lava");
  });
});

describe("colors", () => {
  it("parses album-color.ts's hsl() strings", () => {
    expect(parseHsl("hsl(210 60% 55%)")).toEqual({ h: 210, s: 0.6, l: 0.55 });
    expect(parseHsl("not a color")).toBeNull();
    expect(albumPair("hsl(0 100% 50%)")![0]).toEqual([1, 0, 0]);
  });

  it("uses the album color only in album mode, and falls back to the palette without one", () => {
    const album = { ...DEFAULT_SETTINGS, colorMode: "album" as const };
    expect(lampColors(album, "hsl(0 100% 50%)")[0]).toEqual([1, 0, 0]);
    expect(lampColors(album, null)).toEqual(lampColors(DEFAULT_SETTINGS, null));
    expect(lampColors(DEFAULT_SETTINGS, "hsl(0 100% 50%)")[0]).not.toEqual([1, 0, 0]);
    expect(lampColors({ ...DEFAULT_SETTINGS, colorMode: "custom", custom: ["#000000", "#ffffff"] }, null)).toEqual([hexToRgb("#000000"), hexToRgb("#ffffff")]);
  });
});

describe("sim", () => {
  const seeds = seedBlobs(COUNT_MAX);

  it("keeps every blob on screen over a long run", () => {
    for (let clock = 0; clock < 500; clock += 0.37) {
      for (const b of blobsAt(seeds, clock, COUNT_MAX, 1)) {
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.x).toBeLessThanOrEqual(1);
        expect(b.y).toBeGreaterThanOrEqual(0);
        expect(b.y).toBeLessThanOrEqual(1);
      }
    }
  });

  it("freezes at speed 0, and moves faster at higher speeds", () => {
    expect(advance(10, 0.016, 0)).toBe(10);
    expect(advance(0, 0.016, 1)).toBeGreaterThan(advance(0, 0.016, 0.3));
    // A long stall (e.g. a background tab) can't jump the clock.
    expect(advance(0, 30, 1)).toBe(advance(0, 0.1, 1));
  });

  it("uses the first n seeds, so changing the count doesn't move the others", () => {
    expect(blobsAt(seeds, 3, 4, 0.5)).toEqual(blobsAt(seeds, 3, 8, 0.5).slice(0, 4));
  });

  it("pulls blobs toward the pointer, but never more than a third of the way", () => {
    const free = blobsAt(seeds, 2, COUNT_MAX, 0.5);
    const pulled = blobsAt(seeds, 2, COUNT_MAX, 0.5, { x: 0.5, y: 0.5, strength: 5 });
    pulled.forEach((b, i) => {
      const before = Math.hypot(0.5 - free[i]!.x, 0.5 - free[i]!.y);
      const after = Math.hypot(0.5 - b.x, 0.5 - b.y);
      expect(after).toBeLessThanOrEqual(before);
      expect(after).toBeGreaterThanOrEqual(before * (1 - 0.33) - 1e-9);
    });
  });
});
