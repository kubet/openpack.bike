// A ride recorded in a GPX or FIT file, kept to be raced as a ghost: where the rider was, every few
// seconds of riding. Stored with an imported route (`meta.imported.ride`) and for a file chosen in
// the ride (the ghost setting); placed on the route when ridden (`rideGhost.ts`). Worker-safe.

/** Flat [seconds, latitude, longitude, …]: seconds of riding from its start (stops the device
 *  paused through do not count), degrees to six places. */
export type RecordedRide = number[];

/** A sample kept every RIDE_STEP s at most; a gap over PAUSE_GAP s between two points the rider
 *  moved under PAUSE_MPS through is a pause (auto-pause at a light, a café): it counts as one
 *  second. One ridden through counts whole (a device logging every 15 s, a tunnel: counted as a
 *  second, the ghost rode at 108 km/h). Fewer than RIDE_MIN samples, or more than RIDE_MAX, is no
 *  ride to race. */
export const RIDE_STEP = 5, PAUSE_GAP = 10, PAUSE_MPS = 1, RIDE_MIN = 12, RIDE_MAX = 20000;

/** The ride in timed GPS points (epoch ms), or null when the file has no times. */
export function recordedRide(points: readonly { lat: number; lon: number; time?: number }[]): RecordedRide | null {
  const out: number[] = [];
  let clock = 0, previous: { lat: number; lon: number; time: number } | undefined, kept = -Infinity;
  for (const p of points) {
    if (p.time === undefined || !Number.isFinite(p.time) || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
    if (previous !== undefined) {
      const gap = (p.time - previous.time) / 1000;
      if (gap < 0) continue;
      const moved = 111195 * Math.hypot(p.lat - previous.lat, (((p.lon - previous.lon) % 360 + 540) % 360 - 180) * Math.cos(p.lat * Math.PI / 180));
      clock += gap > PAUSE_GAP && moved < PAUSE_MPS * gap ? 1 : gap;
    }
    previous = { lat: p.lat, lon: p.lon, time: p.time };
    if (clock - kept < RIDE_STEP) continue;
    kept = clock;
    out.push(Math.round(clock), Math.round(p.lat * 1e6) / 1e6, Math.round(p.lon * 1e6) / 1e6);
    if (out.length / 3 >= RIDE_MAX) break;
  }
  return out.length / 3 >= RIDE_MIN ? out : null;
}

/** An uploaded route's recorded ride, checked: seconds rising, coordinates on the globe. */
export function validRecordedRide(value: unknown): RecordedRide | undefined {
  if (!Array.isArray(value) || value.length % 3 || value.length / 3 < RIDE_MIN || value.length / 3 > RIDE_MAX) return undefined;
  for (let i = 0; i < value.length; i += 3) {
    const [t, lat, lon] = [value[i], value[i + 1], value[i + 2]];
    if (![t, lat, lon].every(v => typeof v === "number" && Number.isFinite(v)) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || t < 0 || (i && t < value[i - 3])) return undefined;
  }
  return value.slice() as RecordedRide;
}
