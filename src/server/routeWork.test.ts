import { expect, test } from "bun:test";
import { catalogListings, routeWorks } from "./routeWork";
import { CATALOG_ROUTES } from "@shared/catalogRoutes";
import { compileBlueprint } from "@shared/routeBlueprint";
import { Pace } from "./routePlanner";
import type { MapData } from "@shared/mapFormat";

/** A loop of 24 points with a rise of `rise` m (a route's copy: a newer one climbs more). */
const loop = (rise: number) => ({ length: 1200, closed: true, controlPoints: Array.from({ length: 24 }, (_, i) => { const a = i / 24 * Math.PI * 2; return { x: Math.cos(a) * 191, y: rise * Math.max(0, Math.sin(a)), z: Math.sin(a) * 191 }; }), meta: { weather: "sunny" } }) as unknown as MapData;

// Made-up names cost nothing: 80 of them spent the shared pace and left real routes without an
// estimate for every rider.
test("a route the server doesn't have costs no work", async () => {
  let loads = 0;
  const work = routeWorks({ exists: n => n.startsWith("real"), load: async () => (loads++, loop(10)), version: () => "1" }, 100, new Pace(1 / 3600, 3));
  for (let i = 0; i < 10; i++) expect(await work(`zz${i}`)).toBeUndefined();
  const made = await Promise.all(["real1", "real2", "real3"].map(work));
  expect(made.every(m => m?.listed.climb !== undefined)).toBe(true);
  expect(loads).toBe(3);
});

// A route prepared again (new street data, its layout arrived) is a new copy: its numbers and shape
// are made again from it; the same copy is kept.
test("a route's numbers follow its newest copy", async () => {
  let copy = 1, loads = 0;
  const copies = new WeakMap<MapData, number>();
  const kept = routeWorks({
    exists: () => true,
    load: async () => { loads++; const m = loop(copy === 1 ? 10 : 40); copies.set(m, copy); return m; },
    version: (_, map) => String(map ? copies.get(map) : copy),
  }, 100, null);
  const first = (await kept("route_a"))!.listed.climb;
  expect((await kept("route_a"))!.listed.climb).toBe(first);
  expect(loads).toBe(1);
  copy = 2;
  const newer = (await kept("route_a"))!;
  expect(newer.listed.climb).toBeGreaterThan(first);
  expect(newer.shape.climb).toBe(newer.listed.climb);
  expect(loads).toBe(2);
});

// The route list (/api/maps) says a route's length rounded once, from the length as loaded: Valley
// Classic's lap of 24,249.75 m, rounded to the metre first (24,250), read 24.3 km.
test("the route list lists each catalog route at its length as loaded, shortest first", async () => {
  const maps = new Map(CATALOG_ROUTES.map(bp => [bp.id, compileBlueprint(bp).map]));
  const list = await catalogListings(async id => maps.get(id)!);
  expect(list.map(r => [r.name, r.length])).toEqual([...maps].map(([id, m]) => [id, m.length] as [string, number]).sort((a, b) => a[1] - b[1]));
  expect((list.find(r => r.name === "valley_classic")!.length / 1000).toFixed(1)).toBe("24.2");
});
