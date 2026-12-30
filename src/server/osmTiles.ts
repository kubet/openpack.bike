// OpenStreetMap vector tiles (OpenMapTiles schema) from the key-free OpenFreeMap CDN.
// Tiles are cached on disk per published data version, so re-preparing a route
// or preparing a nearby one does not download the same area again.

import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { randomUUID } from "node:crypto";
import { decodeVectorTile, type TileLayer } from "./vectorTile";
import { SharedWork } from "./sharedWork";

export const OSM_TILE_ZOOM = 14;
const TILEJSON_URL = "https://tiles.openfreemap.org/planet";
const USER_AGENT = "openpack/0.1 (route world builder; +https://openpack.bike)";
export const WORLD_LAYERS = new Set(["transportation", "building", "water", "waterway", "landcover", "landuse", "poi"]);

export type TileFetcher = (url: string, init: RequestInit) => Promise<Response>;
export interface OsmTileServiceOptions { directory?: string; fetch?: TileFetcher; timeoutMs?: number; maxBytes?: number; concurrency?: number }
export interface DecodedTile { x: number; y: number; z: number; layers: TileLayer[] }

export class OsmTileService {
  private readonly directory: string;
  private readonly request: TileFetcher;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly concurrency: number;
  private template: { url: string; version: string; at: number } | null = null;
  private used = -1;
  private counting: Promise<number> | null = null;
  private pruned = 0;
  private active = 0;
  private waiters: (() => void)[] = [];
  private readonly inFlight = new SharedWork<Uint8Array | null>();
  private readonly index = new SharedWork<{ url: string; version: string }>();
  constructor(options: OsmTileServiceOptions = {}) {
    this.directory = options.directory ?? join(process.cwd(), "maps", "imported", "osm");
    this.request = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 12000;
    this.maxBytes = options.maxBytes ?? 1024 * 1024 * 1024;
    // OpenFreeMap limits offline downloads to four parallel requests.
    this.concurrency = Math.min(options.concurrency ?? 4, 4);
  }

  private async slot<T>(work: () => Promise<T>): Promise<T> {
    if (this.active >= this.concurrency) await new Promise<void>(resolve => this.waiters.push(resolve)); else this.active++;
    try { return await work(); } finally { const next = this.waiters.shift(); if (next) next(); else this.active--; }
  }

  /** Current tile URL template; the published version is part of the cache key. */
  async source(signal?: AbortSignal): Promise<{ url: string; version: string }> {
    if (this.template && Date.now() - this.template.at < 6 * 3600_000) return this.template;
    // One ask for every tile asking at once (each asked it: 52 asks for a route's 52 tiles).
    return this.index.join("index", stop => this.fetchSource(stop), signal);
  }

  private async fetchSource(stop: AbortSignal): Promise<{ url: string; version: string }> {
    const cachePath = join(this.directory, "tilejson.json");
    try {
      const response = await this.request(TILEJSON_URL, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.any([stop, AbortSignal.timeout(this.timeoutMs)]) });
      if (!response.ok) throw new Error(`Map data index returned ${response.status}.`);
      const json = await response.json() as { tiles?: string[] };
      const url = json.tiles?.[0];
      const version = url && /\/planet\/([A-Za-z0-9_.-]+)\/\{z\}\/\{x\}\/\{y\}\.pbf$/.exec(url)?.[1];
      if (!url || !version || !url.startsWith("https://tiles.openfreemap.org/")) throw new Error("Map data index is not in the expected format.");
      this.template = { url, version, at: Date.now() };
      await mkdir(this.directory, { recursive: true });
      // Earlier datasets go only once the index names this one (it is what an offline start reads).
      await writeFile(cachePath, JSON.stringify({ url, version })).then(() => this.prune(version), () => {});
      return this.template;
    } catch (error) {
      if (stop.aborted) throw error;
      // Offline: reuse the last known dataset, which may already be cached.
      try { const cached = JSON.parse(await readFile(cachePath, "utf8")); if (typeof cached.url === "string" && typeof cached.version === "string") { this.template = { ...cached, at: Date.now() - 5 * 3600_000 }; return cached; } } catch { /* no local index */ }
      throw new Error(`Map data is unavailable (${(error as Error).message}). Retry, or ride with stylized scenery.`);
    }
  }

  /** The tiles of earlier datasets are read no more (a tile's dataset is part of its name): they go,
   *  or they kept the cache's room taken for good, and nothing new was kept. */
  private async prune(version: string) {
    try {
      for (const name of await readdir(this.directory))
        if (name !== version && /^\d{8}_\d{6}_pt$/.test(name)) await rm(join(this.directory, name), { recursive: true, force: true });
    } catch { /* nothing kept yet */ }
    // Counted again (another instance may have pruned first); a count under way is stale.
    this.pruned++;
    this.used = -1;
    this.counting = null;
  }

  private async budget(): Promise<number> {
    if (this.used >= 0) return this.used;
    // One count at a time, and whoever asks meanwhile waits for it (it was 0 meanwhile: no limit).
    if (this.counting) return this.counting;
    const pruned = this.pruned;
    return this.counting = (async () => {
      let kept = 0;
      // A file gone while counting (a tile healed, the layouts' own temporary files) counts 0.
      try {
        for (const version of await readdir(this.directory)) {
          const dir = join(this.directory, version);
          if (!(await stat(dir).catch(() => null))?.isDirectory()) continue;
          for (const name of await readdir(dir).catch(() => [])) kept += (await stat(join(dir, name)).catch(() => null))?.size ?? 0;
        }
      } catch { /* empty cache */ }
      // A prune since has let this count go (a newer one may run): it stores nothing.
      if (pruned === this.pruned) { this.counting = null; this.used = kept; }
      return kept;
    })();
  }

  /** Raw (uncompressed) tile bytes, or null for an empty tile. */
  async raw(x: number, y: number, signal?: AbortSignal): Promise<Uint8Array | null> {
    const z = OSM_TILE_ZOOM;
    if (![x, y].every(v => Number.isInteger(v) && v >= 0 && v < 2 ** z)) throw new Error("Invalid map tile coordinate.");
    const { url, version } = await this.source(signal);
    const key = `${version}/${z}-${x}-${y}`;
    return this.inFlight.join(key, async stop => {
      const dir = join(this.directory, version), path = join(dir, `${z}-${x}-${y}.pbf`);
      try { const saved = await readFile(path); return saved.length ? inflate(new Uint8Array(saved)) : null; } catch { /* not kept */ }
      // Kept only when it is a map tile, or the server's word that there is none (204): an error
      // page sent as a 200, or a moment's 404, was kept for good, and the area had no map from then on.
      const { bytes, tile, keep } = await this.slot(async () => {
        for (let attempt = 0; ; attempt++) {
          if (stop.aborted) throw new DOMException("Map data cancelled", "AbortError");
          try {
            const response = await this.request(url.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y)), {
              headers: { "User-Agent": USER_AGENT, "Accept-Encoding": "gzip" },
              signal: AbortSignal.any([stop, AbortSignal.timeout(this.timeoutMs)]),
            });
            if (response.status === 204) return { bytes: new Uint8Array(0), tile: null, keep: true };
            // A 404 is asked once more before the tile counts as empty (a hole in the route's world).
            if (response.status === 404 && attempt === 0) throw new Error("Map tile returned 404.");
            if (response.status === 404) return { bytes: new Uint8Array(0), tile: null, keep: false };
            if (!response.ok) throw new Error(`Map tile returned ${response.status}.`);
            const body = new Uint8Array(await response.arrayBuffer());
            if (body.length > 6 * 1024 * 1024) throw new Error("Map tile exceeded the size limit.");
            const tile = inflate(body);
            decodeVectorTile(tile, WORLD_LAYERS);
            return { bytes: body, tile, keep: true };
          } catch (error) {
            if (stop.aborted || attempt >= 2) throw error;
            await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)));
          }
        }
      });
      // Not kept once the index names a newer dataset (its folder would come back after the prune).
      if (keep && this.template?.version === version && await this.budget() + bytes.length <= this.maxBytes && this.template?.version === version) {
        await mkdir(dir, { recursive: true });
        const temp = join(dir, `${randomUUID()}.tmp`);
        try { await writeFile(temp, bytes); await rename(temp, path); if (this.used >= 0) this.used += bytes.length; } catch { /* cache is optional */ } finally { await rm(temp, { force: true }); }
      }
      return tile;
    }, signal);
  }

  async tile(x: number, y: number, signal?: AbortSignal): Promise<DecodedTile> {
    const bytes = await this.raw(x, y, signal);
    try { return { x, y, z: OSM_TILE_ZOOM, layers: bytes ? decodeVectorTile(bytes, WORLD_LAYERS) : [] }; }
    catch {
      // One kept before tiles were checked can be damaged: it goes, and is fetched again (once).
      await this.forget(x, y);
      const again = await this.raw(x, y, signal);
      return { x, y, z: OSM_TILE_ZOOM, layers: again ? decodeVectorTile(again, WORLD_LAYERS) : [] };
    }
  }

  private async forget(x: number, y: number) {
    if (!this.template) return;
    const path = join(this.directory, this.template.version, `${OSM_TILE_ZOOM}-${x}-${y}.pbf`);
    // Its size off the count once (two healing it at once: the second finds it gone).
    try { const size = (await stat(path)).size; await rm(path); if (this.used >= 0) this.used -= size; } catch { /* already gone */ }
  }
}

function inflate(bytes: Uint8Array): Uint8Array {
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return new Uint8Array(gunzipSync(bytes, { maxOutputLength: 24 * 1024 * 1024 }));
  return bytes;
}

export const osmTileService = new OsmTileService();
