// Content-addressed storage for prepared real-world route surroundings.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RouteWorld } from "@shared/routeWorld";

const HASH = /^[a-f0-9]{64}$/;

export class WorldStore {
  private readonly memory = new Map<string, Uint8Array<ArrayBuffer>>();
  constructor(private readonly directory = join(process.cwd(), "maps", "imported", "world")) {}

  /** Saves gzip-compressed JSON; the hash covers the uncompressed JSON text. */
  async save(world: RouteWorld, signal?: AbortSignal): Promise<{ hash: string; bytes: number }> {
    const json = JSON.stringify(world), hash = createHash("sha256").update(json).digest("hex");
    const gz = Bun.gzipSync(new TextEncoder().encode(json), { level: 7 });
    await mkdir(this.directory, { recursive: true });
    const path = join(this.directory, `${hash}.json.gz`), temp = join(this.directory, `${randomUUID()}.tmp`);
    try {
      await writeFile(temp, gz);
      if (signal?.aborted) throw new DOMException("Preparation cancelled", "AbortError");
      await rename(temp, path);
    } finally { await rm(temp, { force: true }); }
    this.remember(hash, gz);
    return { hash, bytes: gz.length };
  }

  async read(hash: string): Promise<Uint8Array<ArrayBuffer>> {
    if (!HASH.test(hash)) throw new Error("Invalid world identity.");
    const cached = this.memory.get(hash);
    if (cached) return cached;
    const gz = new Uint8Array(await readFile(join(this.directory, `${hash}.json.gz`)));
    const json = Bun.gunzipSync(gz);
    if (createHash("sha256").update(json).digest("hex") !== hash) throw new Error("Saved world data is damaged. Prepare the route again.");
    return this.remember(hash, gz);
  }

  private remember(hash: string, gz: Uint8Array<ArrayBuffer>) {
    this.memory.delete(hash); this.memory.set(hash, gz);
    while (this.memory.size > 8) this.memory.delete(this.memory.keys().next().value!);
    return gz;
  }
}

export const worldStore = new WorldStore();
