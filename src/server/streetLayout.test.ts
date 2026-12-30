import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RoadKind, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, validateRouteWorld, type RouteWorld } from "@shared/routeWorld";
import type { GeoReference } from "@shared/geography";
import { attachLayout, crossingKind, layoutHalfWidths, layoutQuery, LayoutIndex, metres, parseLayout, StreetLayoutService, waySection, type OverpassData, type LayoutFetcher } from "./streetLayout";

const directories: string[] = [];
async function directory() { await mkdir(".test-artifacts", { recursive: true }); const dir = await mkdtemp(join(".test-artifacts", "layout-")); directories.push(dir); return dir; }
afterEach(async () => { for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true }); });

// Route-local metres (x east, z south) to latitude/longitude about a reference.
const REF: GeoReference = { latitude: 45, longitude: 19, projectionLatitude: 45, elevationOrigin: 0 };
const geo = (x: number, z: number) => ({ lat: REF.latitude - z / 111320, lon: REF.longitude + x / (111320 * Math.cos(REF.projectionLatitude * Math.PI / 180)) });
const way = (id: number, tags: Record<string, string>, pts: number[]) => ({ type: "way", id, tags, geometry: Array.from({ length: pts.length / 2 }, (_, i) => geo(pts[i * 2], pts[i * 2 + 1])) });
const node = (id: number, tags: Record<string, string>, x: number, z: number) => ({ type: "node", id, tags, ...geo(x, z) });
const world = (roads: RouteWorld["roads"]): RouteWorld => ({ version: 1, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -1000, minZ: -1000, maxX: 1000, maxZ: 1000 }, roads, rails: [], waterways: [], water: [], areas: [], buildings: [] });

test("lengths parse in metres, crossings by their markings", () => {
  expect(metres("7")).toBe(7); expect(metres("7,5 m")).toBe(7.5); expect(metres("6.2m")).toBe(6.2);
  expect(metres("wide")).toBeUndefined(); expect(metres("-3")).toBeUndefined(); expect(metres(undefined)).toBeUndefined();
  expect(crossingKind({ crossing: "zebra" })).toBe(1); expect(crossingKind({ crossing: "uncontrolled", "crossing:markings": "zebra" })).toBe(1);
  expect(crossingKind({ crossing: "traffic_signals" })).toBe(2); expect(crossingKind({ crossing: "unmarked" })).toBe(0);
  expect(crossingKind({ crossing: "marked", "crossing:markings": "no" })).toBe(0); expect(crossingKind({})).toBe(1);
});

test("lanes and widths follow the tags (osm2lanes rules), untagged streets stay unmapped", () => {
  // Preradovićeva, Novi Sad: four lanes, two each way.
  const four = waySection({ highway: "secondary", lanes: "4", "lanes:forward": "2", "lanes:backward": "2", oneway: "no" }, RoadKind.Secondary);
  expect(four).toMatchObject({ lanes: 4, forward: 2, backward: 2, oneway: 0, width: 14 });
  // Three lanes, one forward: the centre line sits after two backward lanes.
  expect(waySection({ highway: "tertiary", lanes: "3", "lanes:forward": "1" }, RoadKind.Tertiary)).toMatchObject({ lanes: 3, backward: 2, forward: 1, width: 9.8 });
  expect(waySection({ highway: "primary", lanes: "2", oneway: "yes" }, RoadKind.Primary)).toMatchObject({ lanes: 2, oneway: 1, width: 7 });
  expect(waySection({ highway: "residential", oneway: "-1", lanes: "1" }, RoadKind.Minor)).toMatchObject({ oneway: -1, width: 3.5 });
  expect(waySection({ highway: "tertiary", width: "7,5", lanes: "2" }, RoadKind.Tertiary).width).toBe(7.5);
  expect(waySection({ highway: "roundabout", junction: "roundabout" }, RoadKind.Primary).oneway).toBe(1);
  const plain = waySection({ highway: "residential" }, RoadKind.Minor);
  expect(plain.width).toBeUndefined(); expect(plain.lanes).toBeUndefined(); expect(plain.walk).toEqual([undefined, undefined]);
});

test("sidewalks per side from sidewalk, sidewalk:both|left|right and their widths", () => {
  expect(waySection({ sidewalk: "both" }, RoadKind.Minor).walk).toEqual([{ kind: "yes" }, { kind: "yes" }]);
  expect(waySection({ sidewalk: "left" }, RoadKind.Minor).walk).toEqual([{ kind: "yes" }, { kind: "no" }]);
  expect(waySection({ sidewalk: "no" }, RoadKind.Minor).walk).toEqual([{ kind: "no" }, { kind: "no" }]);
  expect(waySection({ "sidewalk:both": "separate" }, RoadKind.Minor).walk).toEqual([{ kind: "separate" }, { kind: "separate" }]);
  // Marka Miljanova, Novi Sad: a sidewalk on the left, the right one mapped as its own way.
  expect(waySection({ "sidewalk:left": "yes", "sidewalk:right": "separate" }, RoadKind.Tertiary).walk).toEqual([{ kind: "yes" }, { kind: "separate" }]);
  expect(waySection({ sidewalk: "both", "sidewalk:left:width": "3.5", "sidewalk:width": "1.8" }, RoadKind.Minor).walk).toEqual([{ kind: "yes", width: 3.5 }, { kind: "yes", width: 1.8 }]);
});

test("cycle lanes land on the side traffic uses and widen a carriageway built from lanes", () => {
  const two = waySection({ cycleway: "lane", lanes: "2" }, RoadKind.Secondary);
  expect(two.cycle.map(c => c?.kind)).toEqual(["lane", "lane"]); expect(two.width).toBe(10);
  // One-way: right of the traffic; mapped against the way, on the way's left; opposite lanes swap.
  expect(waySection({ cycleway: "lane", oneway: "yes" }, RoadKind.Minor).cycle.map(c => c?.kind)).toEqual(["no", "lane"]);
  expect(waySection({ cycleway: "lane", oneway: "-1" }, RoadKind.Minor).cycle.map(c => c?.kind)).toEqual(["lane", "no"]);
  expect(waySection({ cycleway: "opposite_lane", oneway: "yes" }, RoadKind.Minor).cycle.map(c => c?.kind)).toEqual(["lane", "no"]);
  const sides = waySection({ "cycleway:left": "track", "cycleway:right": "lane", "cycleway:right:width": "2" }, RoadKind.Tertiary);
  expect(sides.cycle).toEqual([{ kind: "track", width: 2 }, { kind: "lane", width: 2 }]);
  expect(waySection({ cycleway: "shared_lane" }, RoadKind.Minor).cycle.map(c => c?.kind)).toEqual(["no", "no"]);
});

test("parking lanes by orientation and position, in both tagging schemes", () => {
  expect(waySection({ "parking:lane:right": "parallel" }, RoadKind.Minor).park).toEqual([-1, 2.2]);
  expect(waySection({ "parking:both": "lane", "parking:both:orientation": "diagonal" }, RoadKind.Minor).park).toEqual([4.5, 4.5]);
  expect(waySection({ "parking:lane:both": "parallel", "parking:lane:both:parallel": "on_kerb" }, RoadKind.Minor).park).toEqual([0, 0]);
  expect(waySection({ "parking:left": "half_on_kerb", "parking:right": "no" }, RoadKind.Minor).park).toEqual([1.1, 0]);
  expect(waySection({ "parking:both": "lane", lanes: "2" }, RoadKind.Minor).width).toBe(10.4);
});

test("a separately mapped sidewalk becomes the street's band: at the kerb, or beyond its verge", () => {
  // A 7 m street running east; north (left) a footway=sidewalk 8 m out (a verge), south (right)
  // an untagged footway just outside the kerb; a second street 30 m north with nothing mapped.
  const data: OverpassData = { elements: [
    way(1, { highway: "secondary", lanes: "2" }, [-100, 0, 100, 0]),
    way(2, { highway: "footway", footway: "sidewalk" }, [-100, -8, 100, -8]),
    way(3, { highway: "footway" }, [-100, 4.5, 100, 4.5]),
    way(4, { highway: "residential", sidewalk: "no" }, [-100, -30, 100, -30]),
    way(5, { highway: "footway", footway: "crossing" }, [0, -3.5, 0, 3.5]),
    node(9, { highway: "crossing", crossing: "zebra" }, 0, 0),
    node(10, { highway: "crossing", crossing: "unmarked" }, 40, 0),
  ] };
  const layout = parseLayout(data, REF);
  expect(layout.streets.length).toBe(2); expect(layout.walks.length).toBe(2); expect(layout.crossings.length).toBe(1);
  const index = new LayoutIndex(layout), east = index.sample(0, 0, 1, 0, RoadKind.Secondary, 7);
  expect(east.lanes).toBe(2); expect(east.width).toBe(7);
  // Left: the sidewalk's way is 2 m wide centred 8 m out, 3.5 m past the kerb: a 3.5 m verge.
  expect(east.walk[0]).toBeCloseTo(3.5, 5); expect(east.walk[1]).toBeCloseTo(5.5, 5); expect(east.source[0]).toBe("separate");
  // Right: at the kerb, out to the footway's back and at least the class width.
  expect(east.walk[2]).toBe(0); expect(east.walk[3]).toBeCloseTo(3.6, 5);
  // Seen westwards the sides swap.
  const west = index.sample(0, 0, -1, 0, RoadKind.Secondary, 7);
  expect(west.walk[2]).toBeCloseTo(3.5, 5); expect(west.walk[0]).toBe(0);
  // The residential street's sidewalks are tagged "no" (its nearer footway is the main street's).
  expect(index.sample(0, -30, 1, 0, RoadKind.Minor, 5.5).walk).toEqual([0, 0, 0, 0]);
});

test("attaching splits roads where the carriageway changes and keeps sidewalk changes per segment", () => {
  const data: OverpassData = { elements: [
    way(1, { highway: "tertiary", lanes: "2", sidewalk: "both" }, [0, 0, 100, 0]),
    way(2, { highway: "tertiary", lanes: "4", sidewalk: "left" }, [100, 0, 200, 0]),
    way(3, { highway: "residential" }, [0, 60, 200, 60]),
    node(9, { highway: "crossing", crossing: "marked" }, 150, 0),
  ] };
  const layout = parseLayout(data, REF);
  // The tiles' street runs west along both ways; the ride runs east along the residential street.
  const route = [{ x: 0, z: 60 }, { x: 100, z: 60 }, { x: 200, z: 60 }];
  const { world: out, coverage } = attachLayout(world([{ kind: RoadKind.Tertiary, width: 6.5, pts: [200, .5, 0, .5] }, { kind: RoadKind.Path, width: 2, pts: [0, 10, 200, 10] }]), layout, route);
  expect(validateRouteWorld(out)).toBe(out);
  expect(out.version).toBe(2);
  const streets = out.roads.filter(r => r.kind === RoadKind.Tertiary);
  expect(streets.map(r => r.width)).toEqual([13, 6.5]);
  expect(streets[0].pts[0]).toBe(200); expect(streets[1].pts.at(-2)).toBe(0);
  expect(streets[0].pts[streets[0].pts.length - 2]).toBeCloseTo(100, 0);
  const sections = streets.map(r => out.sections![r.sec![0]]);
  // Four lanes westwards: the way's left (north) sidewalk is on the line's right.
  // (The tertiary class width, 3.2 m, on the quarter-metre grid of the smoothed bands.)
  expect(sections[0]).toMatchObject({ lanes: 4, backward: 2, walk: [0, 0, 0, 3.3] });
  expect(sections[1]).toMatchObject({ lanes: 2, backward: 1, walk: [0, 3.3, 0, 3.3] });
  // Paths are left alone; the crossing is kept on its street.
  expect(out.roads.find(r => r.kind === RoadKind.Path)!.sec).toBeUndefined();
  expect(out.crossings).toEqual([150, 0, 1]);
  // The ridden streets are among the roads (version 3): no separate ride sides.
  expect(out.rideSides).toBeUndefined();
  expect(coverage.streets).toBe(200); expect(coverage.lanes).toBe(200);
  expect(layoutHalfWidths(layout, [{ x: 50, z: 0 }, { x: 60, z: 0 }]).map(h => Math.round(h * 100) / 100)).toEqual([3.25, 3.25]);
});

test("the layout is fetched once per corridor, cached on disk and read offline", async () => {
  const dir = await directory(), body = JSON.stringify({ elements: [way(1, { highway: "residential", lanes: "2" }, [0, 0, 50, 0])] });
  let requests = 0, sent = "";
  const service = new StreetLayoutService({ directory: dir, fetch: (async (_url: string, init: RequestInit) => { requests++; sent = String(init.body); await Bun.sleep(5); return new Response(body); }) as LayoutFetcher });
  const query = layoutQuery([{ x: 0, z: 0 }, { x: 500, z: 0 }, { x: 1000, z: 300 }], REF);
  expect(query).toContain("around:400,45.00000,19.00000");
  expect(await service.cached(query)).toBeNull();
  const [a, b] = await Promise.all([service.load(query), service.load(query)]);
  expect(requests).toBe(1); expect(a.elements.length).toBe(1); expect(b).toBe(a);
  expect(decodeURIComponent(sent.replace(/^data=/, ""))).toBe(query);
  const offline = new StreetLayoutService({ directory: dir, fetch: (async () => { throw new Error("offline"); }) as LayoutFetcher });
  expect((await offline.load(query)).elements.length).toBe(1);
  // Failures are not retried at once; partial answers (a timeout remark) are refused.
  const failing = new StreetLayoutService({ directory: await directory(), fetch: (async () => { requests++; return new Response("busy", { status: 429 }); }) as LayoutFetcher });
  requests = 0;
  await expect(failing.load(query)).rejects.toThrow("429"); await expect(failing.load(query)).rejects.toThrow("recently");
  expect(requests).toBe(1);
  const partial = new StreetLayoutService({ directory: await directory(), fetch: (async () => new Response(JSON.stringify({ elements: [], remark: "runtime error: Query timed out" }))) as LayoutFetcher });
  await expect(partial.load(query)).rejects.toThrow("incomplete");
});

test("one rider cancelling leaves the layout to another asking at once; it stops when all have", async () => {
  const body = JSON.stringify({ elements: [way(1, { highway: "residential" }, [0, 0, 50, 0])] });
  let requests = 0, stopped = 0;
  const slow = (async (_url: string, init: RequestInit) => {
    requests++;
    await new Promise<void>((resolve, reject) => { const t = setTimeout(resolve, 80); init.signal?.addEventListener("abort", () => { clearTimeout(t); stopped++; reject(init.signal!.reason); }, { once: true }); });
    return new Response(body);
  }) as LayoutFetcher;
  const query = layoutQuery([{ x: 0, z: 0 }, { x: 500, z: 0 }], REF);
  const service = new StreetLayoutService({ directory: await directory(), fetch: slow });
  const first = new AbortController(), a = service.load(query, first.signal), b = service.load(query, new AbortController().signal);
  await Bun.sleep(20); first.abort();
  await expect(a).rejects.toThrow();
  expect((await b).elements.length).toBe(1);
  expect(requests).toBe(1); expect(stopped).toBe(0);
  // Everyone cancelled: the query stops, and isn't counted as the service failing.
  const other = new StreetLayoutService({ directory: await directory(), fetch: slow });
  const c1 = new AbortController(), c2 = new AbortController(), c = other.load(query, c1.signal), d = other.load(query, c2.signal);
  const settled = Promise.allSettled([c, d]);
  await Bun.sleep(20); c1.abort(); c2.abort();
  expect((await settled).map(r => r.status)).toEqual(["rejected", "rejected"]);
  expect(stopped).toBe(1);
  expect((await other.load(query)).elements.length).toBe(1);
});

test("Novi Sad, Kosovska (real OSM and tile data): separate sidewalks, lanes and crossings", () => {
  const fixture = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "novi-sad-kosovska.json"), "utf8")) as { reference: GeoReference; overpass: OverpassData; roads: RouteWorld["roads"]; route: { x: number; z: number }[] };
  const layout = parseLayout(fixture.overpass, fixture.reference);
  expect(layout.streets.length).toBeGreaterThan(10); expect(layout.walks.length).toBeGreaterThan(10); expect(layout.crossings.length).toBeGreaterThan(3);
  // One network: the ridden street (Kosovska, tertiary) is a road like the others, flagged.
  const ridden = { kind: RoadKind.Tertiary, width: 6.5, ride: 1 as const, pts: fixture.route.flatMap(p => [p.x, p.z]) };
  const { world: out, coverage } = attachLayout({ ...world([...fixture.roads, ridden]), version: ROUTE_WORLD_VERSION }, layout, fixture.route);
  expect(validateRouteWorld(out)).toBe(out);
  expect(out.version).toBe(ROUTE_WORLD_VERSION);
  // The ride runs along Kosovska (sidewalk:both=separate): both sidewalks come from their own ways.
  const ride = out.roads.filter(r => r.ride).flatMap(r => (r.sec ?? []).map(s => out.sections![s]));
  expect(ride.length).toBeGreaterThan(30);
  // (Round the junctions a side has none for a few metres; one stretch maps only one side.)
  const both = ride.filter(s => s.walk && s.walk[1] > s.walk[0] && s.walk[3] > s.walk[2]), one = ride.filter(s => s.walk && (s.walk[1] > s.walk[0] || s.walk[3] > s.walk[2]));
  expect(both.length / ride.length).toBeGreaterThan(.55); expect(one.length / ride.length).toBeGreaterThan(.85);
  // The left one lies beyond a verge along the first stretch (its way runs ~4 m off the kerb).
  expect(ride[5].walk![0]).toBeGreaterThan(3);
  // Kosovska is mapped with two lanes; so is the residential street east of it: 2 × 3 m.
  expect(ride.filter(s => s.lanes === 2).length).toBeGreaterThan(30);
  const laned = out.roads.filter(r => r.sec?.some(s => s >= 0 && out.sections![s].lanes === 2) && r.kind === RoadKind.Minor);
  expect(laned.length).toBeGreaterThan(0);
  for (const r of laned) expect(r.width).toBe(6);
  // Crossings on the streets near the junctions, each once.
  expect(out.crossings!.length / 3).toBeGreaterThanOrEqual(3);
  for (let i = 0; i < out.crossings!.length; i += 3) expect([1, 2]).toContain(out.crossings![i + 2]);
  expect(coverage.walks).toBeGreaterThan(0); expect(coverage.separate).toBeGreaterThan(0);
});
