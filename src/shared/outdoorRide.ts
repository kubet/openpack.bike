// An outdoor ride from a device's file (Garmin, Wahoo, a phone), summed up so it counts toward the
// rider's totals and weekly streak: riding outside keeps a streak going.

export interface TimedPoint { lat: number; lon: number; ele?: number; time?: number }
export interface OutdoorSummary { startedAt: number; movingSeconds: number; distanceMeters: number; climbMeters: number }

const R = 6371008.8;
function metres(a: TimedPoint, b: TimedPoint) {
  const rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Moving: faster than MOVING_MPS between points no more than PAUSE_S apart. Climb: elevation
 *  smoothed over SMOOTH points, counted in rises of at least CLIMB_STEP m (GPS altitude wanders). */
const MOVING_MPS = 1, PAUSE_S = 30, SMOOTH = 5, CLIMB_STEP = 1;

/** The ride's summary, or null when the file has no timed track. */
export function summarizeOutdoorRide(points: readonly TimedPoint[]): OutdoorSummary | null {
  const timed = points.filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lon) && typeof p.time === "number" && Number.isFinite(p.time));
  if (timed.length < 2) return null;
  let distance = 0, moving = 0;
  for (let i = 1; i < timed.length; i++) {
    const d = metres(timed[i - 1], timed[i]), dt = (timed[i].time! - timed[i - 1].time!) / 1000;
    if (dt <= 0) continue;
    distance += d;
    if (dt <= PAUSE_S && d / dt > MOVING_MPS) moving += dt;
  }
  const ele = timed.map(p => p.ele).filter((e): e is number => typeof e === "number" && Number.isFinite(e));
  let climb = 0;
  if (ele.length > SMOOTH) {
    const smooth = ele.map((_, i) => { const a = Math.max(0, i - SMOOTH), b = Math.min(ele.length, i + SMOOTH + 1); let s = 0; for (let k = a; k < b; k++) s += ele[k]; return s / (b - a); });
    let base = smooth[0];
    for (const e of smooth) { if (e - base >= CLIMB_STEP) { climb += e - base; base = e; } else if (e < base) base = e; }
  }
  return { startedAt: timed[0].time!, movingSeconds: Math.round(moving), distanceMeters: Math.round(distance), climbMeters: Math.round(climb) };
}
