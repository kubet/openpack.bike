import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CATALOG_ROUTES } from "./catalogRoutes";
import { compileBlueprint, mapFileText } from "./routeBlueprint";
import { routeStats } from "./routeStats";
import { terrainOf } from "./routeTime";
import { routeWorks } from "../server/routeWork";

// What riders ride (Zwift's and MyWhoosh's routes, researched 2026-10-03): base loops of 3–35 km;
// flat 1.5–6 m a km, rolling 7–13, hilly 14–30, mountains 60–75.
test("every catalog route compiles without a problem, and its map file is what it compiles to", () => {
  for (const bp of CATALOG_ROUTES) {
    const { map, report } = compileBlueprint(bp);
    expect([bp.id, report.problems]).toEqual([bp.id, []]);
    expect([bp.id, readFileSync(join(import.meta.dir, "../../maps", `${bp.id}.json`), "utf8") === mapFileText(map)]).toEqual([bp.id, true]);
  }
});

test("the catalog spans what riders ride: crit to mountain, 3 km to a whole day, each kind of road", () => {
  const all = CATALOG_ROUTES.map(bp => { const { map } = compileBlueprint(bp), s = routeStats(map); return { id: bp.id, km: map.length / 1000, perKm: s.climb / (map.length / 1000), max: s.maxGrade }; });
  expect(all.length).toBe(13);
  for (const r of all) { expect(r.km).toBeGreaterThan(2.5); expect(r.km).toBeLessThan(180); expect(r.max).toBeLessThan(10); }
  // Short loops to lap, and the long days Zwift riders ride (its longest: 89, 107, 128 and 173 km).
  expect(all.filter(r => r.km < 35).length).toBeGreaterThanOrEqual(10);
  expect(all.filter(r => r.km > 60 && r.km < 80).length).toBe(1);
  expect(all.filter(r => r.km > 95 && r.km < 115).length).toBe(1);
  expect(all.filter(r => r.km > 160).length).toBe(1);
  const kinds = (lo: number, hi: number) => all.filter(r => r.perKm >= lo && r.perKm < hi).length;
  expect(kinds(0, 6)).toBeGreaterThanOrEqual(3); // flat
  expect(kinds(6, 14)).toBeGreaterThanOrEqual(2); // rolling
  expect(kinds(14, 30)).toBeGreaterThanOrEqual(2); // hilly
  expect(kinds(45, 80)).toBeGreaterThanOrEqual(1); // a mountain
  expect(new Set(CATALOG_ROUTES.map(r => r.id)).size).toBe(13);
  expect(new Set(CATALOG_ROUTES.map(r => r.world)).size).toBe(5);
});

// Seen from the start line, a loop's last stretch comes in from behind and nearly straight: a road
// home that ran past the line and hooked back read as a fork at every start.
test("every loop comes home from behind its start line, without a hook", () => {
  for (const bp of CATALOG_ROUTES.filter(r => r.closed !== false)) {
    const p = compileBlueprint(bp).map.controlPoints, n = p.length;
    const fx = p[3].x - p[0].x, fz = p[3].z - p[0].z, l = Math.hypot(fx, fz);
    let along = 0, ahead = -Infinity;
    for (let i = n - 1; i > 0 && along < 300; i--) { along += Math.hypot(p[i].x - p[i - 1].x, p[i].z - p[i - 1].z); ahead = Math.max(ahead, ((p[i].x - p[0].x) * fx + (p[i].z - p[0].z) * fz) / l); }
    expect([bp.id, ahead < 0]).toEqual([bp.id, true]);
  }
});

// Each mode lists the routes made for it: a workout and Work me out exactly the roads for training
// (routeList.ts's rule, which your own routes go by), a race only short and medium roads that decide
// one, a group ride most; and every mode has a choice.
test("each catalog route is listed for the modes it is made for", async () => {
  const { notForTraining } = await import("../client/world/routeList");
  const all = CATALOG_ROUTES.map(bp => { const { map } = compileBlueprint(bp), s = routeStats(map); return { id: bp.id, km: map.length / 1000, modes: (bp.modes ?? []) as readonly string[], training: notForTraining({ length: map.length, ...s }) === null }; });
  for (const r of all) {
    expect([r.id, r.modes.includes("workout"), r.modes.includes("coach")]).toEqual([r.id, r.training, r.training]);
    if (r.modes.includes("race")) expect([r.id, r.km < 35]).toEqual([r.id, true]);
  }
  for (const mode of ["workout", "coach", "race", "group"] as const) expect([mode, all.filter(r => r.modes.includes(mode)).length >= 4]).toEqual([mode, true]);
});

// One rule names a route's terrain: terrainOf, as the Terrain filter has it (the server's shape,
// its climb as listed). A mode's heading names no terrain a route it lists hasn't: "FLAT ROADS"
// listed Dune Rollers, rolling at 7.6 m a km.
test("a mode's heading names no terrain its routes haven't", async () => {
  const { modeRail } = await import("../client/world/routeList");
  const listed = await Promise.all(CATALOG_ROUTES.map(async bp => {
    const { map } = compileBlueprint(bp), { shape, listed } = (await routeWorks({ exists: () => true, load: async () => map, version: () => "1" }, 1, null)(bp.id))!;
    return { ...listed, name: bp.id, title: bp.name, modes: bp.modes ?? [], terrain: terrainOf(shape).toUpperCase() };
  }));
  const misnamed = ["workout", "coach", "race", "group"].flatMap(mode => {
    const rail = modeRail(mode, listed, new Map()), named: string[] = rail.heading.match(/\b(FLAT|ROLLING|HILLY)\b/g) ?? [];
    return rail.routes.filter(r => named.length && !named.includes(r.terrain)).map(r => `${rail.heading}: ${r.name} is ${r.terrain}`);
  });
  expect(misnamed).toEqual([]);
});

// Its landmarks where its legs put them (on the road, for those ridden through), and its hairpins
// where they begin, one per hairpin in its legs, in order along the road.
test("a route's set pieces and hairpins are on its road, where its legs put them", () => {
  for (const bp of CATALOG_ROUTES) {
    const { map } = compileBlueprint(bp), meta = map.meta;
    const legPieces = bp.legs.reduce((n, l) => n + (l.pieces?.length ?? 0), 0), legPins = bp.legs.reduce((n, l) => n + (l.hairpins ?? 0), 0);
    expect(`${bp.id} ${meta.pieces?.length ?? 0} pieces, ${meta.hairpins?.length ?? 0} hairpins`).toBe(`${bp.id} ${legPieces} pieces, ${legPins} hairpins`);
    for (const p of meta.pieces ?? []) {
      expect(p.s).toBeGreaterThanOrEqual(0); expect(p.s).toBeLessThanOrEqual(map.length);
      // Over the road (a gate, an arch); beside it, well clear of the verge, or ahead of a climb's
      // top on its approach (pushed clear of the road where it stands: setPieceSpots.ts).
      if (p.side === 0) expect([p.kind, p.off]).toEqual([p.kind, 0]); else expect(p.ahead ? p.ahead : p.off).toBeGreaterThan(15);
    }
    const pins = meta.hairpins ?? [];
    for (let i = 1; i < pins.length; i++) expect(pins[i]).toBeGreaterThan(pins[i - 1]);
  }
});

// A sprint is a sprint (Zwift's are 200–500 m), and none starts on a loop's line: races start there,
// and a sprint from the gun is a standing start. A loop's sprint for the line ends on it.
test("every sprint is a sprint's length, and none is ridden from the start line", () => {
  for (const bp of CATALOG_ROUTES) {
    const { map } = compileBlueprint(bp), closed = bp.closed !== false;
    for (const seg of map.meta.segments ?? []) {
      if (seg.kind !== "sprint") continue;
      expect([bp.id, seg.id, seg.endS - seg.startS <= 600]).toEqual([bp.id, seg.id, true]);
      if (closed) expect([bp.id, seg.id, seg.startS > 0]).toEqual([bp.id, seg.id, true]);
    }
    if (bp.finish) {
      const seg = map.meta.segments!.find(s => s.id === bp.finish!.id)!;
      expect([bp.id, map.length - seg.endS < 1, Math.abs(seg.endS - seg.startS - bp.finish.m) <= 1]).toEqual([bp.id, true, true]);
    }
  }
});

// The ride knows its route's modes (the menu offers a race only where the list does: the in-ride
// race setup was offered on the 68-167 km days and The Long Road, listed for no race).
test("each catalog map carries the modes its route is listed for", () => {
  for (const bp of CATALOG_ROUTES) {
    const meta = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "maps", `${bp.id}.json`), "utf8")).meta;
    expect([bp.id, meta.modes ?? null]).toEqual([bp.id, bp.modes ?? null]);
  }
  expect(CATALOG_ROUTES.filter(bp => !bp.modes?.includes("race")).map(bp => bp.id).sort()).toEqual(["fjord_fondo", "long_road", "metric_century", "tour_of_the_peaks"]);
});
