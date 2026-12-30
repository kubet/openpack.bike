import { expect, test } from "bun:test";
import { TrackPath } from "../track";
import { RoadKind, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, type RouteWorld } from "@shared/routeWorld";
import { deckSpans, rideDecks } from "./rideDecks";
import { BRIDGE_PROFILE, sampleBridge } from "./bridgeProfile";
import { bridgeTerrainWeights, deckEndAt, deckEndWeight } from "../terrainPipeline";

test("terrain clearance retains exact mapped endpoints between support samples",()=>{
  const weights=bridgeTerrainWeights([0,10,20,30,40,50],[{start:12,end:38}])!;
  expect(weights[2]).toBe(1);expect(weights[3]).toBe(1);
  expect(deckEndAt(weights[1])).toBeCloseTo(.8,4);expect(deckEndAt(weights[4])).toBeCloseTo(.8,4);
  expect(weights[0]).toBe(0);expect(weights[5]).toBe(0);
});
import { structureSpans } from "../../server/roadProfileFit";
import { createRouteCurve, curveStations } from "@shared/routeCurve";

const world = (roads: RouteWorld["roads"]): RouteWorld => ({ version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -100, minZ: -300, maxX: 700, maxZ: 300 }, roads, rails: [], waterways: [], water: [], areas: [], buildings: [] });

test("decks are found exactly where the mapped decks end, a short one between route points too; a second pass is not the first", () => {
  // Out along x to 600 and back 5 m to the side over the same short deck (a 4 m culvert at 301–305).
  const controls = [...Array.from({ length: 13 }, (_, i) => ({ x: i * 50, y: 0, z: 0 })), { x: 600, y: 0, z: 1 }, ...Array.from({ length: 12 }, (_, i) => ({ x: 550 - i * 50, y: 0, z: 1 }))];
  const track = new TrackPath(controls, 0, false);
  const length = track.curve.getLength(), open = new TrackPath(controls, length, false);
  const decks = rideDecks(open, world([{ kind: RoadKind.Tertiary, width: 6.5, ride: 1, bridge: 1, pts: [301, .5, 305, .5] }]), controls);
  expect(decks.length).toBe(2);
  expect(decks[0].first).toBe(true); expect(decks[1].first).toBe(false);
  for (const d of decks) expect(d.end - d.start).toBeCloseTo(4, 0);
  expect(Math.abs(decks[0].start - 301)).toBeLessThan(.3);
  expect(deckSpans(decks).length).toBe(2);
});

test("a flush deck is as wide at its ends as along it (no approach flare)", () => {
  const track = new TrackPath(Array.from({ length: 13 }, (_, i) => ({ x: i * 50, y: 0, z: 0 })), 600, false);
  const span = { start: 200, end: 260, floorY: -10, core: { start: 200, end: 260 } };
  const flush = sampleBridge(track, span, true), flared = sampleBridge(track, span);
  expect(flush[0].deckHalf).toBeCloseTo(flush[15].deckHalf, 5); expect(flush[0].deckLift).toBeCloseTo(flush[15].deckLift, 5);
  expect(flared[0].deckHalf).toBeGreaterThan(flared[15].deckHalf + 1);
});

test("a flush deck's approach slabs narrow off the structure to the way they land on", () => {
  const track = new TrackPath(Array.from({ length: 13 }, (_, i) => ({ x: i * 50, y: 0, z: 0 })), 600, false);
  const span = { start: 200, end: 260, floorY: -10, core: { start: 216, end: 244 } }, samples = sampleBridge(track, span, true);
  const at = (s: number) => samples.reduce((a, b) => Math.abs(b.s - s) < Math.abs(a.s - s) ? b : a);
  // On the structure: its shoulders; at each end: the way's own width and a 10 cm lap; eased between.
  for (const s of [216, 230, 244]) expect(at(s).deckHalf).toBeCloseTo(at(s).half + BRIDGE_PROFILE.shoulder, 5);
  for (const s of [200, 260]) expect(at(s).deckHalf).toBeCloseTo(at(s).half + .1, 5);
  expect(at(208).deckHalf).toBeGreaterThan(at(200).deckHalf); expect(at(208).deckHalf).toBeLessThan(at(216).deckHalf);
});

test("a deck's exact end rides on the terrain weight of the point past it, which weighs the ground as none", () => {
  for (const f of [0, .3, 1]) { expect(deckEndWeight(f)).toBeLessThan(0); expect(Math.abs(deckEndWeight(f))).toBeLessThan(1e-3); expect(deckEndAt(deckEndWeight(f))).toBeCloseTo(f, 5); }
  expect(Number.isNaN(deckEndAt(.5))).toBe(true);
});

test("structure spans lie at the route curve's stations, not the control polyline's", () => {
  // A route that bends: its curve is longer than the polyline, unevenly.
  const pts = [[0, 0], [40, 0], [60, 30], [60, 70], [100, 90], [160, 90]].map(([x, z]) => ({ x, y: 0, z, bridge: false, tunnel: false }));
  pts[4].bridge = true; pts[5].bridge = true;
  const curve = createRouteCurve(pts, false), length = curve.getLength(), stations = curveStations(curve, pts.length, false);
  const exact = structureSpans(pts, false, length, "bridge", stations)[0], drifted = structureSpans(pts, false, length, "bridge")[0];
  expect(exact.start).toBeCloseTo(stations[3], 1); expect(exact.end).toBeCloseTo(stations[5], 1);
  expect(Math.abs(drifted.start - stations[3])).toBeGreaterThan(.1);
});
