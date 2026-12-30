import { expect, test } from "bun:test";
import type { MapData } from "@shared/mapFormat";
import { prepareRealTerrainOffThread } from "./terrainJobs";

// The worker's preparation fails as the main thread's did (the same message, for the rider), and a
// cancelled one is cancelled before it starts.
test("a preparation on the worker fails and cancels as it did on the main thread", async () => {
  const noGeo = { meta: { name: "x" }, controlPoints: [] } as unknown as MapData;
  let why = "";
  try { await prepareRealTerrainOffThread(noGeo, () => {}); } catch (error) { why = (error as Error).message; }
  expect(why).toBe("Re-import the original GPX/FIT file to retain its geographic coordinates.");
  const stop = new AbortController();
  stop.abort();
  let name = "";
  try { await prepareRealTerrainOffThread(noGeo, () => {}, stop.signal); } catch (error) { name = (error as Error).name; }
  expect(name).toBe("AbortError");
});
