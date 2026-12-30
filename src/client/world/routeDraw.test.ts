import { expect, test } from "bun:test";
import { drawnRoute, legKey, type DrawnLeg } from "./routeDraw";

const A = { lon: 19.83, lat: 45.26 }, B = { lon: 19.85, lat: 45.25 }, C = { lon: 19.86, lat: 45.27 };
const done = (coords: [number, number, number][], length: number, unpaved = 0): DrawnLeg => ({ state: "done", coords, length, unpaved });

test("legs join into one track, the shared point once; lengths and metres off tarmac add up", () => {
  const legs = new Map<string, DrawnLeg>([
    [legKey(A, B, "road"), done([[19.83, 45.26, 77], [19.84, 45.255, 78], [19.85, 45.25, 80]], 1900, 200)],
    [legKey(B, C, "road"), done([[19.85, 45.25, 80], [19.86, 45.27, 84]], 2300)],
  ]);
  const r = drawnRoute([A, B, C], "road", legs);
  expect(r.complete).toBe(true);
  expect(r.coords).toEqual([[19.83, 45.26, 77], [19.84, 45.255, 78], [19.85, 45.25, 80], [19.86, 45.27, 84]]);
  expect(r.length).toBe(4200);
  expect(r.unpaved).toBe(200);
  expect(r.lines.map(l => l.state)).toEqual(["done", "done"]);
  // Another profile is another set of legs.
  expect(drawnRoute([A, B, C], "gravel", legs).complete).toBe(false);
});

test("a leg still asked for, or with no road, is a straight dash, and the route isn't ready", () => {
  const legs = new Map<string, DrawnLeg>([[legKey(A, B, "road"), done([[19.83, 45.26, 77], [19.85, 45.25, 80]], 1900)], [legKey(B, C, "road"), { state: "failed", error: "No road near that point." }]]);
  const r = drawnRoute([A, B, C], "road", legs);
  expect(r.complete).toBe(false);
  expect(r.lines[1]).toEqual({ state: "failed", coords: [[19.85, 45.25], [19.86, 45.27]] });
  expect(drawnRoute([A, B], "road", new Map()).lines[0].state).toBe("pending");
  // One point, or the same spot clicked twice: nothing to ride yet.
  expect(drawnRoute([A], "road", new Map()).complete).toBe(false);
  expect(drawnRoute([A, { ...A }], "road", new Map())).toEqual({ lines: [], coords: [], length: 0, unpaved: 0, steps: 0, complete: false });
});
