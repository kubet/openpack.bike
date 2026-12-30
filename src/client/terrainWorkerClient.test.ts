import { afterEach, beforeEach, expect, test } from "bun:test";
import { generateChunkOffThread, initTerrainWorker, shutdownTerrainWorker } from "./terrainWorkerClient";
import type { TerrainStreamChunk } from "./terrainWorker";

const originalWorker = globalThis.Worker;
class FakeWorker {
  static all: FakeWorker[] = [];
  messages: any[] = [];
  terminated = false;
  onmessage: ((event: any) => void) | null = null;
  onerror: ((event: any) => void) | null = null;
  constructor() { FakeWorker.all.push(this); }
  postMessage(message: any) { this.messages.push(message); }
  terminate() { this.terminated = true; }
  emit(data: object) { this.onmessage?.({ data }); }
}
const options = (seed: number) => ({ terrainOptions: { seed }, trackPoints: [], lakes: [], ravines: [], heightOffset: 0 });
beforeEach(() => { shutdownTerrainWorker(); FakeWorker.all = []; globalThis.Worker = FakeWorker as unknown as typeof Worker; });
afterEach(() => { shutdownTerrainWorker(); globalThis.Worker = originalWorker; });

test("replacing a route cancels pending work and old cleanup cannot kill the new worker", async () => {
  const releaseOld = initTerrainWorker(options(1));
  const old = FakeWorker.all.at(-1)!;
  const cancelled = generateChunkOffThread(0,0).catch(error => error.name);
  const oldId = old.messages.at(-1).id;
  initTerrainWorker(options(2));
  const current = FakeWorker.all.at(-1)!;
  expect(await cancelled).toBe("AbortError");
  expect(old.terminated).toBe(true);
  releaseOld(); expect(current.terminated).toBe(false);
  const pending = generateChunkOffThread(1,2);
  old.emit({ id: oldId, data: { cx: 99 } });
  const data = { cx: 1, cz: 2, worldScatter: { batches: {}, regions: {}, instances: 0 } } as TerrainStreamChunk;
  current.emit({ id: current.messages.at(-1).id, data });
  expect(await pending).toBe(data);
});

test("worker failures reject callers and restart using the active route configuration", async () => {
  initTerrainWorker(options(77));
  const failed = FakeWorker.all.at(-1)!;
  const rejected = generateChunkOffThread(0,0).catch(error => error.message);
  failed.onerror?.({ message: "simulated failure" });
  expect(await rejected).toBe("simulated failure");
  const retry = generateChunkOffThread(3,4);
  const replacement = FakeWorker.all.at(-1)!;
  expect(replacement.messages[0].terrainOptions.seed).toBe(77);
  replacement.emit({ id: replacement.messages.at(-1).id, data: { cx: 3, cz: 4 } });
  expect((await retry).cx).toBe(3);
});

test("a pool spreads chunks over its workers; one failing rejects only its own requests", async () => {
  initTerrainWorker(options(5), 2);
  const [a, b] = FakeWorker.all;
  expect(FakeWorker.all.length).toBe(2);
  expect(a.messages[0].type).toBe("init"); expect(b.messages[0].type).toBe("init");
  const first = generateChunkOffThread(0, 0), second = generateChunkOffThread(1, 0).catch(error => error.message);
  expect(a.messages.at(-1)).toMatchObject({ type: "gen", kx: 0 }); expect(b.messages.at(-1)).toMatchObject({ type: "gen", kx: 1 });
  b.onerror?.({ message: "b failed" });
  expect(await second).toBe("b failed");
  a.emit({ id: a.messages.at(-1).id, data: { cx: 0, cz: 0 } });
  expect((await first).cx).toBe(0);
  // The least busy worker takes the next request; a failed one restarts with the route.
  const third = generateChunkOffThread(2, 0), fourth = generateChunkOffThread(3, 0);
  const restarted = FakeWorker.all[2];
  expect(restarted.messages[0].terrainOptions.seed).toBe(5);
  expect(new Set([a.messages.at(-1).kx, restarted.messages.at(-1).kx])).toEqual(new Set([2, 3]));
  for (const w of [a, restarted]) w.emit({ id: w.messages.at(-1).id, data: { cx: w.messages.at(-1).kx } });
  expect([(await third).cx, (await fourth).cx]).toEqual([2, 3]);
});
