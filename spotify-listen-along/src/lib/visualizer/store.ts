// The visualizer's settings store: per person, saved in this browser.

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { applyPreset, DEFAULT_SETTINGS, sanitize, tweak, type PresetId, type VisualizerSettings } from "./settings";

interface VisualizerStore extends VisualizerSettings {
  update: (patch: Partial<VisualizerSettings>) => void;
  applyPreset: (id: PresetId) => void;
  reset: () => void;
}

const settingsOf = (s: VisualizerSettings): VisualizerSettings => sanitize(s);

export const useVisualizer = create<VisualizerStore>()(
  persist<VisualizerStore, [], [], VisualizerSettings>(
    (set) => ({
      ...DEFAULT_SETTINGS,
      update: (patch) => set((s) => tweak(settingsOf(s), patch)),
      applyPreset: (id) => set((s) => applyPreset(settingsOf(s), id)),
      reset: () => set({ ...DEFAULT_SETTINGS }),
    }),
    {
      name: "visualizer:v1",
      version: 1,
      partialize: settingsOf,
      // Whatever was stored is checked field by field; anything invalid falls back to the default.
      merge: (persisted, current) => ({ ...current, ...sanitize(persisted) }),
    },
  ),
);

/** False once we've found this browser can't run the visualizer (no WebGL2). */
export const useVisualizerSupport = create<{ supported: boolean }>()(() => ({ supported: true }));
