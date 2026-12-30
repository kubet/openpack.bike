// Terrace shaping — quantise elevation to N discrete steps. Useful for
// stylised "minecraft" / "step pyramid" looks, and for revealing the
// underlying noise structure. Set `levels` to the number of distinct
// elevation bands within `bandHeight`.

export interface TerracesSpec {
  enabled: boolean;
  /** How many discrete steps per `bandHeight`. */
  levels: number;
  /**
   * Each terrace is bandHeight / levels metres tall. Match this to the
   * heightScale you're using for natural-looking terraces.
   */
  bandHeight: number;
  /**
   * 0 = hard step (Math.round)
   * 1 = soft step (smooth transition between bands)
   * Anything between mixes the two — handy for "rocky terraces with
   * smooth tops" looks.
   */
  smoothness?: number;
}

/** Apply terrace shaping to a single height value. */
export function applyTerraces(h: number, spec: TerracesSpec): number {
  if (!spec.enabled || spec.levels <= 0) return h;
  const step = spec.bandHeight / spec.levels;
  const t = h / step;
  const flat = Math.round(t);
  const smoothness = Math.max(0, Math.min(1, spec.smoothness ?? 0));
  if (smoothness === 0) return flat * step;
  // Cubic smoothstep between flat steps:
  //   ti = floor(t), frac = t - ti, soft = ti + smoothstep(frac)
  const ti = Math.floor(t);
  const frac = t - ti;
  const soft = ti + frac * frac * (3 - 2 * frac);
  // Lerp between hard and soft based on smoothness.
  return ((1 - smoothness) * flat + smoothness * soft) * step;
}
