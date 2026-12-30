// The thread a real-world route's preparation runs on (terrainJobs.ts). Its street matching, world
// assembly and road profile take seconds of CPU at a time (2.5 s in one stretch for a 76 km route
// from cached data): on the game server's main thread that would freeze every rider's connection
// it relays. Jobs interleave here as they did there, each cancellable.
import { prepareRealTerrain } from "./elevationService";
import { withTunnels } from "./tunnels";
import type { MapData } from "@shared/mapFormat";

declare const self: Worker;

type Job = { id: number; cancel?: true; kind?: "prepare" | "tunnels"; map?: MapData };
const running = new Map<number, AbortController>();

self.onmessage = async (event: MessageEvent<Job>) => {
  const job = event.data;
  if (job.cancel) { running.get(job.id)?.abort(); return; }
  const stop = new AbortController();
  running.set(job.id, stop);
  try {
    const map = job.kind === "tunnels"
      ? await withTunnels(job.map!)
      : await prepareRealTerrain(job.map!, progress => postMessage({ id: job.id, progress }), stop.signal);
    postMessage({ id: job.id, map });
  } catch (error) {
    postMessage({ id: job.id, error: { name: (error as Error).name, message: (error as Error).message } });
  } finally {
    running.delete(job.id);
  }
};
