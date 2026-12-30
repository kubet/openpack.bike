import { expect, test } from "bun:test";
import { clearOfPieces, clearPieceScatter, type PieceSpot } from "./setPieceSpots";

const spot = (x: number, z: number, r: number) => ({ clearings: [{ x, z, r }] }) as unknown as PieceSpot;

// Trees and rocks standing in a set piece's ground go; the rest stay, in order, whole records.
test("a chunk's scatter keeps out of the set pieces' ground", () => {
  const rec = (x: number, z: number) => [x, 1, z, 0, 1, 1, 1, .5];
  const plan = { batches: { pine: Float32Array.from([...rec(0, 0), ...rec(30, 0), ...rec(5, 5)]), rock: Float32Array.from(rec(100, 100)) }, instances: 4 };
  const spots = [spot(0, 0, 10)];
  clearPieceScatter(plan, spots);
  expect([...plan.batches.pine]).toEqual(rec(30, 0));
  expect([...plan.batches.rock]).toEqual(rec(100, 100));
  expect(plan.instances).toBe(2);
  expect(clearOfPieces(spots, 9, 0)).toBe(false);
  expect(clearOfPieces(spots, 9, 0, -2)).toBe(true);
  expect(clearOfPieces(spots, 12, 0, 3)).toBe(false);
});
