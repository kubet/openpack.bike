import { expect, test } from "bun:test";
import { hookFreeIndices, riddenRoute, turnsBackWide, withoutHooks } from "./routeHooks";
import { validateImportedRoute } from "./importedRoute";
import type { MapData } from "./mapFormat";

const line = (n: number, step = 4) => Array.from({ length: n }, (_, i) => ({ x: i * step, y: 0, z: 0 }));

test("a hook into a side street is cut; a straight road and a hairpin stay", () => {
  // Along x, a 9 m hook up a side street at x = 40 (out and back), then on along x.
  const hook = [...line(11), { x: 44, y: 0, z: 4.5 }, { x: 44, y: 0, z: 9 }, { x: 42, y: 0, z: 4 }, ...line(10).map(p => ({ ...p, x: 44 + p.x }))];
  const keep = hookFreeIndices(hook);
  expect(keep.length).toBe(hook.length - 3);
  expect(hookFreeIndices(line(40))).toHaveLength(40);
  // A hairpin whose legs are 12 m apart is a real road.
  const hairpin = [...line(10), ...Array.from({ length: 9 }, (_, k) => ({ x: 36 + 6 * Math.sin(Math.PI * (k + 1) / 10), y: 0, z: 6 - 6 * Math.cos(Math.PI * (k + 1) / 10) })), ...line(10).map(p => ({ ...p, x: 36 - p.x, z: 12 }))];
  expect(hookFreeIndices(hairpin)).toHaveLength(hairpin.length);
});

test("stations on the route move with the road when a hook is cut", () => {
  const cp = [...line(11), { x: 44, y: 0, z: 4.5 }, { x: 44, y: 0, z: 9 }, { x: 42, y: 0, z: 4 }, ...line(40).map(p => ({ ...p, x: 44 + p.x }))];
  let length = 0; for (let i = 1; i < cp.length; i++) length += Math.hypot(cp[i].x - cp[i - 1].x, cp[i].z - cp[i - 1].z);
  const map = { closed: false, length, controlPoints: cp, meta: { name: "t", description: "", seed: 1, biome: "alpine", weather: "sunny", segments: [{ id: "a", name: "a", startS: 20, endS: length - 10, kind: "kom" }] } } as unknown as MapData;
  const out = withoutHooks(map);
  expect(out.controlPoints.length).toBe(cp.length - 3);
  expect(out.length).toBeLessThan(length - 15);
  // Before the hook, stations stay; after it, they shorten by the hook's detour.
  expect(out.meta.segments![0].startS).toBeCloseTo(20, 0);
  expect(out.meta.segments![0].endS).toBeCloseTo(out.length - 10, 0);
  expect(withoutHooks({ ...map, controlPoints: line(40) })).toBeTruthy();
});

test("an out-and-back's turn is road on a route saved since: the rider rides to it", () => {
  // Out 160 m along x and back on the same points (an imported out-and-back, its passes made one).
  const out = line(41), back = out.slice(0, -1).reverse(), there = [...out, ...back];
  expect(hookFreeIndices(there, { keepTurns: true })).toHaveLength(there.length);
  // Back on the other side of the road, 3 m over.
  expect(hookFreeIndices([...out, ...back.map(p => ({ ...p, z: 3 }))], { keepTurns: true })).toHaveLength(there.length);
  // A route saved before rides its turn cut, as it always has, but never two points on one spot.
  const before = hookFreeIndices(there).map(i => there[i]);
  expect(before.length).toBeLessThan(there.length);
  for (let i = 1; i < before.length; i++) expect(Math.hypot(before[i].x - before[i - 1].x, before[i].z - before[i - 1].z)).toBeGreaterThan(.01);
  // An 8 m overshoot at a 150° corner is a hook all the same.
  const turn = Array.from({ length: 10 }, (_, k) => ({ x: 40 - 4 * (k + 1) * Math.cos(Math.PI / 6), y: 0, z: 4 * (k + 1) * Math.sin(Math.PI / 6) }));
  const corner = [...line(11), { x: 44, y: 0, z: 0 }, { x: 48, y: 0, z: 0 }, { x: 44, y: 0, z: .5 }, { x: 40.2, y: 0, z: .3 }, ...turn];
  expect(hookFreeIndices(corner, { keepTurns: true })).toEqual(hookFreeIndices(corner));
  expect(hookFreeIndices(corner).length).toBeLessThan(corner.length - 2);
});

test("a missed turn's stub is cut though the route then heads back: its road leaves at an angle", () => {
  // Along x to a junction at 0, 18 m on past it and back, then off at 160°.
  const leave = Array.from({ length: 20 }, (_, k) => ({ x: -4 * (k + 1) * Math.cos(Math.PI / 9), y: 0, z: .5 + 4 * (k + 1) * Math.sin(Math.PI / 9) }));
  const stub = [...line(21).map(p => ({ ...p, x: p.x - 80 })), { x: 6, y: 0, z: 0 }, { x: 12, y: 0, z: 0 }, { x: 18, y: 0, z: 0 }, { x: 12, y: 0, z: .5 }, { x: 6, y: 0, z: .5 }, { x: .5, y: 0, z: .5 }, ...leave];
  expect(hookFreeIndices(stub, { keepTurns: true })).toEqual(hookFreeIndices(stub));
  expect(hookFreeIndices(stub).length).toBeLessThan(stub.length - 3);
});

test("a turn back too wide to be a hook is found: up to 25 m across, the legs running back alongside", () => {
  // Out 200 m along x, a U-turn w m across, back w m over.
  const uTurn = (w: number) => [...line(51), ...Array.from({ length: 7 }, (_, k) => ({ x: 200 + w / 2 * Math.sin(Math.PI * (k + 1) / 8), y: 0, z: w / 2 - w / 2 * Math.cos(Math.PI * (k + 1) / 8) })), ...line(51).reverse().map(p => ({ ...p, z: w }))];
  for (const w of [8, 12, 20]) {
    expect(hookFreeIndices(uTurn(w))).toHaveLength(uTurn(w).length);
    expect(turnsBackWide(uTurn(w))).toBe(true);
  }
  // Legs 30 m apart are two roads; a straight road, a circuit and a 150° corner turn back nowhere.
  expect(turnsBackWide(uTurn(30))).toBe(false);
  expect(turnsBackWide(line(100))).toBe(false);
  expect(turnsBackWide(Array.from({ length: 80 }, (_, i) => ({ x: 150 * Math.cos(i / 80 * 2 * Math.PI), y: 0, z: 150 * Math.sin(i / 80 * 2 * Math.PI) })), true)).toBe(false);
  expect(turnsBackWide([...line(51), ...Array.from({ length: 50 }, (_, k) => ({ x: 200 - 4 * (k + 1) * Math.cos(Math.PI / 6), y: 0, z: 4 * (k + 1) * Math.sin(Math.PI / 6) }))])).toBe(false);
});

test("a stored route rides as it always has; one marked as saved since keeps its turns", () => {
  const out = line(41), cp = [...out, ...out.slice(0, -1).reverse()];
  let length = 0; for (let i = 1; i < cp.length; i++) length += Math.hypot(cp[i].x - cp[i - 1].x, cp[i].z - cp[i - 1].z);
  const map = { closed: true, length, controlPoints: cp, meta: { name: "t", description: "", seed: 1, biome: "alpine", weather: "sunny", imported: { format: "gpx", sourcePoints: cp.length, warnings: [] } } } as unknown as MapData;
  const before = riddenRoute(map);
  expect(before.controlPoints).toEqual(withoutHooks(map).controlPoints);
  expect(before.controlPoints.length).toBeLessThan(cp.length);
  expect(riddenRoute({ ...map, meta: { ...map.meta, imported: { ...map.meta.imported!, turns: true } } }).controlPoints).toHaveLength(cp.length);
});

test("a crafted upload of 20,000 points is checked and cut in a moment: the work is its road's, not its points'", () => {
  // As an upload may send them (the most a route holds, 1-2 cm apart): a 431 m knot 0.5 m across, a
  // 383 m zigzag 1 m wide, a straight line and a gentle curve, then on. Every pair of points within 40 m
  // of road was tested: 8,000 held the server's one thread 3.6 minutes, then 0.6 s; 20,000 still 8-9 s;
  // then the line 0.3 s to check and as long to serve.
  const knot = (i: number) => { const t = i % 80; return { x: (t < 40 ? t : 80 - t) * .0125, y: 0, z: .001 + i * .0001 }; };
  const zigzag = (i: number) => { const t = i % 198; return { x: (t < 99 ? t : 198 - t) * .0101, y: 0, z: .01 + i * .0101 * .0067 }; };
  const line = (i: number) => ({ x: i * .011, y: 0, z: 0 });
  const curve = (i: number) => { const a = i * .0101 / 300; return { x: 300 * Math.sin(a), y: 0, z: 300 * (1 - Math.cos(a)) }; };
  for (const [at, turns] of [[knot, true], [zigzag, true], [line, false], [curve, false]] as const) {
    const cp = Array.from({ length: 19940 }, (_, i) => at(i));
    for (let k = 1; k <= 60; k++) cp.push({ x: cp.at(-1)!.x + 3, y: 0, z: cp.at(-1)!.z + .5 });
    const started = performance.now();
    const route = validateImportedRoute({ closed: false, length: 0, controlPoints: cp, meta: { name: "Knot", seed: 1, biome: "alpine", weather: "sunny", world: "alpine", imported: { format: "gpx", sourcePoints: cp.length, warnings: [] } } }) as MapData;
    riddenRoute(route);
    expect(performance.now() - started).toBeLessThan(200);
    expect(route.meta.imported?.turns === true).toBe(turns);
  }
}, 60000);

test("a hook among a snapped pass's short steps is cut as before, and the turn back stays", () => {
  // A ride's import: out along a street, back the way it came, the way back snapped onto the way out
  // in steps of half a metre, one of them 0.57 m past and 0.44 m back (66.65 -> 66.08 -> 66.52).
  const p = [[0, 0], [13.03, -.38], [26.4, -4.85], [37.24, -3.75], [52.07, -3.61], [62.16, -5.38], [75.71, -6.58], [74.4, -6.46], [72.36, -6.28], [67.19, -5.82], [66.65, -5.77], [66.08, -5.72], [66.52, -5.76], [62.16, -5.38], [52.07, -3.61], [43.71, -3.69], [37.24, -3.75], [26.4, -4.85], [13.03, -.38], [-1.42, -2.22], [-5.59, -10.6], [-9.54, -25.49], [-6.13, -36.91]].map(([x, z]) => ({ x, y: 0, z }));
  expect(hookFreeIndices(p, { keepTurns: true })).toEqual(p.map((_, i) => i).filter(i => i !== 11));
});

