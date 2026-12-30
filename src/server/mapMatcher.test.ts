import { expect, test } from "bun:test";
import { RoadKind } from "@shared/routeWorld";
import { RoadGraph } from "./roadGraph";
import { closeLoop, matchRoute, removeSpurs, simplifyRuns, turning, withoutDetours, withoutKnots, type PathPoint } from "./mapMatcher";
import { unmappedWays } from "./rideNetwork";

const way = (kind: RoadKind, extra: Partial<{ bridge: boolean; unpaved: boolean }> = {}) => ({ kind, width: kind === RoadKind.Tertiary ? 6.5 : 2, bridge: false, tunnel: false, unpaved: false, layer: 0, ...extra });
/** Seeded noise in [-.5, .5). */
function noise(seed: number) { let s = seed; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 - .5; }; }

/**
 * A town street as OSM maps it: the carriageway along z = 0 (x 0..600), a sidewalk 6 m north and a
 * cycle track 9 m south as their own ways, joined to the street by short links every 100 m, and a
 * side street turning south at x = 400.
 */
function townStreet() {
  const g = new RoadGraph(), every = (z: number) => Array.from({ length: 7 }, (_, i) => [i * 100, z]).flat();
  // Mapped with a node at every link (as OSM joins them).
  g.addPolyline(every(0), way(RoadKind.Tertiary));
  g.addPolyline(every(6), way(RoadKind.Footway));
  g.addPolyline(every(-9), way(RoadKind.Cycleway));
  for (let x = 0; x <= 600; x += 100) { g.addPolyline([x, 0, x, 6], way(RoadKind.Footway)); g.addPolyline([x, 0, x, -9], way(RoadKind.Cycleway)); }
  g.addPolyline([400, 0, 400, -300], way(RoadKind.Tertiary));
  g.repair();
  return g;
}
const length = (p: readonly { x: number; z: number }[]) => { let d = 0; for (let i = 1; i < p.length; i++) d += Math.hypot(p[i].x - p[i - 1].x, p[i].z - p[i - 1].z); return d; };

test("a forest footway remains a mapped candidate with lateral GPS drift", () => {
  const g = new RoadGraph();
  g.addPolyline([0, 0, 600, 0], way(RoadKind.Footway, { unpaved: true })); g.repair();
  const match = matchRoute(g, Array.from({ length: 50 }, (_, i) => ({ x: 6 + i * 12, z: 19 })), false);
  expect(match.matchedFraction).toBe(1);
  expect(match.points.every(p => Math.abs(p.z) < .01)).toBe(true);
});
/** Sideways zig-zag of a path (degrees): total turning minus the net turn, over the whole path. */
const zig = (p: readonly { x: number; z: number }[]) => { const pts = p.flatMap(q => [q.x, q.z]); const a = Math.atan2(p[1].z - p[0].z, p[1].x - p[0].x), b = Math.atan2(p.at(-1)!.z - p.at(-2)!.z, p.at(-1)!.x - p.at(-2)!.x); let net = Math.abs(b - a); if (net > Math.PI) net = 2 * Math.PI - net; return (turning(pts) - net) * 180 / Math.PI; };

test("noisy GPS along a street with a mapped sidewalk and cycle track stays on the street, then turns", () => {
  const g = townStreet(), n = noise(7), gps: { x: number; z: number }[] = [];
  // GPS wandering ±4 m round the street and drifting toward the sidewalk now and then.
  for (let x = 5; x < 400; x += 9) gps.push({ x, z: n() * 8 + (x % 150 < 50 ? 2.5 : 0) });
  for (let z = -5; z > -250; z -= 9) gps.push({ x: 400 + n() * 8, z });
  const match = matchRoute(g, gps, false);
  expect(match.matchedFraction).toBe(1);
  // One way throughout: every point on the street or the side street (never on the sidewalk or track).
  for (const p of match.points) expect(Math.min(Math.abs(p.z), Math.abs(p.x - 400))).toBeLessThan(.01);
  // No zig-zag and no hook: the only turn is the one at the junction.
  const straight = match.points.filter(p => p.x < 395);
  expect(zig(straight)).toBeLessThan(1);
  expect(Math.abs(length(match.points) - (400 - 5 + 250 - 5))).toBeLessThan(20);
  // Every point knows its graph segment: each edge lies on the segment it names, none off the graph.
  expect(segmentsTrue(g, match.points)).toBe(true);
  expect(match.points.every(p => (p.segment ?? -1) >= 0)).toBe(true);
});

/** Every edge lies on the segment its end point names (both ends within 5 cm of it). */
function segmentsTrue(g: RoadGraph, points: readonly PathPoint[]) {
  return points.every((p, i) => { const s = p.segment ?? -1; if (s < 0) return true; const a = points[Math.max(0, i - 1)]; return g.distance(s, p.x, p.z).d < .05 && g.distance(s, a.x, a.z).d < .05; });
}

test("a ride moving from the street onto the cycle track crosses where it does, not via a junction and back", () => {
  // Street and track joined only at x = 0 and x = 300: the rider leaves the street at x ≈ 150
  // (a crossing the map lacks). The graph route would go back to x = 0 or on to x = 300 and
  // return (a hook); the match steps straight across instead.
  const g = new RoadGraph();
  g.addPolyline([0, 0, 300, 0], way(RoadKind.Tertiary));
  g.addPolyline([0, -9, 300, -9], way(RoadKind.Cycleway));
  g.addPolyline([0, 0, 0, -9], way(RoadKind.Cycleway)); g.addPolyline([300, 0, 300, -9], way(RoadKind.Cycleway));
  g.repair();
  const n = noise(11), gps: { x: number; z: number }[] = [];
  for (let x = 10; x < 150; x += 8) gps.push({ x, z: n() * 3 });
  for (let x = 150; x < 290; x += 8) gps.push({ x, z: -9 + n() * 3 });
  const match = matchRoute(g, gps, false);
  // Always moving forward (east): no stretch runs back west.
  for (let i = 1; i < match.points.length; i++) expect(match.points[i].x - match.points[i - 1].x).toBeGreaterThan(-.5);
  expect(length(match.points)).toBeLessThan(290 + 20);
  expect(match.points.some(p => Math.abs(p.z + 9) < .01)).toBe(true);
  // The step across is the one edge off the graph: it becomes a short path joining street and track.
  expect(segmentsTrue(g, match.points)).toBe(true);
  expect(match.points.filter(p => p.segment === -1).length).toBe(1);
  const { ways } = unmappedWays(g, match.points, false);
  expect(ways.length).toBe(1); expect(ways[0].kind).toBe(RoadKind.Path);
  expect(Math.abs(ways[0].pts[1])).toBeLessThan(.01); expect(Math.abs(ways[0].pts[3] + 9)).toBeLessThan(.01);
});

test("hops never join a bridge: a deck over the street is entered at its mapped end", () => {
  const g = new RoadGraph();
  g.addPolyline([0, 0, 300, 0], way(RoadKind.Tertiary));
  // A footbridge crossing high over the street (not connected to it), reached from x = 0.
  g.addPolyline([0, 0, 0, -30, 150, -30], way(RoadKind.Footway));
  g.addPolyline([150, -30, 150, 30], way(RoadKind.Footway, { bridge: true }));
  g.repair();
  const gps: { x: number; z: number }[] = [];
  for (let x = 120; x < 150; x += 8) gps.push({ x, z: 0 });
  for (let z = -2; z < 28; z += 8) gps.push({ x: 150, z });
  const match = matchRoute(g, gps, false);
  // The street point and the deck are never joined by a straight step across levels.
  for (let i = 1; i < match.points.length; i++) {
    const a = match.points[i - 1], b = match.points[i];
    expect(!a.bridge && b.bridge && Math.hypot(b.x - a.x, b.z - a.z) > 2 && Math.abs(a.z) < .01 && Math.abs(b.x - 150) < .01 && b.z > -25).toBe(false);
  }
});

test("detours the GPS never made are cut; ones it made stay", () => {
  // West along z = 0, a 20 m hook out to x = -20 and back along z = 2, then north.
  const P = (x: number, z: number): PathPoint => ({ x, z, bridge: false, tunnel: false });
  const path = [P(40, 0), P(20, 0), P(0, 0), P(-20, 0), P(-20, 2), P(0, 2), P(1, 2), P(1, 30)];
  const sampleOf = [0, 1, 2, 2, 2, 3, 3, 4];
  const gps = [{ x: 40, z: 0 }, { x: 20, z: 1 }, { x: 2, z: 1 }, { x: 1, z: 12 }, { x: 1, z: 30 }];
  const cut = withoutDetours(path, sampleOf, gps).points;
  expect(cut.some(p => p.x === -20)).toBe(false);
  // The same loop with GPS out at its far end (a real turnaround) is kept.
  const kept = withoutDetours(path, sampleOf, [...gps.slice(0, 2), { x: -19, z: 1 }, { x: 0, z: 2 }, { x: 1, z: 30 }]).points;
  expect(kept.some(p => p.x === -20)).toBe(true);
});

test("a U-turn ridden on a footway beside the street keeps its far end", () => {
  // Out along a street from a junction at x = 0 to x = 42 and back, the GPS on a footway 10 m beside
  // it: no sample within 6 m of the far end, but the GPS turns back there (the route turned 42 m short).
  const P = (x: number): PathPoint => ({ x, z: 0, bridge: false, tunnel: false });
  const xs = [-24, -12, 0, 12, 24, 36, 42, 30, 18, 6, 0, -6, -18, -30], path = xs.map(P);
  const sampleOf = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 10, 11, 12];
  const beside = (z: number) => xs.filter((_, i) => i !== 10).map(x => ({ x, z }));
  const far = (z: number, recorded?: { x: number; z: number }[]) => Math.max(...withoutDetours(path, sampleOf, beside(z), recorded).points.map(p => p.x));
  expect(far(10, beside(10))).toBe(42);
  expect(far(13, beside(13))).toBe(42);
  // A route that never turns back (no recorded GPS given: its ride cuts every hook): cut as before.
  expect(far(10)).toBe(0);
  // 20 m off (further than a way beside a street): a detour, cut as before.
  expect(far(20, beside(20))).toBe(0);
  // A loop's hop back to its start is no turn back: without the samples after the tip, cut.
  expect(far(10, beside(10).slice(0, 7))).toBe(0);
});

test("an out-and-back on one street turns where the GPS turned", () => {
  // Out along the street 3 m north of it, a U-turn at x = 250 (between its nodes), back 3 m south:
  // both legs match the street. Spurs were cut a sample a leg a pass: the turn came 47 m short.
  const g = townStreet(), gps: { x: number; z: number }[] = [];
  for (let x = 5; x <= 250; x += 10) gps.push({ x, z: 3 });
  for (let k = 1; k < 6; k++) gps.push({ x: 250 + 3 * Math.sin(Math.PI * k / 6), z: 3 * Math.cos(Math.PI * k / 6) });
  for (let x = 250; x >= 5; x -= 10) gps.push({ x, z: -3 });
  for (const closed of [false, true]) {
    const match = matchRoute(g, gps, closed);
    expect(Math.max(...match.points.map(p => p.x))).toBeGreaterThan(247);
    expect(match.points.every(p => Math.abs(p.z) < .01)).toBe(true);
  }
});

test("spurs the GPS never made are cut; a turn it made stays", () => {
  const P = (x: number, z: number): PathPoint => ({ x, z, bridge: false, tunnel: false });
  // East along a street, a 5 m spike into a side street the GPS passes straight by.
  const spike = [P(0, 0), P(12, 0), P(24, 0), P(24, -5), P(25, 0), P(36, 0), P(48, 0)];
  const by = [0, 12, 24, 36, 48].map(x => ({ x, z: 1 }));
  expect(removeSpurs(spike, { sampleOf: [0, 1, 2, 2, 3, 3, 4], samples: by }).some(p => p.z === -5)).toBe(false);
  // Out to x = 48 and back (the GPS 4 m either side): the turn stays; without the GPS it goes.
  const turn = [P(0, 0), P(12, 0), P(24, 0), P(36, 0), P(48, 0), P(37, 0), P(25, 0), P(13, 0), P(1, 0)];
  const ride = [...[0, 12, 24, 36, 48].map(x => ({ x, z: 4 })), ...[37, 25, 13, 1].map(x => ({ x, z: -4 }))];
  expect(removeSpurs(turn, { sampleOf: turn.map((_, i) => i), samples: ride }).map(p => p.x)).toEqual(turn.map(p => p.x));
  expect(Math.max(...removeSpurs(turn).map(p => p.x))).toBeLessThan(48);
  // The GPS 8 m either side (a footway beside the road) turns on the tip's line across it: kept.
  const beside = [...[0, 12, 24, 36, 48].map(x => ({ x, z: 8 })), ...[37, 25, 13, 1].map(x => ({ x, z: -8 }))];
  expect(removeSpurs(turn, { sampleOf: turn.map((_, i) => i), samples: beside }).map(p => p.x)).toEqual(turn.map(p => p.x));
  // The GPS turned back 30 m before the matched tip: the tip goes.
  const short = [{ x: 0, z: 4 }, { x: 12, z: 4 }, { x: 18, z: 0 }, { x: 12, z: -4 }, { x: 0, z: -4 }];
  expect(Math.max(...removeSpurs(turn, { sampleOf: [0, 1, 2, 2, 2, 2, 2, 3, 4], samples: short }).map(p => p.x))).toBeLessThan(48);
  // GPS zig-zagging 10 m across the street by a side street never turns back along the spike into it.
  const side = [P(0, 0), P(12, 0), P(24, 0), P(24, -10), P(24, 0), P(36, 0), P(48, 0)];
  const zigzag = [0, 12, 24, 36, 48].map((x, i) => ({ x, z: i % 2 ? -5 : 5 }));
  expect(removeSpurs(side, { sampleOf: [0, 1, 2, 2, 2, 3, 4], samples: zigzag }).some(p => p.z === -10)).toBe(false);
  // GPS wobbling 3 m into a side street and 6 m back out falls short of SPUR_BACK: no turn.
  const nook = [P(0, 0), P(12, 0), P(24, 0), P(24, -8), P(24, 0), P(36, 0), P(48, 0)];
  const wobble = [{ x: 0, z: 1 }, { x: 12, z: 1 }, { x: 24, z: 7 }, { x: 24, z: -3 }, { x: 24, z: 3 }, { x: 36, z: 1 }, { x: 48, z: 1 }];
  expect(removeSpurs(nook, { sampleOf: nook.map((_, i) => i), samples: wobble }).some(p => p.z === -8)).toBe(false);
});

test("closing a loop cuts spurs only where the closing way joins", () => {
  // A street with a node every 10 m; the loop runs out to x = 200 and back, ending 10 m short of
  // its start: the closing way joins there. The turn at x = 200 (kept with its GPS) stays.
  const g = new RoadGraph();
  g.addPolyline(Array.from({ length: 31 }, (_, i) => [i * 10, 0]).flat(), way(RoadKind.Tertiary)); g.repair();
  const P = (x: number): PathPoint => ({ x, z: 0, bridge: false, tunnel: false });
  const path = [...Array.from({ length: 20 }, (_, i) => P(i * 10)), P(200), P(195), ...Array.from({ length: 18 }, (_, i) => P(180 - i * 10))];
  const closed = closeLoop(path, g, () => 1);
  expect(closed.some(p => p.x === 200)).toBe(true);
  expect(closed.slice(0, path.length - 1)).toEqual(path.slice(0, -1));
});

test("simplification keeps street geometry straight and structure ends exact", () => {
  const P = (x: number, z: number, bridge = false): PathPoint => ({ x, z, bridge, tunnel: false });
  const out = simplifyRuns([P(0, 0), P(10, .1), P(20, -.1), P(30, 0), P(40, 0, true), P(50, 0, true), P(60, 5)]);
  expect(out.map(p => p.x)).toEqual([0, 30, 40, 50, 60]);
});

test("a knot through a cluster of tiny ways is cut to the shortest way when the GPS lies along it", () => {
  // Street east to a junction A (50, 0), a service road north from it through C (50, 3); a cycle
  // track A → B and a footway B → C make a small triangle beside the junction.
  const knot = (bx: number, bz: number, gpsAtB: { x: number; z: number }) => {
    const g = new RoadGraph();
    g.addPolyline([0, 0, 50, 0], way(RoadKind.Tertiary));
    g.addPolyline([50, 0, 50, 3, 50, 100], way(RoadKind.Service));
    g.addPolyline([50, 0, bx, bz], way(RoadKind.Cycleway));
    g.addPolyline([bx, bz, 50, 3], way(RoadKind.Footway));
    g.repair();
    const on = (ax: number, az: number, cx: number, cz: number) => { for (let s = 0; s < g.segmentCount; s++) if (g.distance(s, ax, az).d < .01 && g.distance(s, cx, cz).d < .01) return s; return -1; };
    const P = (x: number, z: number, from: [number, number]): PathPoint => ({ x, z, bridge: false, tunnel: false, segment: on(from[0], from[1], x, z) });
    const path = [P(0, 0, [0, 0]), P(50, 0, [0, 0]), P(bx, bz, [50, 0]), P(50, 3, [bx, bz]), P(50, 40, [50, 3]), P(50, 80, [50, 40])];
    const gps = [{ x: 0, z: 0 }, { x: 25, z: 0 }, { x: 49, z: 0 }, gpsAtB, { x: 50, z: 20 }, { x: 50, z: 40 }, { x: 50, z: 80 }];
    return withoutKnots(g, path, [0, 2, 3, 3, 5, 6], gps).points;
  };
  // GPS noise near B (4 m off the direct way): the triangle goes, the ride turns straight north.
  const cut = knot(54, -1.5, { x: 52, z: 1 });
  expect(cut.some(p => p.x === 54)).toBe(false);
  expect(cut.map(p => [p.x, p.z])).toEqual([[0, 0], [50, 0], [50, 3], [50, 40], [50, 80]]);
  // The rider really went round by B (GPS out there): kept.
  const kept = knot(58, -6, { x: 57.5, z: -5.5 });
  expect(kept.some(p => p.x === 58)).toBe(true);
});

test("a turn beside a knot is judged by the samples the knot's way stands for", () => {
  // Out east along a street (a node every 10 m), the GPS 2 m north of it, its apex at x = 103.6 between
  // samples, back 2 m south. A knot straightens the way back from the turn: its points hold samples
  // from its start's to its end's, so the turn is judged with the GPS that came back (cut to 90 when
  // they held the start's only). With a step back on the way out, a knot before the turn: judged from
  // the GPS before it (cut to 90 when they held the end's).
  const g = new RoadGraph();
  g.addPolyline(Array.from({ length: 21 }, (_, i) => [i * 10, 0]).flat(), way(RoadKind.Tertiary)); g.repair();
  const tip = (stepBack: boolean) => {
    const gps: { x: number; z: number }[] = [];
    for (let x = 0; x < 103.6; x += 2) { gps.push({ x, z: 2 }); if (stepBack && x === 90) gps.push({ x: 86, z: 2 }, { x: 90, z: 2 }); }
    gps.push({ x: 103.6, z: 0 });
    for (let x = 101.6; x >= 0; x -= 2) gps.push({ x, z: -2 });
    return Math.max(...matchRoute(g, gps, false).points.map(p => p.x));
  };
  for (const stepBack of [false, true]) { expect(tip(stepBack)).toBeGreaterThan(95); expect(tip(stepBack)).toBeLessThan(103.6); }
});

test("a spike's GPS runs on one sample past its next point's own, however many a knot's point stands for", () => {
  // Out east to the GPS's turn at x = 36-38 and back. The path overshoots to 46 (no GPS there: the first
  // pass cuts it), then comes back by a knot's point at 30 standing for samples 5..9; the second pass
  // judges the turn at 36 by them. The GPS 12 m back at sample 8 (one past the knot point's own 5, and
  // SPUR_SLACK) keeps it; back only at sample 9 (slow, 7-9 m back till then): cut, to the turn at 30.
  const P = (x: number): PathPoint => ({ x, z: 0, bridge: false, tunnel: false });
  const path = [0, 12, 24, 36, 46, 30, 12, 0].map(P);
  const tip = (xs: number[]) => {
    const n = xs.length, sampleOf = [0, 1, 2, 3, 4, 5, n - 2, n - 1], sampleTo = [0, 1, 2, 3, 4, 9, n - 2, n - 1];
    return Math.max(...removeSpurs(path, { sampleOf, sampleTo, samples: xs.map(x => ({ x, z: 0 })) }).map(p => p.x));
  };
  expect(tip([0, 12, 24, 36, 38, 37, 29, 28, 24, 12, 0])).toBe(36);
  expect(tip([0, 12, 24, 36, 38, 37, 29, 28, 27, 24, 12, 0])).toBe(30);
});

test("GPS leaving the mapped ways rides off the map instead of turning back to reach a street", () => {
  // A footway east to its dead end at (100, 0); a service road north from (60, 0). The rider goes
  // on north-east across ground the map has nothing on.
  const g = new RoadGraph();
  g.addPolyline([0, 0, 60, 0, 100, 0], way(RoadKind.Footway));
  g.addPolyline([60, 0, 60, -120], way(RoadKind.Service));
  g.repair();
  const gps: { x: number; z: number }[] = [];
  for (let x = 5; x <= 100; x += 9) gps.push({ x, z: 0 });
  for (let k = 1; k <= 8; k++) gps.push({ x: 100 + k * 7, z: -k * 7 });
  const match = matchRoute(g, gps, false);
  // Never back west, never onto the service road; the last stretch is off the graph.
  for (let i = 1; i < match.points.length; i++) expect(match.points[i].x - match.points[i - 1].x).toBeGreaterThan(-.5);
  expect(match.points.some(p => Math.abs(p.x - 60) < .01 && p.z < -1)).toBe(false);
  expect(match.points.at(-1)!.segment).toBe(-1); expect(match.points.at(-1)!.x).toBeGreaterThan(150);
  const { ways } = unmappedWays(g, match.points, false);
  expect(ways.length).toBe(1); expect(ways[0].kind).toBe(RoadKind.Path);
  expect(ways[0].pts[0]).toBeCloseTo(100, 1); expect(ways[0].pts[1]).toBeCloseTo(0, 1);
});

test("off the map, the ride never steps onto a bridge deck from the side", () => {
  // A footway ends at (0, 0); a viaduct deck runs north-east 15 m away, mapped from its ramp far back
  // (a bridge from (-100, 60) to (100, -40)); GPS goes from the footway end across onto the deck line.
  const g = new RoadGraph();
  g.addPolyline([-60, 0, 0, 0], way(RoadKind.Footway));
  g.addPolyline([-100, 60, -40, 30], way(RoadKind.Tertiary));
  g.addPolyline([-40, 30, 100, -40], way(RoadKind.Tertiary, { bridge: true }));
  g.repair();
  const gps: { x: number; z: number }[] = [];
  for (let x = -55; x <= 0; x += 9) gps.push({ x, z: 0 });
  for (let k = 1; k <= 10; k++) gps.push({ x: k * 9, z: -k * 3 - 2 });
  const match = matchRoute(g, gps, false);
  // No edge joins a point off the deck to a point on it except at the deck's mapped end.
  for (let i = 1; i < match.points.length; i++) {
    const a = match.points[i - 1], b = match.points[i];
    if (b.bridge && !a.bridge) expect(Math.hypot(a.x + 40, a.z - 30)).toBeLessThan(.5);
  }
});
