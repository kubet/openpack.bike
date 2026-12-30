import { describe, expect, test } from "bun:test";
import { RoadLevelField, type RoadPoint } from "./roadLevel";

describe("RoadLevelField", () => {
  test("a lonely valley road keeps its ground at its level, however dense the road is elsewhere", () => {
    // 3 km of valley road at 0 m, then, 4 km away, a stack of passes at 1000 m (hairpins).
    const valley: RoadPoint[] = Array.from({ length: 301 }, (_, i) => ({ x: i * 10, y: 0, z: 0 }));
    const stack: RoadPoint[] = [];
    for (let pass = 0; pass < 14; pass++) for (let i = 0; i <= 60; i++) stack.push({ x: 7000 + i * 10, y: 1000, z: 3000 + pass * 30 });
    const points = [...valley, ...stack];
    const distance = (x: number, z: number) => Math.min(...points.map(p => Math.hypot(p.x - x, p.z - z)));
    const field = new RoadLevelField(points, () => 0, distance);
    // Beside the valley road (40 m off, natural ground flat): the road's level, not the stack's.
    for (const x of [200, 1500, 2800]) expect(Math.abs(field.height(x, 40, 0))).toBeLessThan(5);
    // Far from any road the natural terrain's own level returns.
    expect(Math.abs(field.height(1500, -2500, 0) - field.height(1500, -3500, 0))).toBeLessThan(1);
  });

  test("ground beside a climb is coloured by its height above that road, not by a valley road below", () => {
    // A valley road at 0 m and, 120 m beside it, a 7 % climb already 160 m up (Tour of the Peaks'
    // Col du Ciel above its approach): the smoothed road level mixes the two.
    const valley: RoadPoint[] = Array.from({ length: 301 }, (_, i) => ({ x: i * 10, y: 0, z: 0 }));
    const climb: RoadPoint[] = Array.from({ length: 301 }, (_, i) => ({ x: i * 10, y: 160 + i * .7, z: 120 }));
    const points = [...valley, ...climb];
    const nearest = (x: number, z: number) => { let best = { distance: Infinity, y: 0 }; for (const p of points) { const d = Math.hypot(p.x - x, p.z - z); if (d < best.distance) best = { distance: d, y: p.y }; } return best; };
    const distance = (x: number, z: number) => nearest(x, z).distance;
    const floor = 20, onClimb = 160 + 150 * .7;
    const blurred = new RoadLevelField(points, () => 0, distance), byRoad = new RoadLevelField(points, () => 0, distance, nearest);
    // On the climb's edge (5 m off, at the road's height): the floor (valley green), within a metre.
    expect(Math.abs(byRoad.colorHeight(1500, 125, onClimb, floor) - floor)).toBeLessThan(1);
    // The smoothed level put the same ground tens of metres "up the mountain".
    expect(blurred.colorHeight(1500, 125, onClimb, floor) - floor).toBeGreaterThan(40);
    // Nothing within reach: the smoothed level, as before.
    const lonely = new RoadLevelField(points, () => 0, distance, () => ({ distance: Infinity, y: 0 }));
    expect(lonely.colorHeight(1500, 125, onClimb, floor)).toBeCloseTo(blurred.colorHeight(1500, 125, onClimb, floor), 6);
  });
});
