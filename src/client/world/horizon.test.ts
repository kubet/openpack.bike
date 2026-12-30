import { expect, test } from "bun:test";
import * as THREE from "three";
import { buildHorizon, horizonIndices, horizonRadius, HORIZON, wildColor, CANOPY } from "./horizon";
import { COVER } from "./worldField";
import { AreaKind } from "@shared/routeWorld";
import { planHorizon, MAX_HORIZON_TILES } from "@shared/realTerrain";

test("distant landscape grid: faces point up and cover every ring", () => {
  const mesh = buildHorizon(100, -50, (x, z) => 20 + Math.sin(x / 3000) * 80 + z * 0, () => null, 150);
  const idx = horizonIndices(), p = mesh.positions;
  expect(idx.length).toBe((HORIZON.rings - 1) * HORIZON.segments * 6);
  expect(Math.max(...idx)).toBe(HORIZON.rings * HORIZON.segments - 1);
  for (let t = 0; t < idx.length; t += 3 * 97) {
    const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]];
    const ux = p[b * 3] - p[a * 3], uz = p[b * 3 + 2] - p[a * 3 + 2], vx = p[c * 3] - p[a * 3], vz = p[c * 3 + 2] - p[a * 3 + 2];
    expect(uz * vx - ux * vz).toBeGreaterThan(0);   // y of (b−a)×(c−a)
  }
  expect(Math.hypot(p[0] - 100, p[2] + 50)).toBeCloseTo(HORIZON.inner, 3);
  expect(horizonRadius(HORIZON.rings - 1)).toBeCloseTo(HORIZON.outer, 3);
  expect(mesh.colors.every(c => c >= 0 && c <= 1)).toBe(true);
});

test("beyond the elevation data the landscape continues at the last known height", () => {
  const mesh = buildHorizon(0, 0, (x, z) => Math.hypot(x, z) < 10000 ? 42 : undefined, () => null, 0);
  const { segments, rings } = HORIZON;
  expect(mesh.positions[((rings - 1) * segments) * 3 + 1]).toBe(42);
});

test("mapped cover wins over wild colours; high and steep ground turns to rock and snow", () => {
  const water: [number, number, number] = [104, 136, 150];
  const mesh = buildHorizon(0, 0, () => 0, () => water, 0);
  expect(mesh.colors[0]).toBeCloseTo((water[0] / 255 + .055) ** 2.4 / 1.055 ** 2.4, 3);
  const snow = wildColor(1000, 1000, 3200, .2), low = wildColor(1000, 1000, 200, .05);
  expect(snow[0]).toBeGreaterThan(200);
  expect(low[1]).toBeGreaterThan(low[2]);
});

test("horizon plan stays within its tile budget", () => {
  const reference = { latitude: 45.25, longitude: 19.85, projectionLatitude: 45.25, elevationOrigin: 0 };
  const plan = planHorizon([{ x: -10000, y: 0, z: -12000 }, { x: 12000, y: 0, z: 9000 }], reference)!;
  expect(plan.tiles.length).toBeLessThanOrEqual(MAX_HORIZON_TILES);
  expect(plan.zoom).toBeGreaterThanOrEqual(8);
  expect(plan.bounds.maxX - plan.bounds.minX).toBeGreaterThan(80000);
});

test("distant woods stand a canopy above the ground; open land stays on it", () => {
  const forest = buildHorizon(0, 0, () => 10, () => COVER[AreaKind.Forest], 0), meadow = buildHorizon(0, 0, () => 10, () => COVER[AreaKind.Grass], 0);
  for (let v = 0; v < 200; v++) {
    expect(forest.positions[v * 3 + 1]).toBeGreaterThan(10 + CANOPY * .7);
    expect(meadow.positions[v * 3 + 1]).toBe(10);
  }
});

test("worker-side normals are exactly THREE's computeVertexNormals", () => {
  const mesh = buildHorizon(300, 900, (x, z) => 40 + Math.sin(x / 700) * 60 + Math.cos(z / 900) * 35, () => null, 80);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(mesh.positions.slice(), 3));
  g.setIndex(new THREE.BufferAttribute(horizonIndices(), 1));
  g.computeVertexNormals();
  expect(mesh.normals).toEqual(g.getAttribute("normal").array as Float32Array);
});
