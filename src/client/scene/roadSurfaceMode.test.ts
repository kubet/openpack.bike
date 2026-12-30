import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { CATALOG_ROUTES } from "@shared/catalogRoutes";
import { surfaceModeOf } from "./RoadSegments";

// The road is drawn as the surface the ride's physics rides: a catalog route (hand-made, its
// physics tarmac throughout) and an imported one carry no decorative gravel, sand or dirt patches.
test("every catalog route and any imported one is drawn as tarmac", () => {
  for (const { id } of CATALOG_ROUTES) {
    const meta = JSON.parse(readFileSync(`maps/${id}.json`, "utf8")).meta;
    expect(`${id}: ${surfaceModeOf(meta)}`).toBe(`${id}: tarmac`);
  }
  expect(surfaceModeOf({ imported: { source: "gpx" } })).toBe("tarmac");
  expect(surfaceModeOf({})).toBe("mixed");
});
