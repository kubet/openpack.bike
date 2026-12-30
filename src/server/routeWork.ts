// What the route list and the finder are told of a route without its whole map: its listed numbers
// (distance, climb, grades) and its shape for time estimates, from the same grade and wind samples as
// its room's physics. Made once per copy of a route and kept for the 2000 last asked; new work is
// paced between all riders (past that a route is left out, no estimate, rather than every ride
// frozen). A route the server doesn't have costs nothing: made-up names spent the pace for everyone.
import { KeptWork } from "./keptWork";
import { Pace } from "./routePlanner";
import { listedGrades } from "@shared/routeStats";
import { routeEnvironmentSamples } from "@shared/routeCurve";
import { routeShape, type RouteShape } from "@shared/routeTime";
import type { MapData } from "@shared/mapFormat";
import { CATALOG_ROUTES } from "@shared/catalogRoutes";

export type Listed = { length: number } & ReturnType<typeof listedGrades>;
const stats = new WeakMap<MapData, Listed>();
/** A route's headline numbers, kept per map (a route's newer copy is a new map, with its own). */
export function statsOf(m: MapData): Listed {
  let value = stats.get(m);
  if (!value) { value = { length: m.length, ...listedGrades(m) }; stats.set(m, value); }
  return value;
}

/** A catalog route as the route list has it (/api/maps). Lazy: loadMap() keeps each route until its
 *  files change (mapLoader), so hitting /api/maps a few times per page load is fine. */
export interface MapListing {
  name: string;        // file stem (URL slug)
  title: string;       // human label from meta.name
  description?: string;
  biome: string;
  weather: string;
  world?: string;      // @terrain WORLD reference, if any
  length: number;      // metres, as loaded: the page rounds it once
  cps: number;         // control point count
  segmentCount: number;
  climb: number;       // metres up, over a lap (routeStats)
  maxGrade: number;    // steepest 100 m either way (%), for the modes: a workout wants a training road
  kickUp: number;      // steepest 100 m up (%): the route's MAX GRADE as shown
  closed: boolean;     // a loop (false: point to point)
  climbGrade: number;  // steepest 500 m up (%)
  descentGrade: number; // steepest 500 m down (%)
  modes: string[];     // the modes it is made for (catalogRoutes.ts), besides a free ride and a ghost race
}

/** The catalog: the hand-made routes (src/shared/catalogRoutes.ts, written to maps/ by
 *  bin/blueprints.ts), shortest first. Older maps in maps/ stay rideable by link, not listed. Each at
 *  its length as loaded (rounded to the metre here first, Valley Classic's lap of 24,249.75 m read
 *  24.3 km). */
export async function catalogListings(load: (name: string) => Promise<MapData>): Promise<MapListing[]> {
  const out: MapListing[] = [];
  for (const { id, modes = [] } of CATALOG_ROUTES) {
    try {
      out.push(catalogListing(id, modes, await load(id)));
    } catch (err) {
      console.warn(`[map] skipping ${id}: ${(err as Error).message}`);
    }
  }
  return out.sort((a, b) => a.length - b.length);
}

function catalogListing(name: string, modes: string[], m: MapData): MapListing {
  const grades = statsOf(m);
  return {
    name,
    title: m.meta.name,
    description: m.meta.description,
    biome: m.meta.biome,
    weather: m.meta.weather,
    world: m.meta.world,
    length: m.length,
    cps: m.controlPoints.length,
    segmentCount: m.meta.segments?.length ?? 0,
    climb: grades.climb,
    maxGrade: grades.maxGrade,
    kickUp: grades.kickUp,
    closed: m.closed !== false,
    climbGrade: grades.climbGrade,
    descentGrade: grades.descentGrade,
    modes,
  };
}

/** Where routes come from (mapLoader): `version` names a route's copy, of a map or now (its files, an
 *  imported route's load): work made from an older copy is made again (a route prepared again for
 *  new street data kept its old length and climb in the finder until a restart). */
export interface RouteSource { load(name: string): Promise<MapData>; exists(name: string): boolean; version(name: string, map?: MapData): string | undefined }

export function routeWorks(source: RouteSource, limit = 2000, work: Pace | null = new Pace(2, 40)) {
  const kept = new KeptWork<{ version: string | undefined; shape: RouteShape; listed: Listed }>(limit, work);
  return async (name: string) => {
    if (!source.exists(name)) return undefined;
    return kept.get(name, k => k.version !== undefined && k.version === source.version(name), async () => {
      const m = await source.load(name), env = routeEnvironmentSamples(m), listed = statsOf(m);
      // Its climb as listed (the same number on the route card and in the finder).
      return { version: source.version(name, m), shape: { ...routeShape(env.grades, env.headwinds, m.length, m.closed !== false), climb: listed.climb }, listed };
    });
  };
}
