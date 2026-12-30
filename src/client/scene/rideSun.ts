// The sun as it stood when and where an imported ride was recorded. Set before the ride
// mounts: sky, fog, shadows and water all read the shared SUN_DIR.
import type { MapData } from "@shared/mapFormat";
import { solarPosition, sunVector } from "@shared/sun";
import { SUN_DIR } from "./atmosphericFog";

const DEFAULT_SUN = SUN_DIR.clone();
/** The sun keeps its recorded direction but stands between these elevations (degrees): low, as
 *  in the reference shots, so trees and buildings throw long shadows across the road and the
 *  frame gets their contrast (at 22–36° the frame stayed mostly sunlit pavement); a noon sun
 *  flattens the scene and a sunset one leaves it dark. */
const SUN_MIN_ELEVATION = 15, SUN_MAX_ELEVATION = 28;
function withElevation(v: { x: number; y: number; z: number }) {
  const flat = Math.hypot(v.x, v.z) || 1, elevation = Math.max(SUN_MIN_ELEVATION, Math.min(SUN_MAX_ELEVATION, Math.asin(Math.max(-1, Math.min(1, v.y / (Math.hypot(v.x, v.y, v.z) || 1)))) * 180 / Math.PI)) * Math.PI / 180;
  SUN_DIR.set(v.x / flat * Math.cos(elevation), Math.sin(elevation), v.z / flat * Math.cos(elevation));
}

/** Aim the sun for this ride (recorded time and place), or restore the default. */
export function applyRideSun(map: MapData | null) {
  const recorded = map?.meta.imported?.recordedAt, geo = map?.meta.geoReference, time = recorded ? Date.parse(recorded) : NaN;
  if (geo && Number.isFinite(time)) withElevation(sunVector(solarPosition(geo.latitude, geo.longitude, time)));
  else withElevation(DEFAULT_SUN);
}

/** Sun elevation in degrees (for light colour and strength). */
export function sunElevation(): number { return Math.asin(Math.max(-1, Math.min(1, SUN_DIR.y))) * 180 / Math.PI; }
