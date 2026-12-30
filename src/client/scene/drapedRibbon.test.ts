import { describe, expect, test } from "bun:test";
import { TrackPath } from "../track";
import { drapedHeights, drapedRibbon } from "./drapedRibbon";

// A straight road along +x, level at 0.
const track = new TrackPath(Array.from({ length: 51 }, (_, i) => ({ x: i * 10, y: 0, z: 0 })), 500, false);

describe("drapedRibbon", () => {
  test("lies on the surface given, a grid every metre, its texture as buildRibbon's", () => {
    // A street that rises 0.5 m to one side (a camber the route's line does not have).
    const grid = drapedHeights(track, 100, 106, 4, (_x, z) => z * .0625)!;
    expect(grid.along).toBe(6); expect(grid.across).toBe(8);
    const geometry = drapedRibbon(grid, .02), pos = geometry.attributes.position, uv = geometry.attributes.uv;
    for (let k = 0; k < pos.count; k++) expect(pos.getY(k)).toBeCloseTo(pos.getZ(k) * .0625 + .02, 5);
    const ribbon = track.buildRibbon({ halfWidth: 4, start: 100, end: 106, segs: 1, uvRepeatV: 1 });
    // Same corners, same UVs: u 0 on the + normal side, v 0 where the ribbon starts.
    for (const [k, r] of [[0, 0], [8, 1], [6 * 9, 2], [6 * 9 + 8, 3]]) {
      expect(pos.getX(k)).toBeCloseTo(ribbon.attributes.position.getX(r), 4);
      expect(pos.getZ(k)).toBeCloseTo(ribbon.attributes.position.getZ(r), 4);
      expect([uv.getX(k), uv.getY(k)]).toEqual([ribbon.attributes.uv.getX(r), ribbon.attributes.uv.getY(r)]);
    }
    // Faces up.
    geometry.computeVertexNormals();
    expect(geometry.attributes.normal.getY(0)).toBeGreaterThan(.99);
  });

  test("waits while any point has no surface yet", () => {
    expect(drapedHeights(track, 100, 106, 4, x => x > 104 ? undefined : 0)).toBeNull();
  });
});
