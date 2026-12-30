// Cosine-based palettes (IQ's "palettes" article).
//
//   color(t) = a + b · cos(2π · (c · t + d))
//
// Each palette is 4 vec3s = 12 floats. Same rhythm everywhere, but by
// tweaking the four vectors you get an unreasonable amount of distinct,
// good-looking colour ramps. We use these to drive the biome ramp
// instead of hand-picked hex constants — the biome edges are still
// thresholds in normalised height [0, 1], but the colour at each edge
// is now `palette(edge)` rather than `0xRRGGBB`.
//
// To produce all-positive colours, choose `b ≤ a` and `b ≤ 1 - a` for
// each channel; otherwise clamp on output.

export interface CosinePalette {
  /** Bias (channel midpoint). */
  a: [number, number, number];
  /** Amplitude. */
  b: [number, number, number];
  /** Frequency (number of cosine cycles across t ∈ [0, 1]). */
  c: [number, number, number];
  /** Phase offset (per channel). */
  d: [number, number, number];
}

/** Sample a cosine palette at `t ∈ [0, 1]`. Output clamped to [0, 1]³. */
export function palette(t: number, p: CosinePalette): [number, number, number] {
  const TAU = Math.PI * 2;
  const r = p.a[0] + p.b[0] * Math.cos(TAU * (p.c[0] * t + p.d[0]));
  const g = p.a[1] + p.b[1] * Math.cos(TAU * (p.c[1] * t + p.d[1]));
  const b = p.a[2] + p.b[2] * Math.cos(TAU * (p.c[2] * t + p.d[2]));
  return [
    Math.max(0, Math.min(1, r)),
    Math.max(0, Math.min(1, g)),
    Math.max(0, Math.min(1, b)),
  ];
}

/** Sample as 0xRRGGBB integer (handy for THREE.Color and hex consumers). */
export function paletteHex(t: number, p: CosinePalette): number {
  const [r, g, b] = palette(t, p);
  return ((Math.round(r * 255) & 0xff) << 16)
       | ((Math.round(g * 255) & 0xff) << 8)
       | ((Math.round(b * 255) & 0xff));
}

// ---- named presets ------------------------------------------------------
//
// Picked for biome-friendly hue progressions. The 4-vector for each is
// chosen so that t=0 is the "cold/water" end and t=1 is the "warm/dry"
// end — line up with biome-ramp height thresholds and they Just Work.

/** IQ classic — full hue rainbow, balanced brightness. Cold → warm. */
export const PALETTE_RAINBOW: CosinePalette = {
  a: [0.5, 0.5, 0.5],
  b: [0.5, 0.5, 0.5],
  c: [1.0, 1.0, 1.0],
  d: [0.00, 0.33, 0.67],
};

/** Earth tones — water, sand, grass, forest, rock, snow in one palette. */
export const PALETTE_EARTH: CosinePalette = {
  a: [0.5, 0.5, 0.5],
  b: [0.5, 0.5, 0.5],
  c: [1.0, 0.7, 0.4],
  d: [0.00, 0.15, 0.20],
};

/** Alpine — cool blues to crisp white at the top, low-saturation greens. */
export const PALETTE_ALPINE: CosinePalette = {
  a: [0.5, 0.55, 0.6],
  b: [0.4, 0.4, 0.4],
  c: [1.0, 1.0, 0.5],
  d: [0.80, 0.90, 0.30],
};

/** Desert — warm sand → dusk red → deep night sky. */
export const PALETTE_DESERT: CosinePalette = {
  a: [0.65, 0.50, 0.35],
  b: [0.30, 0.25, 0.20],
  c: [1.0, 1.0, 1.0],
  d: [0.00, 0.10, 0.25],
};

/** Jungle — saturated greens with muddy reds at low altitude. */
export const PALETTE_JUNGLE: CosinePalette = {
  a: [0.45, 0.55, 0.40],
  b: [0.25, 0.35, 0.20],
  c: [1.0, 0.7, 1.0],
  d: [0.30, 0.20, 0.20],
};

/** Sunset — oranges through pinks to twilight purple. */
export const PALETTE_SUNSET: CosinePalette = {
  a: [0.60, 0.45, 0.55],
  b: [0.40, 0.35, 0.45],
  c: [1.0, 1.0, 1.0],
  d: [0.30, 0.20, 0.50],
};

export const PALETTES = {
  rainbow: PALETTE_RAINBOW,
  earth:   PALETTE_EARTH,
  alpine:  PALETTE_ALPINE,
  desert:  PALETTE_DESERT,
  jungle:  PALETTE_JUNGLE,
  sunset:  PALETTE_SUNSET,
} as const;

export type PaletteName = keyof typeof PALETTES;

// ---- biome → t mapping --------------------------------------------------
//
// For the simple 6-biome enum (Water=0..Snow=5) we sample the palette
// at evenly-spaced t values. Caller can override by passing their own
// `tAt` lookup if a non-uniform mapping looks better for their content.

/**
 * Build a 6-entry hex palette from a CosinePalette by sampling at
 * t ∈ {0, 0.2, 0.4, 0.6, 0.8, 1.0}. Drop-in replacement for
 * DEFAULT_BIOME_COLORS.
 */
export function biomeColorsFromPalette(
  p: CosinePalette,
  tValues: [number, number, number, number, number, number] = [0.05, 0.20, 0.40, 0.55, 0.80, 1.00],
): [number, number, number, number, number, number] {
  return [
    paletteHex(tValues[0], p),
    paletteHex(tValues[1], p),
    paletteHex(tValues[2], p),
    paletteHex(tValues[3], p),
    paletteHex(tValues[4], p),
    paletteHex(tValues[5], p),
  ];
}
