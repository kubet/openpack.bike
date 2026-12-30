import { ROAD_HALF } from "./track";

export const ROAD_PROFILE = { bedHalf: ROAD_HALF + .5, shoulderEnd: 9, safeCorridor: 18, featherEnd: 100, bedDepth: .08 } as const;
export const ROAD_SURFACE_LIFT = .02;
const smooth = (value: number) => { const t = Math.max(0,Math.min(1,value)); return t*t*(3-2*t); };

/** One road/ground cross-section used by streaming and legacy placement. */
export function roadConformedHeight(naturalY: number, roadY: number, distance: number): number {
  const p = ROAD_PROFILE;
  if (distance <= p.bedHalf) return roadY-p.bedDepth;
  if (distance <= p.shoulderEnd) return roadY-p.bedDepth+(.08-.02)*smooth((distance-p.bedHalf)/(p.shoulderEnd-p.bedHalf));
  // Covers every triangle touching the road in the 8 m terrain grid.
  if (distance <= p.safeCorridor) return roadY-.02;
  if (distance >= p.featherEnd) return naturalY;
  const weight = smooth((distance-p.safeCorridor)/(p.featherEnd-p.safeCorridor));
  return roadY-.02+(naturalY-(roadY-.02))*weight;
}
