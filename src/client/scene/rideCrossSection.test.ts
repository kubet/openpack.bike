import { expect, test } from "bun:test";
import * as THREE from "three";
import { TrackPath } from "../track";
import { roadConformedHeight } from "@shared/roadProfile";
import { cycleSplit, KERB_CORNER, RIDE_KERB, rideSections, SIDEWALK_BY_KIND, type RawStreets } from "@shared/rideSection";
import { AreaKind, RoadKind, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, type RouteWorld } from "@shared/routeWorld";
import { buildRideMarkings, buildRideSections, inStretches, networkStretches, networkSurfaceJoins, rideNetwork } from "./rideCrossSection";
import { roadSections } from "./roadGeometry";
import { rideDecks } from "./rideDecks";

const LIFT = .02;
/** A straight open ride along +x (so its left, positive lateral offsets, is -z), 600 m, flat. */
function straight(runs: [number, number, number][], town: boolean): TrackPath {
  const track = new TrackPath(Array.from({ length: 13 }, (_, i) => ({ x: i * 50, y: 0, z: 0 })), 600, false);
  const kind: number[] = [], half: number[] = [];
  for (const [share, k, h] of runs) for (let i = 0; i < Math.round(share * (track.samples + 1)); i++) { kind.push(k); half.push(h); }
  while (kind.length < track.samples + 1) { kind.push(kind[kind.length - 1]); half.push(half[half.length - 1]); }
  const raw: RawStreets = { kind: Int8Array.from(kind.slice(0, track.samples + 1)), half: Float32Array.from(half.slice(0, track.samples + 1)), unpaved: new Uint8Array(track.samples + 1), road: new Int32Array(track.samples + 1).fill(-1) };
  track.sections = rideSections(raw, track.length / track.samples, false, new Uint8Array(track.samples + 1).fill(town ? 1 : 0));
  track.halfWidths = track.sections.half;
  return track;
}
function world(roads: RouteWorld["roads"]): RouteWorld {
  return { version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -100, minZ: -200, maxX: 700, maxZ: 200 }, roads, rails: [], waterways: [], water: [], areas: [{ kind: AreaKind.Residential, seed: 1, rings: [[-100, -200, 700, -200, 700, 200, -100, 200]] }], buildings: [] };
}
function vertices(g: THREE.BufferGeometry | null) {
  const out: { x: number; y: number; z: number; nx: number; ny: number; nz: number; w?: number[]; pattern: number }[] = [];
  if (!g) return out;
  // The vertices triangles use.
  const p = g.getAttribute("position"), n = g.getAttribute("normal"), sf = g.getAttribute("surface"), ride = g.getAttribute("ride"), used = new Set(g.index ? Array.from(g.index.array) : []);
  for (const i of used) out.push({ x: p.getX(i), y: p.getY(i), z: p.getZ(i), nx: n.getX(i), ny: n.getY(i), nz: n.getZ(i), w: sf ? [sf.getX(i), sf.getY(i), sf.getZ(i), sf.getW(i)] : undefined, pattern: ride ? ride.getZ(i) : 0 });
  return out;
}
const ground = (lateral: number) => roadConformedHeight(0, 0, Math.abs(lateral));

test("mapped tunnels keep a floor even when both sampled route points name approach streets",()=>{
  const track=straight([[1,RoadKind.Minor,3]],true);
  track.roads=new Int32Array(track.samples+1);
  const w=world([{kind:RoadKind.Minor,width:6,ride:1,pts:[0,0,600,0]}]);
  const spans=networkStretches(track,w,[{start:201,end:214}]);
  expect(inStretches(spans,207)).toBe(false);
  expect(inStretches(spans,198)).toBe(false);
  expect(inStretches(spans,240)).toBe(true);
});

test("handoff fill cannot pierce the outer lane of a curved convex approach",()=>{
  const track=new TrackPath(Array.from({length:31},(_,i)=>({x:i*20,z:30*Math.sin(i*20/90),y:5-.001*(i*20-200)**2})),600,false);
  track.roads=new Int32Array(track.samples+1);track.halfWidths=new Float32Array(track.samples+1).fill(3.5);
  const w=world([{kind:RoadKind.Minor,width:7,ride:1,pts:[0,0,600,0]}]),tunnels=[{start:201,end:214}],joins=networkSurfaceJoins(track,w,tunnels);
  expect(joins.length).toBe(2);
  for(const [j,s,dir]of [[0,184.5,-1],[1,230.5,1]])for(let back=.5;back<=16;back+=.5)for(const lateral of [-3.5,0,3.5]){
    const p=track.positionAt(new THREE.Vector3(),s-back*dir,lateral),join=joins[j],along=(p.x-join.x)*join.tx+(p.z-join.z)*join.tz;
    expect(join.y+join.grade*along).toBeLessThanOrEqual(p.y+LIFT+.002);
  }
});

test("a kerbed town street: the kerb face stands on the ribbon edge, the sidewalk at kerb height, every face down in the ground", () => {
  const track = straight([[1, RoadKind.Tertiary, 3.25]], true), half = 3.25;
  const sections = buildRideSections(track, LIFT, null, []);
  const edges = sections.flatMap(s => vertices(s.edges)), surface = sections.flatMap(s => vertices(s.surface));
  expect(edges.length).toBeGreaterThan(0);
  // The ribbon: exactly the street's width.
  for (const v of surface.filter(v => v.x > 5 && v.x < 595)) expect(Math.abs(Math.abs(v.z) - half)).toBeLessThan(1e-3);
  // Kerb faces (facing the road) lie on the ribbon's edge; their foot is below the ground there.
  const faces = edges.filter(v => Math.abs(v.ny) < .1 && v.x > 5 && v.x < 595 && Math.sign(v.nz) === -Math.sign(v.z));
  expect(faces.length).toBeGreaterThan(100);
  for (const v of faces) { expect(Math.abs(Math.abs(v.z) - half)).toBeLessThan(1e-3); expect(v.y).toBeLessThanOrEqual(LIFT + RIDE_KERB + 1e-4); }
  expect(Math.min(...faces.map(v => v.y))).toBeLessThan(ground(half));
  // The sidewalk top is level at kerb height, a tertiary street's sidewalk out from the kerb.
  const tops = edges.filter(v => v.ny > .9);
  for (const v of tops) expect(v.y).toBeCloseTo(LIFT + RIDE_KERB, 4);
  expect(Math.max(...tops.map(v => Math.abs(v.z)))).toBeCloseTo(half + SIDEWALK_BY_KIND[RoadKind.Tertiary]!, 2);
  // The back edge reaches into the ground: nothing is left floating over it.
  const backs = edges.filter(v => Math.abs(v.ny) < .1 && Math.sign(v.nz) === Math.sign(v.z) && v.y < LIFT);
  for (const v of backs) expect(v.y).toBeLessThan(ground(Math.abs(v.z)));
});

test("a side street opens the sidewalk with a rounded kerb corner and an apron down to the painted street", () => {
  // A 6 m minor street leaving the ride's left (-z) at x = 300.
  const track = straight([[1, RoadKind.Tertiary, 3.25]], true), half = 3.25, w = world([{ kind: RoadKind.Minor, width: 6, pts: [300, 0, 300, -80] }]);
  const sections = buildRideSections(track, LIFT, rideNetwork(w), []);
  const edges = sections.flatMap(s => vertices(s.edges)), surface = sections.flatMap(s => vertices(s.surface));
  // No sidewalk over the side street's carriageway.
  for (const v of edges.filter(v => v.ny > .9)) expect(Math.abs(v.x - 300) < 2.95 && v.z < -half - .05).toBe(false);
  // The kerb turns the corner on a quarter-round of KERB_CORNER: its middle lies on the arc.
  const R = KERB_CORNER, ax = 297 - R + R * Math.SQRT1_2, az = -(half + R - R * Math.SQRT1_2);
  const arc = edges.filter(v => Math.abs(v.ny) < .1 && Math.hypot(v.x - ax, v.z - az) < .15);
  expect(arc.length).toBeGreaterThan(0);
  // The same on the far side of the mouth.
  expect(edges.some(v => Math.abs(v.ny) < .1 && Math.hypot(v.x - (600 - ax), v.z - az) < .15)).toBe(true);
  // The apron: the ride's surface carried beyond its edge across the mouth, down under the ground.
  const apron = surface.filter(v => v.z < -half - .5 && v.x > 297 && v.x < 303);
  expect(apron.length).toBeGreaterThan(0);
  for (const v of apron) expect(v.y).toBeLessThan(ground(Math.abs(v.z)));
  // The other side keeps its sidewalk straight past the junction.
  expect(edges.some(v => v.ny > .9 && v.z > half + 1 && Math.abs(v.x - 300) < 2)).toBe(true);
});

test("a change of way is a clean cut: no vertex mixes surfaces; the cycle track and footpath split at the right line", () => {
  const track = straight([[.5, RoadKind.Tertiary, 3.25], [.5, RoadKind.Cycleway, 1.1]], false);
  const surface = buildRideSections(track, LIFT, null, []).flatMap(s => vertices(s.surface));
  for (const v of surface) {
    const nonzero = v.w!.filter(x => x > 0);
    expect(nonzero.length <= 1).toBe(true);
    if (!nonzero.length) expect(v.pattern).toBe(4);   // the footpath beside the cycle track
  }
  // Well into the cycleway: red from the right edge to the split line, footpath to the left edge.
  const half = track.halfWidthAt(500), split = cycleSplit(half), at = surface.filter(v => Math.abs(v.x - 500) < 1.01);
  expect(at.some(v => v.w![1] === 1 && Math.abs(-v.z - split) < 1e-3)).toBe(true);
  expect(at.some(v => v.pattern === 4 && Math.abs(-v.z - half) < 1e-3)).toBe(true);
  expect(at.some(v => v.w![1] === 1 && Math.abs(v.z - half) < 1e-3)).toBe(true);
});

test("markings by class: none on a minor street, centre dashes on a country road, four white edges on a cycleway", () => {
  const lats = (track: TrackPath, x: number) => {
    const out = new Set<number>();
    for (const g of roadSections(track.length).map(s => buildRideMarkings(track, s, LIFT, undefined))) for (const v of vertices(g)) if (Math.abs(v.x - x) < 3) out.add(Math.round(-v.z * 10) / 10);
    return [...out].sort((a, b) => a - b);
  };
  expect(lats(straight([[1, RoadKind.Minor, 2.75]], true), 300)).toEqual([]);
  expect(lats(straight([[1, RoadKind.Tertiary, 3.25]], false), 300)).toEqual([-.1, .1]);
  const cycle = straight([[1, RoadKind.Cycleway, 1.1]], false), h = cycle.halfWidthAt(300), s = cycleSplit(h);
  const lines = lats(cycle, 300);
  for (const centre of [-(h - .21), s - .21, s + .21, h - .21]) expect(lines.some(l => Math.abs(l - centre) < .11)).toBe(true);
  // Town tertiary streets carry edge lines 0.4 m inside the kerb.
  expect(lats(straight([[1, RoadKind.Tertiary, 3.25]], true), 300).some(l => Math.abs(l - (3.25 - .4)) < .11)).toBe(true);
});

test("a network deck carries approach slabs across the terrain cells at both ends", () => {
  // Ridden street pieces 0 → 247.3 and 352.6 → 600 (network roads 0 and 2) and a ridden bridge deck
  // between them (road 1, drawn by the ride with Bridge.tsx).
  const track = straight([[1, RoadKind.Tertiary, 3.25]], false), w = world([
    { kind: RoadKind.Tertiary, width: 6.5, ride: 1, pts: [0, 0, 247.3, 0] },
    { kind: RoadKind.Tertiary, width: 6.5, ride: 1, bridge: 1, pts: [247.3, 0, 352.6, 0] },
    { kind: RoadKind.Tertiary, width: 6.5, ride: 1, pts: [352.6, 0, 600, 0] },
  ]);
  track.roads = Int32Array.from({ length: track.samples + 1 }, (_, i) => { const x = i / track.samples * 600; return x < 247.3 ? 0 : x < 352.6 ? 1 : 2; });
  track.decks = rideDecks(track, w, Array.from({ length: 13 }, (_, i) => ({ x: i * 50, z: 0 })));
  expect(track.decks.map(d => [d.road, d.first])).toEqual([[1, true]]);
  expect(Math.abs(track.decks[0].start - 247.3)).toBeLessThan(.2); expect(Math.abs(track.decks[0].end - 352.6)).toBeLessThan(.2);
  const spans = networkStretches(track, w);
  expect(spans.length).toBe(2);
  // Two terrain cells carry the curved transition; half a metre laps onto the network.
  expect(spans[0].start).toBeLessThanOrEqual(0); expect(Math.abs(spans[0].end - (247.3 - 16.5))).toBeLessThan(.2);
  expect(Math.abs(spans[1].start - (352.6 + 16.5))).toBeLessThan(.2); expect(spans[1].end).toBeGreaterThanOrEqual(600);
  expect(inStretches(spans, 100)).toBe(true); expect(inStretches(spans, 300)).toBe(false); expect(inStretches(spans, 500)).toBe(true);
  // The ribbon and its markings cover both the deck and approach slabs.
  const bridges = [{ start: 247.3, end: 352.6 }];
  const surface = buildRideSections(track, LIFT, rideNetwork(w), bridges, undefined, spans).flatMap(s => vertices(s.surface));
  expect(surface.length).toBeGreaterThan(0);
  for (const v of surface) { expect(v.x).toBeGreaterThan(230.8 - .2); expect(v.x).toBeLessThan(369.1 + .2); }
  // ...all of it, to its ends.
  expect(Math.min(...surface.map(v => v.x))).toBeLessThan(230.8 + .2); expect(Math.max(...surface.map(v => v.x))).toBeGreaterThan(369.1 - .2);
  const marks = roadSections(track.length).flatMap(section => vertices(buildRideMarkings(track, section, LIFT, undefined, spans)));
  for (const v of marks) { expect(v.x).toBeGreaterThan(247.3 - 18.5); expect(v.x).toBeLessThan(352.6 + 18.5); }
  // Without network roads (older data) the ride draws its whole road.
  track.roads = null;
  expect(networkStretches(track, w)).toEqual([]);
});
