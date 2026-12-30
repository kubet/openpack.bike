// The mapped street along a prepared route, from the road graph it was matched on: at each route
// point, the half width, class and surface of the street it lies on (running parallel to the
// route), or nothing where it follows none. Stored on real-world control points as `h` (the
// mapped carriageway's half width), `k` (its RoadKind), `u` (unpaved) and `c` (a paved
// cycleway); the client builds the ride's cross-section from them (see `@shared/rideSection`).
import { RoadKind } from "@shared/routeWorld";
import type { RoadGraph } from "./roadGraph";

/** Version of the per-point street data (`h`, `k`, `u`, `c`, `w`) on control points. Version 3: `h`
 *  is the mapped half width itself (paths too, no rideable minimum) and `k`/`u` are new; version 4:
 *  mapped lanes and widths from the street layout replace `h` where given (`streetLayout.ts`);
 *  version 5: the route is a walk on the one road network (`rideNetwork.ts`): `w` names the road
 *  each point lies on and the other fields come from it; version 6: streets absorb the sidewalks
 *  mapped beside them and fit their carriageways robustly (`carriageway.ts`); version 7: the same
 *  rules as finished; version 8: low-match routes also use the one network, and recorded heights
 *  inconsistent with the terrain are rejected before fitting. */
export const STREETS_VERSION = 8;
/** The route lies on a street within this distance, running at least this parallel. */
const ON_STREET = 2.2, PARALLEL = .85;

/** The street under one route point: NaN half width (kind -1) where it follows none. */
export interface MatchedStreet { half: number; kind: number; unpaved: boolean }

/** The street under each route point. `layoutHalves` (street layout from OpenStreetMap tags, NaN
 *  where unmapped) overrides the graph's class half width wherever it is finite; the class,
 *  surface and cycleway flag still come from the matched graph street. */
export function matchedStreets(graph: RoadGraph, points: readonly { x: number; z: number }[], layoutHalves?: ArrayLike<number>): MatchedStreet[] {
  const near: number[] = [], out: MatchedStreet[] = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)], tl = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const tx = (b.x - a.x) / tl, tz = (b.z - a.z) / tl, { x, z } = points[i];
    let best = ON_STREET, found: MatchedStreet = { half: NaN, kind: -1, unpaved: false };
    for (const s of graph.segmentsNear(x, z, ON_STREET, near)) {
      const attr = graph.attrs[graph.sattr[s]];
      if (attr.tunnel) continue;
      const sa = graph.sa[s], sb = graph.sb[s], dx = graph.nx[sb] - graph.nx[sa], dz = graph.nz[sb] - graph.nz[sa], l = Math.hypot(dx, dz);
      if (l < 1e-6 || Math.abs((dx * tx + dz * tz) / l) < PARALLEL) continue;
      const d = graph.distance(s, x, z).d;
      if (d < best) { best = d; found = { half: attr.width / 2, kind: attr.kind, unpaved: attr.unpaved }; }
    }
    const layout = layoutHalves?.[i];
    if (layout !== undefined && Number.isFinite(layout) && found.kind >= 0) found = { ...found, half: layout };
    out.push(found);
  }
  return out;
}

/** The fields one matched street puts on its control point. */
export function streetFields(street: MatchedStreet): { h?: number; k?: number; u?: 1; c?: 1 } {
  if (!Number.isFinite(street.half)) return {};
  return { h: Math.round(street.half * 100) / 100, k: street.kind, ...(street.unpaved ? { u: 1 as const } : {}), ...(street.kind === RoadKind.Cycleway && !street.unpaved ? { c: 1 as const } : {}) };
}
