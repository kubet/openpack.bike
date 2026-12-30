// A route drawn on the map (RouteDrawer): the points the rider placed, and the legs the bike router
// found between them, joined into one GPS track.

export interface DrawPoint { lon: number; lat: number }
export type DrawProfile = "road" | "gravel";
/** A leg as the router has it: asked, refused, or its road ([longitude, latitude, elevation m or
 *  null where the router has none] points, its length and the metres of it off tarmac). */
export type DrawnLeg = { state: "pending" } | { state: "failed"; error: string } | { state: "done"; coords: [number, number, number | null][]; length: number; unpaved: number; steps?: number };

/** A leg's key: its two ends and how it is routed. */
export const legKey = (a: DrawPoint, b: DrawPoint, profile: DrawProfile) => `${profile}|${a.lon},${a.lat}|${b.lon},${b.lat}`;
/** Two points the same spot (a double click): a leg of nothing, not asked for. */
export const samePoint = (a: DrawPoint, b: DrawPoint) => Math.abs(a.lon - b.lon) < 1e-5 && Math.abs(a.lat - b.lat) < 1e-5;

/** The route so far: each leg's line to draw (its road, or a straight dash while it is asked for or
 *  when no road was found), the whole track, its length, metres off tarmac and of steps, and whether
 *  every leg has its road. */
export function drawnRoute(points: readonly DrawPoint[], profile: DrawProfile, legs: ReadonlyMap<string, DrawnLeg>) {
  const lines: { state: "done" | "pending" | "failed"; coords: [number, number][] }[] = [], coords: [number, number, number | null][] = [];
  let length = 0, unpaved = 0, steps = 0, complete = points.length >= 2;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (samePoint(a, b)) continue;
    const leg = legs.get(legKey(a, b, profile));
    if (leg?.state === "done") {
      lines.push({ state: "done", coords: leg.coords.map(c => [c[0], c[1]]) });
      // Each leg starts where the last ended: the joint once.
      coords.push(...(coords.length ? leg.coords.slice(1) : leg.coords));
      length += leg.length; unpaved += leg.unpaved; steps += leg.steps ?? 0;
    } else {
      complete = false;
      lines.push({ state: leg?.state === "failed" ? "failed" : "pending", coords: [[a.lon, a.lat], [b.lon, b.lat]] });
    }
  }
  return { lines, coords, length, unpaved, steps, complete: complete && coords.length > 0 };
}
