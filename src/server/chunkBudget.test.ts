// The densest chunks of the test route must fit the per-chunk performance budget (see
// shared/perfBudget.ts): the real terrain worker, fed the prepared route from maps/imported.
// Skipped when the route's files are not on disk. Worker time is only logged: a busy machine
// runs it many times slower (it is budgeted on a quiet one, see bin/benchmark-chunks.ts).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { CHUNK_BUDGET } from "@shared/perfBudget";
import { chunkCost, loadOfflineRoute, startOfflineWorker, type OfflineRoute } from "./chunkBench";

const ROUTE = process.env.OPENPACK_TOWN_ROUTE;
/** Old town by the quay (buildings and details), town streets (street trees), a riverside park. */
const DENSE: [number, number][] = [[0, 0], [1, 1], [0, 2], [3, 3], [4, 3]];

let route: OfflineRoute | null = null, worker: ReturnType<typeof startOfflineWorker> | null = null;
beforeAll(async () => { if (ROUTE) route = await loadOfflineRoute(ROUTE); if (route) worker = startOfflineWorker(route.init); });
afterAll(() => worker?.stop());

describe("chunk budget", () => {
  test.skipIf(!ROUTE)("the densest town chunks fit triangles, draws, shadow casters and uploads", async () => {
    if (!route || !worker) throw new Error("OPENPACK_TOWN_ROUTE is missing its prepared map, terrain or world");
    for (const [kx, kz] of DENSE) {
      const { data, ms } = await worker.chunk(kx, kz), cost = chunkCost(data), at = `chunk ${kx},${kz}`;
      console.log(`${at}: ${Math.round(cost.triangles / 1000)}k tris, ${cost.draws} draws, ${cost.shadowDraws} shadow, ${(cost.uploadBytes / 1048576).toFixed(1)} MB, ${Math.round(ms)} ms`);
      expect(cost.triangles, at).toBeLessThanOrEqual(CHUNK_BUDGET.triangles);
      expect(cost.draws, at).toBeLessThanOrEqual(CHUNK_BUDGET.draws);
      expect(cost.shadowDraws, at).toBeLessThanOrEqual(CHUNK_BUDGET.shadowDraws);
      expect(cost.uploadBytes, at).toBeLessThanOrEqual(CHUNK_BUDGET.uploadBytes);
    }
  }, 600_000);
});
