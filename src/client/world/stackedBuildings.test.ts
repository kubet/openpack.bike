import { expect, test } from "bun:test";
import { readFileSync, existsSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { withoutStackedBuildings } from "./stackedBuildings";
import type { WorldBuilding } from "@shared/routeWorld";

const rect = (x: number, z: number, w: number, d: number, height = 6, extra: Partial<WorldBuilding> = {}): WorldBuilding =>
  ({ ring: [x, z, x + w, z, x + w, z + d, x, z + d], height, roof: 0, kind: 1, seed: 1, ...extra } as WorldBuilding);

test("a building traced twice, or drawn inside its block, is one building", () => {
  const block = rect(0, 0, 20, 20), twice = rect(0, 0, 20, 20), shop = rect(2, 2, 8, 6, 5), next = rect(20.2, 0, 10, 10);
  const out = withoutStackedBuildings([block, twice, shop, next]);
  expect(out).toEqual([block, next]);
});

test("a building in a courtyard, neighbours sharing a wall and landmarks stay as mapped", () => {
  const court = { ...rect(100, 0, 40, 40), holes: [[110, 10, 130, 10, 130, 30, 110, 30]] }, inCourt = rect(115, 15, 8, 8);
  const left = rect(200, 0, 10, 10), right = rect(209.6, 0, 10, 10);
  const block = rect(300, 0, 30, 30), church = rect(305, 5, 10, 10, 6, { worship: { kind: 1 } as never });
  const all = [court, inCourt, left, right, block, church];
  expect(withoutStackedBuildings(all)).toBe(all);
});

test("a shop half over its block, and a tower on its podium, stay: drawn 6 cm in, the shop's roof under the block's", () => {
  // The shop shares the block's street front (z = 0) and sticks out of its side: 50 % of it over the block.
  const block = rect(0, 0, 20, 20, 6), shop = rect(16, 0, 8, 6, 6), podium = rect(100, 0, 30, 30, 8), tower = rect(110, 0, 8, 8, 40);
  const [b, s, p, t] = withoutStackedBuildings([block, shop, podium, tower]);
  expect(b).toBe(block); expect(p).toBe(podium);
  // Its street front drawn 6 cm behind the block's, its far walls 6 cm in; its roof 8 cm under the block's.
  expect(s.ring.map(v => +v.toFixed(3))).toEqual([16.06, .06, 23.94, .06, 23.94, 5.94, 16.06, 5.94]);
  expect(s.height).toBeCloseTo(5.92, 5);
  // The tower keeps its height (it rises above), its foot drawn in from the podium's front.
  expect(t.height).toBe(40); expect(t.ring[1]).toBeCloseTo(.06, 5);
});

// Optional regression fixture: keep identifiers for personal routes in .env.test.
const ROUTE = "maps/imported", ID = process.env.OPENPACK_CITY_ROUTE;
test.skipIf(!ID || !existsSync(`${ROUTE}/${ID}.json`))("a real city: the stacked ones go, quickly", () => {
  const map = JSON.parse(readFileSync(`${ROUTE}/${ID}.json`, "utf8")), path = `${ROUTE}/world/${map.meta.realWorld.hash}.json.gz`;
  if (!existsSync(path)) return;
  const buildings: WorldBuilding[] = JSON.parse(gunzipSync(readFileSync(path)).toString()).buildings;
  // Timed on the CPU, the fastest of three: by the wall clock a busy machine (an e2e run beside it)
  // took 320 ms of what takes 100.
  let out: WorldBuilding[] = [], ms = Infinity;
  for (let run = 0; run < 3; run++) {
    const t0 = process.cpuUsage();
    out = withoutStackedBuildings(buildings);
    const used = process.cpuUsage(t0);
    ms = Math.min(ms, (used.user + used.system) / 1000);
  }
  expect(out.length).toBeLessThan(buildings.length);
  expect(buildings.length - out.length).toBeLessThan(buildings.length * .02);
  expect(ms).toBeLessThan(250);
  const drawnIn = out.filter(b => !buildings.includes(b)).length;
  console.log(`${buildings.length} buildings: ${buildings.length - out.length} stacked dropped, ${drawnIn} drawn in, ${ms.toFixed(0)} ms`);
});
