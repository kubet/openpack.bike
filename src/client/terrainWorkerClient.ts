// A small pool of bounded producers per active route. Replacing a route cancels old work;
// a failed worker can restart from the retained initialization configuration.
//
// perf: chunks are independent, so two workers fill the ring twice as fast after a teleport
// or a sharp turn (one worker took ~5 s to fill a 7×7 ring on a busy machine). Each worker holds
// its own copy of the route (tens of MB), so lighter rendering keeps a single one.
import type { TerrainWorkerInit, TerrainWorkerGen, TerrainWorkerHorizon, TerrainWorkerSkyline, TerrainWorkerResponse, TerrainStreamChunk, SkylineMesh } from "./terrainWorker";
import { logEvent } from "./perfTrace";
import type { HorizonMesh } from "./world/horizon";

export type TerrainWorkerInitOptions = Omit<TerrainWorkerInit,"type">;

/** Workers for full rendering: two where the machine has cores to spare, else one. */
export function terrainWorkerCount(lite: boolean): number {
  const cores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 2 : 2;
  return lite || cores < 4 ? 1 : 2;
}

interface Slot { worker: Worker | null; busy: number }
let slots: Slot[] = [];
let configuration: TerrainWorkerInitOptions | null = null;
let session = 0;
let nextId = 1;
const pending = new Map<number, { resolve: (data: never) => void; reject: (error: unknown) => void; slot: Slot }>();

function ensureWorker(slot: Slot): Worker {
  if (slot.worker) return slot.worker;
  if (!configuration) throw new Error("Terrain worker has no active route");
  const current = new Worker("/dist/terrainWorker.js", { type: "module" });
  slot.worker = current;
  current.onmessage = (event: MessageEvent<(TerrainWorkerResponse | { id: number; data: HorizonMesh }) & { error?: string }>) => {
    if (slot.worker !== current) return;
    const timing = event.data as unknown as { type?: string; stages?: [string, number][] };
    if (timing.type === "init-timing") { for (const [stage, ms] of timing.stages ?? []) logEvent(`worker-init:${stage}`, ms); return; }
    const request = pending.get(event.data.id);
    if (!request) return;
    pending.delete(event.data.id); slot.busy--;
    if (event.data.error) request.reject(new Error(event.data.error));
    else {
      if ("ms" in event.data && event.data.ms !== undefined) logEvent("chunk-worker", event.data.ms);
      request.resolve(event.data.data as never);
    }
  };
  current.onerror = (event) => {
    if (slot.worker !== current) return;
    current.terminate(); slot.worker = null; slot.busy = 0;
    for (const [id, request] of pending) if (request.slot === slot) { pending.delete(id); request.reject(new Error(event.message || "Terrain worker failed")); }
  };
  const message: TerrainWorkerInit = { type: "init", ...configuration };
  current.postMessage(message);
  return current;
}

export function initTerrainWorker(options: TerrainWorkerInitOptions, count = 1): () => void {
  shutdownTerrainWorker();
  configuration = options;
  slots = Array.from({ length: Math.max(1, count) }, () => ({ worker: null, busy: 0 }));
  const owner = session;
  slots.forEach(ensureWorker);
  return () => { if (session === owner) shutdownTerrainWorker(); };
}

/** Accepting work: a route is configured (a failed worker restarts on the next request). */
export function isTerrainWorkerReady(): boolean { return slots.length > 0 && !!configuration; }
/** Workers serving the route (the streamer keeps about two requests in flight per worker). */
export function terrainWorkers(): number { return slots.length; }

/** The worker with the least queued work (the first on ties: it also serves the horizon). */
function post(message: TerrainWorkerGen | TerrainWorkerHorizon | TerrainWorkerSkyline, slot = slots.reduce((best, s) => s.busy < best.busy ? s : best, slots[0])): Promise<never> {
  try {
    if (!slot) throw new Error("Terrain worker has no active route");
    const current = ensureWorker(slot);
    return new Promise((resolve, reject) => {
      pending.set(message.id, { resolve, reject, slot }); slot.busy++;
      try { current.postMessage(message); }
      catch (error) { pending.delete(message.id); slot.busy--; reject(error); }
    });
  } catch (error) { return Promise.reject(error); }
}

export function generateChunkOffThread(kx: number, kz: number): Promise<TerrainStreamChunk> {
  return post({ type: "gen", id: nextId++, kx, kz });
}

/** Distant landscape around (x, z) for real-terrain routes. */
export function generateHorizonOffThread(x: number, z: number): Promise<HorizonMesh> {
  return post({ type: "horizon", id: nextId++, x, z }, slots[0]);
}

/** The route's far landmarks (`world/skyline.ts`), built once in the worker that serves the horizon. */
export function generateSkylineOffThread(): Promise<SkylineMesh> {
  return post({ type: "skyline", id: nextId++ }, slots[0]);
}

export function shutdownTerrainWorker(): void {
  session++;
  for (const slot of slots) slot.worker?.terminate();
  slots = []; configuration = null;
  for (const request of pending.values()) request.reject(new DOMException("Terrain route replaced", "AbortError"));
  pending.clear();
}
