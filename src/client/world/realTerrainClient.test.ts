import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { MapData } from "@shared/mapFormat";
import { toBytePlanes } from "@shared/realTerrain";
import { ROUTE_WORLD_ATTRIBUTION } from "@shared/routeWorld";
import { loadRealTerrain, loadRouteWorld } from "./realTerrainClient";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

// One saved tile (256 x 256 heights) as the server sends it, and the hash it's asked by.
const heights = Float32Array.from({ length: 256 * 256 }, (_, i) => 100 + (i % 256) / 10);
const bytes = new Uint8Array(heights.buffer), hash = createHash("sha256").update(bytes).digest("hex");
const world = JSON.stringify({ version: 1, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -100, minZ: -100, maxX: 100, maxZ: 100 }, roads: [], rails: [], waterways: [], water: [], areas: [], buildings: [] });
const worldHash = createHash("sha256").update(world).digest("hex");
const map = { closed: false, length: 1000, controlPoints: [], meta: { name: "Real", routeId: `route_${"a".repeat(32)}`, geoReference: { latitude: 45, longitude: 19, projectionLatitude: 45, elevationOrigin: 0 },
  terrain: { version: 1, provider: "mapzen-terrarium", zoom: 12, datum: 0, metresPerPixel: 30, tiles: [{ x: 2264, y: 1462, hash }], bounds: { minX: 0, minZ: 0, maxX: 1, maxZ: 1 } },
  realWorld: { version: 1, hash: worldHash } } } as unknown as MapData;

test("a terrain tile or the world answering 503 once is asked again, not the end of the real map", async () => {
  // One tile's hiccup failed the whole real terrain ("could not be loaded completely"), and the
  // world's left the ride without its streets.
  const asked = new Map<string, number>();
  globalThis.fetch = (async (url: string) => {
    const n = (asked.get(url) ?? 0) + 1; asked.set(url, n);
    if (n === 1) return new Response("busy", { status: 503 });
    return new Response(url.startsWith("/api/terrain/") ? toBytePlanes(bytes) : world);
  }) as unknown as typeof fetch;
  const terrain = await loadRealTerrain(map, new AbortController().signal);
  expect(terrain!.tiles[0].heights).toEqual(heights);
  expect(await loadRouteWorld(map, new AbortController().signal)).not.toBeNull();
  expect([...asked.values()]).toEqual([2, 2]);
});

test("a tile that keeps failing still fails the real terrain, after three asks", async () => {
  let asked = 0;
  globalThis.fetch = (async () => { asked++; return new Response("gone", { status: 503 }); }) as unknown as typeof fetch;
  await expect(loadRealTerrain(map, new AbortController().signal)).rejects.toThrow("could not be loaded completely");
  expect(asked).toBe(3);
});

test("the distant landscape is asked once: cosmetic, and the loading screen waits for it", async () => {
  const horizonHash = "b".repeat(64), withHorizon = { ...map, meta: { ...map.meta, terrain: { ...map.meta.terrain!, horizon: { zoom: 9, tiles: [{ x: 283, y: 182, hash: horizonHash }] } } } } as MapData;
  let horizon = 0;
  globalThis.fetch = (async (url: string) => url.includes(horizonHash) ? (horizon++, new Response("busy", { status: 503 })) : new Response(toBytePlanes(bytes))) as unknown as typeof fetch;
  const terrain = await loadRealTerrain(withHorizon, new AbortController().signal);
  expect(terrain!.tiles.length).toBe(1);
  expect(terrain!.horizon).toBeUndefined();
  expect(horizon).toBe(1);
});

