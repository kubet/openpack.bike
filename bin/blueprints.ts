#!/usr/bin/env bun
// Writes the catalog's routes (src/shared/catalogRoutes.ts) into maps/<id>.json, and prints each
// one's numbers as the route list shows them. A blueprint with a problem (the road crossing itself,
// a loop that can't end at its start's height) is not written. The routes and the modes each offers
// go to backend/internal/api/catalog.json too: the API takes scheduled rides and quick races only
// where the route offers them.
//   bun bin/blueprints.ts           write every route
//   bun bin/blueprints.ts --check   write nothing; fail if a map differs from its blueprint
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compileBlueprint, mapFileText } from "@shared/routeBlueprint";
import { CATALOG_ROUTES } from "@shared/catalogRoutes";
import { routeStats } from "@shared/routeStats";

const check = process.argv.includes("--check");
let failed = false;
for (const bp of CATALOG_ROUTES) {
  const { map, report } = compileBlueprint(bp), s = routeStats(map), path = join(import.meta.dir, "..", "maps", `${bp.id}.json`);
  const line = `${bp.id.padEnd(20)} ${(map.length / 1000).toFixed(1).padStart(5)} km ${String(s.climb).padStart(5)} m  max ${s.maxGrade.toFixed(1)} %  segments ${map.meta.segments?.length ?? 0}`;
  if (report.problems.length) { console.log(`${line}  NOT WRITTEN: ${report.problems.join(" ")}`); failed = true; continue; }
  const text = mapFileText(map);
  if (check) {
    let saved = "";
    try { saved = readFileSync(path, "utf8"); } catch { /* missing */ }
    if (saved !== text) { console.log(`${line}  STALE: run bun bin/blueprints.ts`); failed = true; } else console.log(`${line}  ok`);
  } else { writeFileSync(path, text); console.log(`${line}  written`); }
}
const catalogPath = join(import.meta.dir, "..", "backend", "internal", "api", "catalog.json");
const catalogText = JSON.stringify(Object.fromEntries(CATALOG_ROUTES.map(bp => [bp.id, bp.modes ?? []])), null, 1) + "\n";
if (check) {
  let saved = "";
  try { saved = readFileSync(catalogPath, "utf8"); } catch { /* missing */ }
  if (saved !== catalogText) { console.log("backend/internal/api/catalog.json  STALE: run bun bin/blueprints.ts"); failed = true; } else console.log("backend/internal/api/catalog.json  ok");
} else { writeFileSync(catalogPath, catalogText); console.log("backend/internal/api/catalog.json  written"); }
if (failed) process.exit(1);
