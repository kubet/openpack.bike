import { expect, test } from "bun:test";
import { loadMap } from "./mapLoader";

// A catalog route is read once and kept until its file changes: the listing, the shapes and every
// room start ask for the same routes again and again (80 of them in one shapes request).
test("a catalog route is read once, and shared while its file is unchanged", async () => {
  const [a, b] = await Promise.all([loadMap("dune_rollers"), loadMap("dune_rollers")]);
  expect(b).toBe(a);
  expect(await loadMap("dune_rollers")).toBe(a);
  expect(a.length).toBeGreaterThan(1000);
});
