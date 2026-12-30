// The surface's rolling resistance where the rider is, as the room has it (routeRollings, sampled
// the same way): for the ride's prediction, the trainer and the HUD.
import { ROLLING_RESISTANCE } from "@shared/ridePhysics";
import { environmentSamples, routeRollings, routeStation } from "@shared/routeCurve";
import type { MapData } from "@shared/mapFormat";
import { getMap } from "./mapClient";

let cache: { map: MapData; samples: number[] | null } | null = null;

/** Rolling resistance at station `s` of the ride's route (tarmac's where nothing else is known). */
export function crrAt(s: number): number {
  const map = getMap();
  if (cache?.map !== map) cache = { map, samples: routeRollings(map, environmentSamples(map.length)) };
  const samples = cache.samples;
  if (!samples) return ROLLING_RESISTANCE;
  const closed = map.closed !== false, n = samples.length, u = routeStation(s, map.length, closed) / map.length;
  return samples[Math.min(n - 1, Math.floor(u * (closed ? n : n - 1)))];
}
