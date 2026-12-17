// Visualizer settings: the shape, presets and the pure helpers around them (no DOM, no store), so they can be unit-tested.

/** In display order; the first is the default. */
export const PRESET_IDS = ["ember", "cream", "lava", "ocean", "calm"] as const;
export type PresetId = (typeof PRESET_IDS)[number];
/** Palettes share ids with presets: each preset uses its own palette. */
export type PaletteId = PresetId;
export const COLOR_MODES = ["palette", "album", "custom"] as const;
export type ColorMode = (typeof COLOR_MODES)[number];

export interface VisualizerSettings {
  enabled: boolean;
  /** The preset these settings came from, or "custom" once any of its fields is changed. */
  preset: PresetId | "custom";
  /** 0..1 */
  speed: number;
  /** Number of blobs, COUNT_MIN..COUNT_MAX. */
  count: number;
  /** 0..1 */
  size: number;
  /** 0..1: how strongly the lamp shows through. */
  intensity: number;
  /** 0..1: how readily blobs merge. */
  gooeyness: number;
  /** 0..1: how soft the blobs' edges are. */
  softness: number;
  colorMode: ColorMode;
  palette: PaletteId;
  /** Two hex colors, for colorMode "custom". */
  custom: [string, string];
  /** Blobs drift toward the cursor, or toward a tap. */
  interactive: boolean;
}

export const COUNT_MIN = 3;
export const COUNT_MAX = 12;

export const PALETTES: Record<PaletteId, { label: string; colors: [string, string] }> = {
  ember: { label: "Ember", colors: ["#d6336c", "#ff8a3d"] },
  cream: { label: "Cream", colors: ["#f6a800", "#ffd27a"] },
  lava: { label: "Lava", colors: ["#ff4d2e", "#ffb000"] },
  ocean: { label: "Ocean", colors: ["#2a8cff", "#3fd8c4"] },
  calm: { label: "Calm", colors: ["#8fbfa8", "#b9a7e8"] },
};

/** The fields a preset sets. Changing any of them makes the settings "custom". */
type PresetFields = Pick<VisualizerSettings, "speed" | "count" | "size" | "intensity" | "gooeyness" | "softness" | "colorMode" | "palette">;
const PRESET_KEYS = ["speed", "count", "size", "intensity", "gooeyness", "softness", "colorMode", "palette"] as const;

export const PRESETS: Record<PresetId, PresetFields> = {
  // The default: lots of small, quick, crisp blobs in pink and orange.
  ember: { speed: 0.6, count: 10, size: 0.35, intensity: 0.55, gooeyness: 0.4, softness: 0.2, colorMode: "palette", palette: "ember" },
  // Slow, soft and faint, in the site's own amber.
  cream: { speed: 0.22, count: 6, size: 0.5, intensity: 0.32, gooeyness: 0.55, softness: 0.55, colorMode: "palette", palette: "cream" },
  lava: { speed: 0.45, count: 7, size: 0.65, intensity: 0.6, gooeyness: 0.75, softness: 0.25, colorMode: "palette", palette: "lava" },
  ocean: { speed: 0.3, count: 8, size: 0.5, intensity: 0.45, gooeyness: 0.55, softness: 0.65, colorMode: "palette", palette: "ocean" },
  calm: { speed: 0.1, count: 4, size: 0.75, intensity: 0.3, gooeyness: 0.65, softness: 0.85, colorMode: "palette", palette: "calm" },
};

export const DEFAULT_SETTINGS: VisualizerSettings = {
  enabled: true,
  preset: "ember",
  ...PRESETS.ember,
  custom: ["#f6a800", "#2a8cff"],
  interactive: true,
};

export function applyPreset(s: VisualizerSettings, id: PresetId): VisualizerSettings {
  return { ...s, ...PRESETS[id], preset: id };
}

/** Applies a change from the panel. Touching a preset's fields (or the custom colors) makes the settings "custom". */
export function tweak(s: VisualizerSettings, patch: Partial<VisualizerSettings>): VisualizerSettings {
  const next = { ...s, ...patch };
  const touched = PRESET_KEYS.some((k) => k in patch && patch[k] !== s[k]) || ("custom" in patch && s.colorMode === "custom");
  return touched ? { ...next, preset: "custom" } : next;
}

/** Turns whatever was stored (possibly old, partial or garbage) into valid settings, filling gaps with the defaults. */
export function sanitize(raw: unknown): VisualizerSettings {
  const d = DEFAULT_SETTINGS;
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const unit = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? clamp(v, 0, 1) : fallback);
  const oneOf = <T extends string>(v: unknown, options: readonly T[], fallback: T): T => (options.includes(v as T) ? (v as T) : fallback);
  const hex = (v: unknown, fallback: string) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : fallback);
  const custom = Array.isArray(r.custom) ? r.custom : [];
  return {
    enabled: typeof r.enabled === "boolean" ? r.enabled : d.enabled,
    preset: oneOf(r.preset, [...PRESET_IDS, "custom"] as const, d.preset),
    speed: unit(r.speed, d.speed),
    count: typeof r.count === "number" && Number.isFinite(r.count) ? Math.round(clamp(r.count, COUNT_MIN, COUNT_MAX)) : d.count,
    size: unit(r.size, d.size),
    intensity: unit(r.intensity, d.intensity),
    gooeyness: unit(r.gooeyness, d.gooeyness),
    softness: unit(r.softness, d.softness),
    colorMode: oneOf(r.colorMode, COLOR_MODES, d.colorMode),
    palette: oneOf(r.palette, PRESET_IDS, d.palette),
    custom: [hex(custom[0], d.custom[0]), hex(custom[1], d.custom[1])],
    interactive: typeof r.interactive === "boolean" ? r.interactive : d.interactive,
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
