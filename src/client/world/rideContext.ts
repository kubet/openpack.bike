// The mapped surroundings the ride's own road (its cross-section, where the network does not draw
// the ride) depends on: where it runs through town (a raised kerb and sidewalk, as the network's
// town streets have), and the class widths shared with the network.
import { withoutStackedBuildings } from "./stackedBuildings";
import { AreaKind, RoadKind, ROUTE_WORLD_VERSION, type RouteWorld } from "@shared/routeWorld";
import { RidePlace, steadyTown, streetWidth } from "@shared/rideSection";
import { urbanWeight } from "./worldField";

/** Town ground, as the network decides it (`WorldField.townAt`): mapped town cover, or ground
 *  among dense buildings. */
const TOWN_COVER = new Set<number>([AreaKind.Residential, AreaKind.Commercial, AreaKind.Industrial, AreaKind.Paved]);

/**
 * Areas for fast point-in-area tests: every ring edge is bucketed by the ROW-metre rows of z it
 * spans, so a test crosses only the edges of its own row (the Danube's outline has thousands of
 * vertices; testing every edge per point made the ride's edges slow to build).
 */
const ROW = 8;
export class AreaCells {
  private rows = new Map<number, number[]>();
  private ax: number[] = []; private az: number[] = []; private bx: number[] = []; private bz: number[] = []; private owner: number[] = [];
  constructor(areas: readonly { rings: number[][] }[]) {
    areas.forEach((area, a) => { for (const ring of area.rings) for (let i = 0, n = ring.length / 2; i < n; i++) {
      const j = (i + 1) % n, id = this.ax.length, z0 = Math.min(ring[i * 2 + 1], ring[j * 2 + 1]), z1 = Math.max(ring[i * 2 + 1], ring[j * 2 + 1]);
      this.ax.push(ring[i * 2]); this.az.push(ring[i * 2 + 1]); this.bx.push(ring[j * 2]); this.bz.push(ring[j * 2 + 1]); this.owner.push(a);
      for (let r = Math.floor(z0 / ROW); r <= Math.floor(z1 / ROW); r++) { let list = this.rows.get(r); if (!list) this.rows.set(r, list = []); list.push(id); }
    } });
  }
  /** Inside any area (even-odd within each area, over all its rings). */
  inside(x: number, z: number): boolean {
    const list = this.rows.get(Math.floor(z / ROW));
    if (!list) return false;
    const parity = new Map<number, boolean>();
    for (const e of list) {
      const za = this.az[e], zb = this.bz[e];
      if ((za > z) === (zb > z) || x >= this.ax[e] + (this.bx[e] - this.ax[e]) * (z - za) / (zb - za)) continue;
      parity.set(this.owner[e], !parity.get(this.owner[e]));
    }
    for (const v of parity.values()) if (v) return true;
    return false;
  }
}

/** Urban open space: mapped streets and paths (minor and smaller) totalling at least URBAN_PATHS
 *  metres in the URBAN_CELL × 5 square round a point (a park, a bridgehead, a quay among paths). */
const URBAN_CELL = 25, URBAN_PATHS = 600;

/** The place of each route sample (`points`, `spacing` metres apart): Town (mapped town cover, or
 *  dense buildings), Urban (a web of paths and small streets without buildings: parks, bridgeheads)
 *  or Country; steadied so a short gap or patch does not switch the kerb on and off. */
export function rideTownFlags(points: readonly { x: number; z: number }[], spacing: number, closed: boolean, world: RouteWorld): Uint8Array {
  const town = new AreaCells(world.areas.filter(a => TOWN_COVER.has(a.kind))), urban = urbanWeight(world), flags = new Uint8Array(points.length);
  const paths = new Map<number, number>(), key = (a: number, b: number) => (a + 32768) * 65536 + (b + 32768);
  for (const road of world.roads) {
    if (road.bridge || road.kind < RoadKind.Minor || road.kind === RoadKind.Steps) continue;
    for (let i = 2; i < road.pts.length; i += 2) { const k = key(Math.floor((road.pts[i] + road.pts[i - 2]) / 2 / URBAN_CELL), Math.floor((road.pts[i + 1] + road.pts[i - 1]) / 2 / URBAN_CELL)); paths.set(k, (paths.get(k) ?? 0) + Math.hypot(road.pts[i] - road.pts[i - 2], road.pts[i + 1] - road.pts[i - 1])); }
  }
  const density = (x: number, z: number) => { let sum = 0; const cx = Math.floor(x / URBAN_CELL), cz = Math.floor(z / URBAN_CELL); for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) sum += paths.get(key(cx + a, cz + b)) ?? 0; return sum; };
  for (let i = 0; i < points.length; i++) {
    const { x, z } = points[i];
    flags[i] = town.inside(x, z) || urban(x, z) > .5 ? RidePlace.Town : density(x, z) >= URBAN_PATHS ? RidePlace.Urban : RidePlace.Country;
  }
  return steadyTown(flags, spacing, closed);
}

/** The world as it is ridden, from the world as prepared (so routes prepared before a rule get it
 *  on load). Regular paved streets need a readable carriageway: 6.5 m two-way, 4.25 m on a mapped
 *  one-way (cached fitting could shrink these to 2.3 m); mapped sidewalk outer edges stay in place
 *  as the kerb moves, and these widths are shared with the ride. Buildings mapped over each other
 *  stand once, or drawn apart (stackedBuildings.ts). */
export function calibratedWorld(world: RouteWorld): RouteWorld {
  const buildings = withoutStackedBuildings(world.buildings);
  let changed = buildings !== world.buildings;
  const sections = [...(world.sections ?? [])], adjusted = new Map<string, number>();
  const roads = world.roads.map(road => {
    const mapped = road.sec?.map(i => sections[i]).filter(s => s !== undefined);
    const oneway = !!mapped?.length && mapped.every(s => s.oneway === 1);
    const width = road.kind <= RoadKind.Minor && !road.unpaved ? Math.max(road.width, oneway ? 4.25 : 6.5)
      : world.version === ROUTE_WORLD_VERSION ? road.width : streetWidth(road.kind, road.width);
    if (width === road.width) return road;
    changed = true;
    const shift = (width - road.width) / 2, sec = road.sec?.map(id => {
      const section = sections[id];
      if (!section?.walk) return id;
      const key = `${id},${shift}`, known = adjusted.get(key);
      if (known !== undefined) return known;
      const walk = section.walk.map(v => v < 0 ? v : Math.max(0, v - shift)) as typeof section.walk;
      const next = sections.length; sections.push({ ...section, walk }); adjusted.set(key, next); return next;
    });
    return { ...road, width, ...(sec ? { sec } : {}) };
  });
  return changed ? { ...world, roads, buildings, ...(sections.length ? { sections } : {}) } : world;
}
