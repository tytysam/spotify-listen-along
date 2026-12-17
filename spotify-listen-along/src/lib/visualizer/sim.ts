// Blob motion for the lava lamp: pure functions of a "sim clock" (no DOM, no GL), so they can be unit-tested.
// Positions are 0..1 across the viewport (y down); radii are fractions of the viewport's shorter side.

export interface BlobSeed {
  /** Home column, 0..1. */
  x0: number;
  /** Sideways sway, as a fraction of the width. */
  swayX: number;
  /** Rise-and-fall amplitude around the middle. */
  riseY: number;
  freqX: number;
  freqY: number;
  phaseX: number;
  phaseY: number;
  /** Radius multiplier, so blobs differ in size. */
  rMul: number;
  /** 0..1: where this blob sits between the lamp's two colors. */
  tone: number;
}

export interface Blob {
  x: number;
  y: number;
  r: number;
  tone: number;
}

export interface Pull {
  x: number;
  y: number;
  /** 0..1 */
  strength: number;
}

/** Enough seeds for the largest count; a smaller count uses the first n, so changing it never reshuffles the rest. */
export function seedBlobs(n: number, seed = 0x1a7a): BlobSeed[] {
  const rand = mulberry32(seed);
  return Array.from({ length: n }, (_, i) => ({
    // Spread home columns evenly, then jitter, so blobs don't bunch up.
    x0: 0.1 + (0.8 * (i + 0.5 + (rand() - 0.5) * 0.6)) / n,
    swayX: 0.03 + rand() * 0.06,
    riseY: 0.3 + rand() * 0.15,
    freqX: 0.5 + rand() * 0.7,
    freqY: 0.35 + rand() * 0.5,
    phaseX: rand() * Math.PI * 2,
    phaseY: rand() * Math.PI * 2,
    rMul: 0.7 + rand() * 0.6,
    tone: rand(),
  }));
}

/** Advances the sim clock. Speed 0 freezes it; at 1 a blob rises and falls in roughly 4–10s. */
export function advance(clock: number, dtSeconds: number, speed: number): number {
  return clock + Math.min(dtSeconds, 0.1) * (speed * speed * 1.4 + speed * 0.2);
}

/** Blob positions at a given sim clock. `seeds` must be in order (first `count` are used). */
export function blobsAt(seeds: readonly BlobSeed[], clock: number, count: number, size: number, pull?: Pull): Blob[] {
  const baseR = 0.07 + size * 0.13;
  return seeds.slice(0, count).map((s) => {
    let x = s.x0 + s.swayX * Math.sin(clock * s.freqX + s.phaseX);
    let y = 0.5 + s.riseY * Math.sin(clock * s.freqY + s.phaseY);
    if (pull && pull.strength > 0) {
      // Pulled toward the pointer, strongest nearby; never more than a third of the way there.
      const dx = pull.x - x;
      const dy = pull.y - y;
      const k = Math.min(1, pull.strength) * 0.33 * Math.exp(-(dx * dx + dy * dy) / 0.12);
      x += dx * k;
      y += dy * k;
    }
    return { x, y, r: baseR * s.rMul, tone: s.tone };
  });
}

/** Small, fast, seeded PRNG, so every visit gets the same layout. */
function mulberry32(a: number): () => number {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
