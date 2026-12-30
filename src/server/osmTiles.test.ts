import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { OsmTileService, type TileFetcher } from "./osmTiles";

const directories: string[] = [];
async function directory() { await mkdir(".test-artifacts", { recursive: true }); const dir = await mkdtemp(join(".test-artifacts", "osm-")); directories.push(dir); return dir; }
afterEach(async () => { for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true }); });

const index = (version = "20261001_000000_pt") => JSON.stringify({ tiles: [`https://tiles.openfreemap.org/planet/${version}/{z}/{x}/{y}.pbf`] });
const INDEX = index();
// The smallest map tile: one layer, "water", with nothing in it.
const TILE = new Uint8Array([0x1a, 0x09, 0x0a, 0x05, 0x77, 0x61, 0x74, 0x65, 0x72, 0x78, 0x02]);

test("one rider cancelling leaves a shared map tile to the others; it stops when all have cancelled", async () => {
  let fetched = 0, stopped = 0;
  const slow: TileFetcher = async (url, init) => {
    if (url.endsWith("/planet")) return new Response(INDEX);
    fetched++;
    await new Promise<void>((resolve, reject) => { const t = setTimeout(resolve, 80); init.signal?.addEventListener("abort", () => { clearTimeout(t); stopped++; reject(init.signal!.reason); }, { once: true }); });
    return new Response(TILE);
  };
  // Rider A's preparation is cancelled while rider B's waits on the same tile: B still gets it (it
  // got A's cancel, and B's route was saved without its map).
  const osm = new OsmTileService({ directory: await directory(), fetch: slow });
  await osm.source();
  const cancelA = new AbortController(), a = osm.raw(9000, 5800, cancelA.signal), b = osm.raw(9000, 5800);
  await Bun.sleep(20); cancelA.abort();
  await expect(a).rejects.toThrow();
  expect(await b).toEqual(TILE);
  expect(fetched).toBe(1); expect(stopped).toBe(0);
  // Both cancelled: the download stops, and the next ask fetches it anew.
  const fresh = new OsmTileService({ directory: await directory(), fetch: slow });
  const c1 = new AbortController(), c2 = new AbortController(), c = fresh.raw(9001, 5800, c1.signal), d = fresh.raw(9001, 5800, c2.signal);
  const settled = Promise.allSettled([c, d]);
  await Bun.sleep(20); c1.abort(); c2.abort();
  expect((await settled).map(r => r.status)).toEqual(["rejected", "rejected"]);
  expect(stopped).toBe(1);
  expect(await fresh.raw(9001, 5800)).toEqual(TILE);
});

test("the map's index is asked once for every tile asking at once", async () => {
  let asked = 0;
  const osm = new OsmTileService({ directory: await directory(), fetch: async url => url.endsWith("/planet") ? (asked++, await Bun.sleep(20), new Response(INDEX)) : new Response(TILE) });
  await Promise.all(Array.from({ length: 20 }, (_, i) => osm.tile(9000 + i, 5800)));
  expect(asked).toBe(1);
});

test("only map tiles are kept: an error page sent as a 200, or a moment's 404, is fetched again next time", async () => {
  const dir = await directory();
  let answer: () => Response = () => new Response("<html>Rate limited</html>"), fetched = 0;
  const osm = new OsmTileService({ directory: dir, fetch: async url => url.endsWith("/planet") ? new Response(INDEX) : (fetched++, answer()) });
  await expect(osm.tile(9000, 5800)).rejects.toThrow();
  answer = () => new Response(null, { status: 404 });
  expect((await osm.tile(9001, 5800)).layers).toEqual([]);
  answer = () => new Response(TILE);
  const before = fetched;
  expect((await osm.tile(9000, 5800)).layers.map(l => l.name)).toEqual(["water"]);
  expect((await osm.tile(9001, 5800)).layers.map(l => l.name)).toEqual(["water"]);
  expect(fetched - before).toBe(2);
  // Kept now, and read from the cache after.
  expect((await osm.tile(9000, 5800)).layers.map(l => l.name)).toEqual(["water"]);
  expect(fetched - before).toBe(2);
});

test("an empty tile (204) is kept, and read without the network after", async () => {
  const dir = await directory();
  let fetched = 0;
  const online = new OsmTileService({ directory: dir, fetch: async url => url.endsWith("/planet") ? new Response(INDEX) : (fetched++, new Response(null, { status: 204 })) });
  expect((await online.tile(9000, 5800)).layers).toEqual([]);
  expect((await online.tile(9000, 5800)).layers).toEqual([]);
  expect(fetched).toBe(1);
  // The cache-only readers (piers, tunnels, places of worship) read it as empty.
  const offline = new OsmTileService({ directory: dir, fetch: async () => { throw new Error("cached tiles only"); } });
  expect((await offline.tile(9000, 5800)).layers).toEqual([]);
});

test("a damaged tile kept before goes, and is fetched again", async () => {
  const dir = await directory();
  await mkdir(join(dir, "20261001_000000_pt"), { recursive: true });
  await writeFile(join(dir, "20261001_000000_pt", "14-9000-5800.pbf"), "<html>Rate limited</html>");
  const osm = new OsmTileService({ directory: dir, fetch: async url => new Response(url.endsWith("/planet") ? INDEX : TILE) });
  expect((await osm.tile(9000, 5800)).layers.map(l => l.name)).toEqual(["water"]);
  expect(new Uint8Array(await readFile(join(dir, "20261001_000000_pt", "14-9000-5800.pbf")))).toEqual(TILE);
});

test("a new dataset's tiles replace the earlier ones; the street layouts beside them stay", async () => {
  const dir = await directory();
  for (const folder of ["20260913_164504_pt", "20260927_080001_pt", "layout"]) { await mkdir(join(dir, folder), { recursive: true }); await writeFile(join(dir, folder, "kept"), "x"); }
  // The current dataset's tiles stay kept: read without a fetch.
  await mkdir(join(dir, "20261004_113936_pt"), { recursive: true });
  await writeFile(join(dir, "20261004_113936_pt", "14-9000-5800.pbf"), TILE);
  let fetched = 0;
  const osm = new OsmTileService({ directory: dir, fetch: async url => url.endsWith("/planet") ? new Response(index("20261004_113936_pt")) : (fetched++, new Response(TILE)) });
  expect((await osm.tile(9000, 5800)).layers.map(l => l.name)).toEqual(["water"]);
  expect(fetched).toBe(0);
  expect((await readdir(dir)).sort()).toEqual(["20261004_113936_pt", "layout", "tilejson.json"]);
  expect(await readdir(join(dir, "20261004_113936_pt"))).toEqual(["14-9000-5800.pbf"]);
  expect(await readFile(join(dir, "layout", "kept"), "utf8")).toBe("x");
});

test("a download of the earlier dataset that ends after the new index isn't kept (its folder stays gone)", async () => {
  const dir = await directory(), realNow = Date.now;
  let version = "20261001_000000_pt";
  const osm = new OsmTileService({ directory: dir, fetch: async url => url.endsWith("/planet") ? new Response(index(version)) : (await Bun.sleep(60), new Response(TILE)) });
  try {
    const late = osm.raw(9000, 5800);
    await Bun.sleep(20);
    // Seven hours on, the index names a new dataset: the earlier one's folder goes.
    Date.now = () => realNow() + 7 * 3600_000; version = "20261008_000000_pt";
    await osm.source();
    expect(await late).toEqual(TILE);
    expect((await readdir(dir)).sort()).toEqual(["tilejson.json"]);
  } finally { Date.now = realNow; }
});

// The cache's count (what it keeps, against its room): the service's own, read as the code does.
const counted = (osm: OsmTileService) => (osm as unknown as { budget(): Promise<number> }).budget();

test("a file that can't be read leaves the cache's count whole", async () => {
  const dir = await directory(), V = "20261001_000000_pt";
  await mkdir(join(dir, V), { recursive: true });
  for (let i = 0; i < 5; i++) { await symlink(join(dir, "gone"), join(dir, V, `${i}-gone.pbf`)); await writeFile(join(dir, V, `14-${i}-1.pbf`), new Uint8Array(100)); }
  expect(await counted(new OsmTileService({ directory: dir, fetch: async () => new Response(null, { status: 503 }) }))).toBe(500);
});

test("a count begun before a new dataset's prune isn't the count after it", async () => {
  // The count reads many kept tiles; meanwhile the new index prunes the old dataset (one tile).
  const dir = await directory(), V0 = "20260901_000000_pt", V1 = "20261001_000000_pt";
  await mkdir(join(dir, V0), { recursive: true }); await mkdir(join(dir, V1), { recursive: true });
  await writeFile(join(dir, V0, "14-0-0.pbf"), new Uint8Array(5000));
  for (let i = 0; i < 4000; i++) await writeFile(join(dir, V1, `14-${i}-1.pbf`), new Uint8Array(1));
  const osm = new OsmTileService({ directory: dir, fetch: async () => new Response(null, { status: 503 }) });
  const before = counted(osm);
  await Bun.sleep(2);
  await (osm as unknown as { prune(version: string): Promise<void> }).prune(V1);
  expect(await counted(osm)).toBe(4000);
  await before;
  expect(await counted(osm)).toBe(4000);
});

test("a tile waiting on the count when the index names a new dataset isn't kept in the old one", async () => {
  const dir = await directory(), V1 = "20261001_000000_pt", V2 = "20261101_000000_pt", realNow = Date.now;
  await mkdir(join(dir, "layout"), { recursive: true });
  for (let i = 0; i < 3000; i++) await writeFile(join(dir, "layout", `q${i}.json`), new Uint8Array(100));
  let version = V1;
  const osm = new OsmTileService({ directory: dir, fetch: async url => url.endsWith("/planet") ? new Response(index(version)) : new Response(TILE) });
  await osm.source();
  try {
    const keep = osm.tile(9999, 1);
    while (!(osm as unknown as { counting: unknown }).counting) await Bun.sleep(0);
    Date.now = () => realNow() + 7 * 3600_000; version = V2;
    await osm.source();
    await keep;
    expect(existsSync(join(dir, V1))).toBe(false);
  } finally { Date.now = realNow; }
});

