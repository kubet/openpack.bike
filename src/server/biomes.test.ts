import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { allKnownAssetIds, polyAssetAllowed } from "./biomes";
import { SURFACE_TEXTURES } from "@shared/surfaceTextures";

test("the asset proxy fetches the game's own assets only", () => {
  const texture = allKnownAssetIds().find(a => a.kind === "texture")!.id, sky = allKnownAssetIds().find(a => a.kind === "hdri")!.id;
  expect(polyAssetAllowed(texture, "texture", "1k", "diffuse")).toBe(true);
  expect(polyAssetAllowed(texture, "texture", "1k", "nor_gl")).toBe(true);
  expect(polyAssetAllowed(sky, "hdri", "1k", "diffuse")).toBe(true);
  // Any other of Poly Haven's thousands, another size, a model: no (each tens of MB on disk).
  expect(polyAssetAllowed("some_other_asset", "texture", "1k", "diffuse")).toBe(false);
  expect(polyAssetAllowed(texture, "texture", "8k", "diffuse")).toBe(false);
  expect(polyAssetAllowed(texture, "model", "1k", "diffuse")).toBe(false);
  expect(polyAssetAllowed(sky, "texture", "1k", "diffuse")).toBe(false);
});

// Every texture the game asks for by name passes: the road surfaces' (gravel, dirt, mud: they were
// refused), and any literal id in the client's calls.
test("every asset the game asks for passes the proxy", () => {
  for (const id of Object.values(SURFACE_TEXTURES)) expect([id, polyAssetAllowed(id, "texture", "1k", "diffuse")]).toEqual([id, true]);
  const client = join(import.meta.dir, "../client"), literal = /(?:loadPolyAsset|usePolyAsset)\("([a-z0-9_]+)", "(texture|hdri)"/g;
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []);
  const asked = files(client).flatMap(f => [...readFileSync(f, "utf8").matchAll(literal)].map(m => [m[1], m[2]]));
  expect(asked.length).toBeGreaterThan(0);
  for (const [id, kind] of asked) expect([id, polyAssetAllowed(id, kind, "1k", "diffuse")]).toEqual([id, true]);
});
