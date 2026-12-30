import { expect, test } from "bun:test";
import type { SetPieceKind } from "@shared/mapFormat";
import { PLINTH_M, RIDE_THROUGH, setPieceGeometry } from "./setPieceGeometry";

const KINDS: SetPieceKind[] = ["observatory", "lighthouse", "gate", "turbines", "rockArch", "watchtower"];

// Every landmark builds as one coloured body (and its rotors), all of it finite, on a plinth reaching
// PLINTH_M down (into the ground, or as a foundation down a bank), as big as the thing it is; light
// enough to place a few on every route.
test("each set piece builds, stands on its base, at its size, in few triangles", () => {
  for (const kind of KINDS) {
    const { body, rotors } = setPieceGeometry(kind, 8);
    const pos = body.attributes.position.array as Float32Array, col = body.attributes.color.array as Float32Array;
    expect(pos.every(Number.isFinite)).toBe(true);
    expect(col.length).toBe(pos.length);
    const box = body.boundingBox!;
    expect(box.min.y).toBeCloseTo(-PLINTH_M, 0);
    expect(box.max.y).toBeGreaterThan(9);
    expect(body.attributes.position.count / 3).toBeLessThan(2000);
    expect(rotors.length).toBe(kind === "turbines" ? 3 : 0);
  }
});

// A piece over the road leaves it clear: its opening wider than the road (with a margin) and
// higher than a rider by far; and it grows with a wider road.
test("a gate or a rock arch spans the road with room to ride through", () => {
  for (const kind of [...RIDE_THROUGH]) for (const width of [7, 10]) {
    const pos = setPieceGeometry(kind, width).body.attributes.position.array as Float32Array;
    let lowestOver = Infinity;
    for (let i = 0; i < pos.length; i += 3) if (Math.abs(pos[i]) < width / 2 + .5) lowestOver = Math.min(lowestOver, pos[i + 1]);
    expect(lowestOver).toBeGreaterThan(5);
  }
});
