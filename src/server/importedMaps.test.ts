import { afterAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MapData } from "@shared/mapFormat";
import { ROUTE_STORAGE_FULL, loadImportedRoute, registerImportedRoute, saveRoute, servedRoute, sweepWorlds } from "./importedMaps";
import { routeFromPoints } from "../client/world/routeImport";
import { FORTS_VERSION, LANDMARKS_VERSION, PIERS_VERSION, ROUTE_WORLD_VERSION, SKYLINE_VERSION, TUNNELS_VERSION } from "@shared/routeWorld";
import { LAYOUT_VERSION, streetLayoutService } from "./streetLayout";
import { STREETS_VERSION } from "./rideWidths";

const budget = process.env.OPENPACK_IMPORTED_MAX_MB;
afterAll(() => { if (budget === undefined) delete process.env.OPENPACK_IMPORTED_MAX_MB; else process.env.OPENPACK_IMPORTED_MAX_MB = budget; });

// Anyone may import a route, so the imported routes have a budget on disk: past it a new route is
// refused and nothing is written (the routes kept stay rideable).
test("past the imported routes' budget, a new route is refused and nothing is written", async () => {
  process.env.OPENPACK_IMPORTED_MAX_MB = "0.000001";
  const map = { meta: { name: `budget test ${crypto.randomUUID()}` }, controlPoints: [] } as unknown as MapData;
  let refused = "";
  try { await saveRoute(map); } catch (error) { refused = (error as Error).message; }
  const id = map.meta.routeId, path = join(process.cwd(), "maps", "imported", `${id}.json`), written = !!id && existsSync(path);
  if (written) await rm(path, { force: true });
  expect(refused).toBe(ROUTE_STORAGE_FULL);
  expect(written).toBe(false);
});

// Storage full: a real-world import is refused before any of its work (map tiles, street data, the
// world written), not after it all.
test("past the budget, an import is refused before it is prepared", async () => {
  process.env.OPENPACK_IMPORTED_MAX_MB = "0.000001";
  const points = Array.from({ length: 81 }, (_, i) => ({ lat: 45.16 + i * .00008, lon: 19.72 + i * .00014, ele: 200 + i * .1 }));
  const map = routeFromPoints(`budget import ${crypto.randomUUID()}`, points, "gpx").map;
  let progress = 0, refused = "";
  try { await registerImportedRoute(map, { signal: AbortSignal.timeout(10000), onProgress: () => { progress++; } }); } catch (error) { refused = (error as Error).message; }
  expect(refused).toBe(ROUTE_STORAGE_FULL);
  expect(progress).toBe(0);
});

// An imported route says the length it's ridden at: the hooks cut from the road it's served (routeHooks)
// left its description at the stored length (10.36 km for a road ridden at 10.02). Its file keeps
// what was imported (its identity).
test("an imported route's description says the length served, its hooks cut", async () => {
  delete process.env.OPENPACK_IMPORTED_MAX_MB;
  // 120 m along x, a 9 m hook up a side street (out and back), 120 m on.
  const line = (n: number, x0: number) => Array.from({ length: n }, (_, i) => ({ x: x0 + i * 4, y: 0, z: 0 }));
  const controlPoints = [...line(31, 0), { x: 124, y: 0, z: 4.5 }, { x: 124, y: 0, z: 9 }, { x: 122, y: 0, z: 4 }, ...line(30, 124)];
  const served = await registerImportedRoute({ closed: false, controlPoints, meta: { name: `hook test ${crypto.randomUUID()}`, imported: { format: "gpx" } } });
  const path = join(process.cwd(), "maps", "imported", `${served.meta.routeId}.json`), stored = JSON.parse(await Bun.file(path).text()) as MapData;
  await rm(path, { force: true });
  expect(served.length).toBeLessThan(stored.length - 10);
  expect([served.meta.description, stored.meta.description]).toEqual([`${(served.length / 1000).toFixed(2)} km · point-to-point`, `${(stored.length / 1000).toFixed(2)} km · point-to-point`]);
});

// Only the import's own description is said again: another (a custom loop's) is left as it is.
test("a served route keeps a description that isn't the import's", () => {
  const controlPoints = [...Array.from({ length: 31 }, (_, i) => ({ x: i * 4, y: 0, z: 0 })), { x: 124, y: 0, z: 4.5 }, { x: 124, y: 0, z: 9 }, { x: 122, y: 0, z: 4 }, ...Array.from({ length: 30 }, (_, i) => ({ x: 124 + i * 4, y: 0, z: 0 }))];
  let length = 0; for (let i = 1; i < controlPoints.length; i++) length += Math.hypot(controlPoints[i].x - controlPoints[i - 1].x, controlPoints[i].z - controlPoints[i - 1].z);
  const map = { closed: false, length, controlPoints, meta: { name: "loop", description: "0.3 km custom loop", seed: 1, biome: "alpine", weather: "sunny" } } as unknown as MapData;
  const served = servedRoute(map);
  expect(served.length).toBeLessThan(length - 10);
  expect(served.meta.description).toBe("0.3 km custom loop");
});

// Worlds no route points to (the one before an upgrade, a cancelled preparation) go once a day old;
// a route's world, a newer one (a preparation's whose route isn't saved yet) and other files stay.
test("worlds no route uses are swept", async () => {
  const dir = await mkdtemp(join(tmpdir(), "worlds-")), h = (c: string) => c.repeat(64);
  try {
    await mkdir(join(dir, "world"), { recursive: true }); await mkdir(join(dir, "upgraded"), { recursive: true });
    await writeFile(join(dir, `route_${"1".repeat(32)}.json`), JSON.stringify({ meta: { realWorld: { hash: h("a") } } }));
    await writeFile(join(dir, "upgraded", `route_${"1".repeat(32)}.json`), JSON.stringify({ meta: { realWorld: { hash: h("b") } } }));
    for (const c of "abcd") await writeFile(join(dir, "world", `${h(c)}.json.gz`), "x".repeat(100));
    await writeFile(join(dir, "world", "other.tmp"), "x");
    const old = new Date(Date.now() - 2 * 86_400_000);
    for (const c of "abc") await utimes(join(dir, "world", `${h(c)}.json.gz`), old, old);
    expect(await sweepWorlds(dir)).toBe(100);
    const left = (await Array.fromAsync(new Bun.Glob("*").scan(join(dir, "world")))).sort();
    expect(left).toEqual([`${h("a")}.json.gz`, `${h("b")}.json.gz`, `${h("d")}.json.gz`, "other.tmp"].sort());
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// A route folder that can't be read (not just missing): no world is swept, as none can be known
// unused (a transient error read as "no routes" would have taken every world).
test("worlds stay when a route folder can't be read", async () => {
  const dir = await mkdtemp(join(tmpdir(), "worlds-")), h = "e".repeat(64);
  try {
    await mkdir(join(dir, "world"), { recursive: true });
    await writeFile(join(dir, "upgraded"), "not a folder");
    await writeFile(join(dir, "world", `${h}.json.gz`), "x".repeat(100));
    const old = new Date(Date.now() - 2 * 86_400_000);
    await utimes(join(dir, "world", `${h}.json.gz`), old, old);
    expect(await sweepWorlds(dir)).toBe(0);
    expect(existsSync(join(dir, "world", `${h}.json.gz`))).toBe(true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// A stored real-world route with these upgrades (the others current: nothing else is derived on
// load), and a preparation that can't make its world (offline: no map data).
type Upgrades = { streets?: number; piers?: number; landmarks?: number; forts?: number; skyline?: number; layout?: undefined };
const imported = join(process.cwd(), "maps", "imported"), upgraded = (id: string) => join(imported, "upgraded", `${id}.json`);
const worldRoute = (id: string, upgrades: Upgrades) => ({ closed: false, length: 240, controlPoints: Array.from({ length: 61 }, (_, i) => ({ x: i * 4, y: 0, z: 0 })),
  meta: { name: "kept test", routeId: id, seed: 1, biome: "alpine", weather: "sunny", geoReference: { latitude: 30, longitude: -40, projectionLatitude: 30, elevationOrigin: 0 },
    realWorld: { version: ROUTE_WORLD_VERSION, source: "openfreemap", hash: "e".repeat(64), bytes: 1, matched: 1, counts: { roads: 1, buildings: 0, water: 0, areas: 0, waterways: 0, rails: 0 }, structures: { bridges: [], tunnels: [] },
      piers: PIERS_VERSION, landmarks: LANDMARKS_VERSION, tunnels: TUNNELS_VERSION, forts: FORTS_VERSION, skyline: SKYLINE_VERSION, layout: { version: LAYOUT_VERSION, source: "overpass", streets: 0, lanes: 0, walks: 0, crossings: 0 }, ...upgrades } } }) as MapData;
const offline = async (map: MapData) => { const { realWorld: _, ...meta } = map.meta; return { ...map, meta: { ...meta, imported: { format: "gpx", sourcePoints: 61, warnings: ["Map data unavailable (Unable to connect); elevation only."] } } } as MapData; };
const rebuilt = async (map: MapData) => worldRoute(map.meta.routeId!, { streets: STREETS_VERSION });
const versions = (map: MapData | undefined) => { const r = map?.meta.realWorld; return r ? [r.streets, r.piers, r.landmarks] : r; };
const keptVersions = async (id: string) => versions(JSON.parse(await readFile(upgraded(id), "utf8")));
const newId = () => `route_${crypto.randomUUID().replaceAll("-", "")}`;
/** Routes written (stored, and an upgraded copy when given) and removed after. */
async function routes(list: [Upgrades, (Upgrades | string)?][], run: (ids: string[]) => Promise<void>) {
  const ids = list.map(newId);
  await mkdir(join(imported, "upgraded"), { recursive: true });
  try {
    for (const [i, [stored, kept]] of list.entries()) {
      await writeFile(join(imported, `${ids[i]}.json`), JSON.stringify(worldRoute(ids[i], stored)));
      if (kept !== undefined) await writeFile(upgraded(ids[i]), typeof kept === "string" ? kept : JSON.stringify(worldRoute(ids[i], kept)));
    }
    await run(ids);
  } finally { for (const id of ids) { await chmod(upgraded(id), 0o644).catch(() => {}); await rm(join(imported, `${id}.json`), { force: true }); await rm(upgraded(id), { force: true }); } }
}
/** Copies kept on load are written after it: one more route's (none before) once kept, they are too. */
async function settled() {
  await routes([[{ streets: 4 }]], async ([id]) => { await loadImportedRoute(id, offline); for (let i = 0; i < 300 && !existsSync(upgraded(id)); i++) await Bun.sleep(10); await Bun.sleep(50); });
}

// Offline (or busy), a route prepared before the current street data can't be prepared again: it
// went on from its stored file (street data 4), served and kept over its upgraded copy (6). The
// copy is taken only when no upgrade of it is older than the stored file's, and is replaced only
// by one whose upgrades are each at least its own.
test("a route not prepared again goes on from its upgraded copy, never kept over by an older one", async () => {
  delete process.env.OPENPACK_IMPORTED_MAX_MB;
  await routes([
    [{ streets: 4 }, { streets: 6 }],
    [{ streets: 4 }, { streets: 6, piers: 0 }],
    [{ streets: 4 }, { streets: 4, piers: 0 }],
    [{ streets: 4 }, { streets: 4, landmarks: 0 }],
    [{ streets: 6 }, { streets: 4 }],
    [{ streets: 4 }],
  ], async ids => {
    const served: (number | undefined)[][] = [];
    for (const id of ids) served.push(versions(await loadImportedRoute(id, offline))!);
    await settled();
    expect(served).toEqual([[6, 1, 1], [4, 1, 1], [4, 1, 1], [4, 1, 1], [6, 1, 1], [4, 1, 1]]);
    expect(await Promise.all(ids.map(keptVersions))).toEqual([[6, 1, 1], [6, 0, 1], [4, 1, 1], [4, 1, 1], [6, 1, 1], [4, 1, 1]]);
  });
});

// It said nothing when its preparation came back without a world (no map data, offline).
test("a route not prepared again says so in the log", async () => {
  delete process.env.OPENPACK_IMPORTED_MAX_MB;
  const warn = console.warn, said: string[] = [];
  await routes([[{ streets: 4 }]], async ([id]) => {
    console.warn = (...parts: unknown[]) => { said.push(parts.map(String).join(" ")); };
    try { await loadImportedRoute(id, offline); } finally { console.warn = warn; }
    await settled();
    expect(said.filter(line => line.includes(id))).toEqual([`[route] ${id} not rebuilt: Map data unavailable (Unable to connect); elevation only.`]);
  });
});

// Opening a route asks for it from several places at once: a load begun while another prepared
// the route again (its copy not kept yet) failed later, and was served and kept over it.
test("two loads of a route at once are one: the later never serves or keeps an older copy", async () => {
  delete process.env.OPENPACK_IMPORTED_MAX_MB;
  await routes([[{ streets: 4 }]], async ([id]) => {
    const first = loadImportedRoute(id, async map => { await Bun.sleep(150); return rebuilt(map); });
    await Bun.sleep(20);
    const second = loadImportedRoute(id, async () => { await Bun.sleep(400); throw new Error("The operation timed out."); });
    const served = [versions(await first), versions(await second)];
    await Bun.sleep(150); await settled();
    expect(served).toEqual([[STREETS_VERSION, 1, 1], [STREETS_VERSION, 1, 1]]);
    expect(await keptVersions(id)).toEqual([STREETS_VERSION, 1, 1]);
  });
});

// An upgraded copy that can't be read now (EACCES, EMFILE, EIO) counted as none: an older one was
// kept over it.
test("an upgraded copy that can't be read is said, and not written over", async () => {
  delete process.env.OPENPACK_IMPORTED_MAX_MB;
  const warn = console.warn, said: string[] = [];
  await routes([[{ streets: 4 }, { streets: 6 }]], async ([id]) => {
    await chmod(upgraded(id), 0o000);
    console.warn = (...parts: unknown[]) => { said.push(parts.map(String).join(" ")); };
    try { expect(versions(await loadImportedRoute(id, offline))).toEqual([4, 1, 1]); await settled(); } finally { console.warn = warn; }
    await chmod(upgraded(id), 0o644);
    expect(await keptVersions(id)).toEqual([6, 1, 1]);
    expect(said.filter(line => line.includes(`${id} upgraded copy unreadable`)).length).toBe(1);
  });
});

// The upgraded copy readable when the load began, and not when its copy is kept: never written over.
test("an upgraded copy that can't be read when the load's copy is kept is not written over", async () => {
  delete process.env.OPENPACK_IMPORTED_MAX_MB;
  const warn = console.warn, said: string[] = [];
  await routes([[{ streets: 4 }, { streets: 6 }]], async ([id]) => {
    console.warn = (...parts: unknown[]) => { said.push(parts.map(String).join(" ")); };
    try {
      const load = loadImportedRoute(id, async map => { await Bun.sleep(200); return rebuilt(map); });
      await Bun.sleep(50); await chmod(upgraded(id), 0o000);
      expect(versions(await load)).toEqual([STREETS_VERSION, 1, 1]);
      await settled();
    } finally { console.warn = warn; }
    await chmod(upgraded(id), 0o644);
    expect(await keptVersions(id)).toEqual([6, 1, 1]);
    expect(said.filter(line => line.includes(`${id} upgraded copy unreadable`)).length).toBe(1);
  });
});

// A load that fails (its stored file broken) fails each load waiting on it, and leaves the route to
// the next one.
test("a load that fails fails every load waiting on it, and the next load is a new one", async () => {
  delete process.env.OPENPACK_IMPORTED_MAX_MB;
  await routes([[{ streets: 4 }]], async ([id]) => {
    const path = join(imported, `${id}.json`), stored = await readFile(path, "utf8");
    await writeFile(path, "{broken");
    const failed = await Promise.all([loadImportedRoute(id, offline), loadImportedRoute(id, offline)].map(load => load.then(() => "", error => (error as Error).message)));
    expect(failed).toEqual(Array(2).fill("This imported route is unavailable on this server. Upload its GPX or FIT file again."));
    await writeFile(path, stored);
    expect(versions(await loadImportedRoute(id, offline))).toEqual([4, 1, 1]);
    await settled();
  });
});

// A layout, fortifications or skyline answer that came in while the route was loading dropped no
// copy (none was kept yet): the load kept its route without it, until it left the cache.
test("an answer that comes in during a load leaves that load's route not kept", async () => {
  delete process.env.OPENPACK_IMPORTED_MAX_MB;
  const overpass = streetLayoutService as unknown as Partial<Record<"cached" | "load", (query: string) => Promise<unknown>>>;
  // Each look in the answers kept takes a while; the first answer comes in meanwhile.
  overpass.cached = async () => { await Bun.sleep(60); return null; };
  overpass.load = async () => { await Bun.sleep(10); return { elements: [] }; };
  try {
    await routes([[{ streets: STREETS_VERSION, layout: undefined, forts: undefined, skyline: undefined }]], async ([id]) => {
      const first = await loadImportedRoute(id, offline);
      overpass.cached = async () => null; overpass.load = async () => { throw new Error("Unable to connect"); };
      expect(await loadImportedRoute(id, offline)).not.toBe(first);
      await settled();
    });
  } finally { delete overpass.cached; delete overpass.load; }
});

// One that reads but is no route (or has no road) is none: the route loads, and its copy is kept.
test("an upgraded copy that is no route is none", async () => {
  delete process.env.OPENPACK_IMPORTED_MAX_MB;
  const junk = ["{}", "[]", '"x"', "null", '{"meta":{}}', JSON.stringify({ meta: { realWorld: { streets: 6, piers: 1, landmarks: 1 } } })];
  await routes(junk.map(text => [{ streets: 4 }, text]), async ids => {
    const served: unknown[] = [];
    for (const id of ids) served.push(await loadImportedRoute(id, offline).then(versions, error => (error as Error).message));
    await settled();
    expect(served).toEqual(junk.map(() => [4, 1, 1]));
    expect(await Promise.all(ids.map(keptVersions))).toEqual(junk.map(() => [4, 1, 1]));
  });
});

// Rolled back to this build, copies a newer one kept (street data 9) are none: never served here.
test("an upgraded copy from a newer build is none", async () => {
  delete process.env.OPENPACK_IMPORTED_MAX_MB;
  await routes([[{ streets: STREETS_VERSION }, { streets: STREETS_VERSION + 1 }], [{ streets: 4 }, { streets: STREETS_VERSION + 1 }], [{ streets: 4 }, { streets: 4, piers: PIERS_VERSION + 1 }]], async ids => {
    const served: (number | undefined)[][] = [];
    for (const id of ids) served.push(versions(await loadImportedRoute(id, offline))!);
    await settled();
    expect(served).toEqual([[STREETS_VERSION, 1, 1], [4, 1, 1], [4, 1, 1]]);
    expect(await Promise.all(ids.map(keptVersions))).toEqual([[STREETS_VERSION, 1, 1], [4, 1, 1], [4, 1, 1]]);
  });
});
