import { expect, test } from "bun:test";
import * as THREE from "three";
import { buildTerrain, footing, noiseHeight, ROAD_CLEARANCE, ROAD_MAX_GRADE, roadHeights, type RoadPoint } from "./backdropTerrain";

// A loop like the backdrop's: 16 points round a circle, rising and falling 30 m.
function loop(): { curve: THREE.CatmullRomCurve3; road: RoadPoint[] } {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < 16; i++) { const a = i / 16 * Math.PI * 2, r = 280 * (0.65 + ((i * 7) % 10) / 14); pts.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(i * 1.7) * 15, Math.sin(a) * r)); }
  const curve = new THREE.CatmullRomCurve3(pts, true, "catmullrom", 0.5), road: RoadPoint[] = [], p = new THREE.Vector3();
  for (let i = 0; i < 384; i++) { curve.getPointAt(i / 384, p); road.push({ x: p.x, y: p.y, z: p.z }); }
  return { curve, road };
}

test("surface is the height of the drawn triangles, not of the noise between grid points", () => {
  const { road } = loop(), t = buildTerrain({ size: 3000, seg: 168, amp: 22, road, roadHalfWidth: 3.5 });
  // The ground as Backdrop.tsx draws it: a PlaneGeometry laid flat, heights from the grid.
  const g = new THREE.PlaneGeometry(3000, 3000, 168, 168);
  g.rotateX(-Math.PI / 2);
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) pos.setY(i, t.heights[i]);
  // A ray down onto the two triangles the geometry draws over the point's grid cell, as its index
  // has them (a ray against all 56k triangles took 5-10 s and timed out on a busy machine).
  const index = g.index!, cell = 3000 / 168, ray = new THREE.Ray(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), hit = new THREE.Vector3();
  let worst = 0, missed = 0;
  for (let k = 0; k < 400; k++) {
    const x = ((k * 7919) % 1200) - 600 + 0.37, z = ((k * 104729) % 1200) - 600 + 0.71;
    // Laid flat, the plane's rows run from −z (its first) to +z.
    const first = (Math.floor((z + 1500) / cell) * 168 + Math.floor((x + 1500) / cell)) * 6;
    ray.set(new THREE.Vector3(x, 500, z), new THREE.Vector3(0, -1, 0));
    let y: number | null = null;
    for (let f = first; f < first + 6 && y === null; f += 3) {
      a.fromBufferAttribute(pos, index.getX(f)); b.fromBufferAttribute(pos, index.getX(f + 1)); c.fromBufferAttribute(pos, index.getX(f + 2));
      if (ray.intersectTriangle(a, b, c, false, hit)) y = hit.y;
    }
    if (y === null) { missed++; continue; }
    worst = Math.max(worst, Math.abs(y - t.surface(x, z)));
  }
  expect(missed).toBe(0);
  expect(worst).toBeLessThan(1e-3);
});

test("the ground stays under the tarmac everywhere along the road", () => {
  const { curve, road } = loop(), t = buildTerrain({ size: 3000, seg: 168, amp: 22, road, roadHalfWidth: 3.5 });
  const p = new THREE.Vector3(), tan = new THREE.Vector3();
  let above = 0;
  for (let i = 0; i < 4000; i++) {
    curve.getPointAt(i / 4000, p); curve.getTangentAt(i / 4000, tan);
    const len = Math.hypot(tan.x, tan.z) || 1;
    for (const side of [-3.5, -1.75, 0, 1.75, 3.5]) {
      const x = p.x + tan.z / len * side, z = p.z - tan.x / len * side;
      if (t.surface(x, z) > p.y - ROAD_CLEARANCE / 2) above++;
    }
  }
  expect(above).toBe(0);
});

test("a footing is the lowest ground under the footprint", () => {
  const { road } = loop(), t = buildTerrain({ size: 3000, seg: 168, amp: 22, road, roadHalfWidth: 3.5 });
  for (const [x, z] of [[400, 90], [-250, 610], [33, -470]]) {
    const f = footing(t, x, z, 3);
    expect(f).toBeLessThanOrEqual(t.surface(x, z));
    for (let a = 0; a < 8; a++) expect(f).toBeLessThanOrEqual(t.surface(x + Math.cos(a * Math.PI / 4) * 3, z + Math.sin(a * Math.PI / 4) * 3) + 1e-9);
  }
});

// The menu road takes the ground's height, eased and held to a road's grade: no embankment or
// cutting beside it, nothing steeper than 6 % (random heights once put it 23 m over the ground, at 22 %).
test("the menu road follows the ground it crosses at a road's grade", () => {
  for (const amp of [10, 14, 22]) {
    const line = Array.from({ length: 96 }, (_, k) => { const a = k / 96 * Math.PI * 2, r = 280 * (0.8 + 0.3 * Math.sin(a * 3)); return { x: Math.cos(a) * r, z: Math.sin(a) * r }; });
    const y = roadHeights(line, amp);
    let steepest = 0, off = 0;
    for (let i = 0; i < line.length; i++) {
      const j = (i + 1) % line.length, run = Math.hypot(line[j].x - line[i].x, line[j].z - line[i].z);
      steepest = Math.max(steepest, Math.abs(y[j] - y[i]) / run);
      off = Math.max(off, Math.abs(y[i] - noiseHeight(line[i].x, line[i].z, amp)));
    }
    expect(steepest).toBeLessThanOrEqual(ROAD_MAX_GRADE + 1e-9);
    // Where the ground is steeper than a road it parts from it, by under 0.4 of the ground's height
    // (9 m on the roughest, fjord's 22; random heights left the fjord road 23 m over it).
    expect(off).toBeLessThan(amp * .4);
  }
});
