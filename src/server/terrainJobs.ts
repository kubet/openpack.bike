// Real-world route preparation off the game server's main thread (terrainWorker.ts), which relays
// every rider's connection: one worker for all of it, made when first needed and anew if it dies or
// closes (its jobs then fail, as a preparation's error does).
import type { MapData } from "@shared/mapFormat";
import type { TerrainProgress } from "@shared/realTerrain";

type Pending = { done(map: MapData): void; fail(error: Error): void; progress?(event: TerrainProgress): void };
let worker: Worker | null = null, seq = 0;
const pending = new Map<number, Pending>();

function theWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL("./terrainWorker.ts", import.meta.url).href);
  // Nothing waiting on it: it doesn't keep the process (a test, a script) alive.
  (w as unknown as { unref?(): void }).unref?.();
  w.onmessage = (event: MessageEvent<{ id: number; progress?: TerrainProgress; map?: MapData; error?: { name: string; message: string } }>) => {
    const m = event.data, job = pending.get(m.id);
    if (!job) return;
    if (m.progress) { job.progress?.(m.progress); return; }
    pending.delete(m.id);
    if (m.error) { const error = new Error(m.error.message); error.name = m.error.name; job.fail(error); }
    else job.done(m.map!);
  };
  // Gone (an error, or closed without one): its jobs fail, and the next job makes a new worker.
  const gone = (message: string) => {
    if (worker !== w) return;
    worker = null;
    const error = new Error(message);
    for (const job of pending.values()) job.fail(error);
    pending.clear();
  };
  w.onerror = event => { gone(`Terrain preparation stopped: ${event.message}`); w.terminate(); };
  w.addEventListener("close", () => gone("Terrain preparation stopped: its worker closed."));
  return worker = w;
}

function run(kind: "prepare" | "tunnels", map: MapData, signal?: AbortSignal, progress?: (event: TerrainProgress) => void): Promise<MapData> {
  if (signal?.aborted) return Promise.reject(new DOMException("Terrain preparation cancelled", "AbortError"));
  const id = ++seq, w = theWorker();
  return new Promise<MapData>((resolve, reject) => {
    const cancel = () => w.postMessage({ id, cancel: true });
    const settle = () => signal?.removeEventListener("abort", cancel);
    signal?.addEventListener("abort", cancel, { once: true });
    pending.set(id, { done: map => { settle(); resolve(map); }, fail: error => { settle(); reject(error); }, progress });
    w.postMessage({ id, kind, map });
  });
}

/** prepareRealTerrain (elevationService.ts) on the worker: the same result, progress and errors. */
export function prepareRealTerrainOffThread(map: MapData, onProgress: (event: TerrainProgress) => void, signal?: AbortSignal): Promise<MapData> {
  return run("prepare", map, signal, onProgress);
}

/** withTunnels (tunnels.ts) on the worker: a route prepared before tunnels gets its world's on load. */
export function withTunnelsOffThread(map: MapData): Promise<MapData> {
  return run("tunnels", map);
}
