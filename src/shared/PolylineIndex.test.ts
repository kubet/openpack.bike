import { expect, test } from "bun:test";
import { PolylineIndex, makeNearestRoadPoint } from "./PolylineIndex";

test("segment BVH matches exhaustive projection including elevation and range limits", () => {
  const points = Array.from({ length: 800 }, (_, i) => ({ x: i*7, y: Math.sin(i*.08)*40, z: Math.sin(i*.031)*200 }));
  const index = new PolylineIndex(points), result = makeNearestRoadPoint();
  for (let q = 0; q < 90; q++) {
    const x = q*73-200, z = Math.cos(q*.3)*270;
    let best = Infinity, height = 0;
    for (let i = 0; i < points.length-1; i++) {
      const a = points[i], b = points[i+1], dx = b.x-a.x, dz = b.z-a.z;
      const t = Math.max(0,Math.min(1,((x-a.x)*dx+(z-a.z)*dz)/(dx*dx+dz*dz)));
      const d = (a.x+dx*t-x)**2+(a.z+dz*t-z)**2;
      if (d < best) { best = d; height = a.y+(b.y-a.y)*t; }
    }
    index.nearest(x,z,result);
    expect(result.distanceSq).toBeCloseTo(best,7);
    expect(result.y).toBeCloseTo(height,7);
    index.nearest(x,z,result,10);
    expect(result.segment >= 0).toBe(best <= 100);
  }
});

test("bounds query retains crossing segments, not only vertices inside the box", () => {
  const index = new PolylineIndex([{ x:-100,y:10,z:0 },{ x:100,y:30,z:0 },{ x:100,y:40,z:100 }],400);
  expect(index.inBounds(-1,-1,1,1)).toEqual([0]);
  const point = index.nearest(0,2);
  expect(point.y).toBeCloseTo(20);
  expect(point.s).toBeGreaterThan(100);
  expect(new PolylineIndex([]).nearest(0,0).segment).toBe(-1);
});
