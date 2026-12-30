// How wide the ridden road is, along the route: the carriageway of the mapped street it
// follows (a 5.5 m village street, an 8 m main road), or a path widened to a rideable minimum,
// so the ride's asphalt, edge lines, kerbs and sidewalks sit where the real street's do. The
// cross-section rules live in `rideSection`; this module keeps the limits other code reads.
// Worker-safe: no three.js.
import { RIDE_HALF_LIMIT, rideSections, sampleControlStreets } from "./rideSection";

/** The widest a ridden road is taken to be, either side of its centre (m). */
export const RIDE_HALF_MAX = RIDE_HALF_LIMIT;

/** Half width at each of `samples` points equally spaced along a route whose control points
 *  carry street data (as prepared for real-world routes); null where they carry none. */
export function sampleControlHalfWidths(controls: readonly { x: number; z: number; h?: number; k?: number; u?: 1; c?: 1 }[], samples: number, closed: boolean): Float32Array | null {
  const raw = sampleControlStreets(controls, samples, closed);
  if (!raw) return null;
  let total = 0;
  for (let i = 1; i < controls.length; i++) total += Math.hypot(controls[i].x - controls[i - 1].x, controls[i].z - controls[i - 1].z);
  return rideSections(raw, Math.max(1e-3, total / samples), closed, null).half;
}
