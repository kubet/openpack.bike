// Tiny Poly Haven proxy + on-disk cache.
// We never call PH from the client — we proxy + cache so:
//  1. We don't hammer their CDN every page load.
//  2. CORS / headers / format conversion stay on our side.
// Cache layout: assets/polyhaven/<id>/<filename>

import { mkdir, writeFile } from "node:fs/promises";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";

const PH_API = "https://api.polyhaven.com";
// Poly Haven API terms §2.4: identify requests from both the game and the asset tools.
export const POLY_HAVEN_HEADERS = { "User-Agent": "OpenPack/0.1 (+https://openpack.bike)" };
const CACHE_ROOT = join(process.cwd(), "assets", "polyhaven");

await mkdir(CACHE_ROOT, { recursive: true });

interface FileNode {
  url: string;
  md5?: string;
  size?: number;
}

type FileTree = Record<string, unknown>;

async function fetchJson<T>(path: string): Promise<T> {
  const res = await fetch(`${PH_API}${path}`, { headers: POLY_HAVEN_HEADERS });
  if (!res.ok) throw new Error(`PH ${path} -> ${res.status}`);
  return (await res.json()) as T;
}

// Recursively find the first leaf {url, md5, ...} that matches `formatPref`.
function pickFile(tree: FileTree, formatPref: string[]): FileNode | null {
  // BFS by format priority — try each format in order.
  for (const fmt of formatPref) {
    const found = walk(tree, fmt);
    if (found) return found;
  }
  return null;

  function walk(node: unknown, fmt: string): FileNode | null {
    if (!node || typeof node !== "object") return null;
    const obj = node as Record<string, unknown>;
    if (typeof obj.url === "string" && (obj.url as string).endsWith(`.${fmt}`)) {
      return obj as unknown as FileNode;
    }
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      const r = walk(v, fmt);
      if (r) return r;
    }
    return null;
  }
}

export interface ResolvedAsset {
  cachePath: string;       // absolute path on disk
  publicPath: string;      // URL clients should fetch (served by our static handler)
  url: string;             // upstream URL
  format: string;
}

// PBR map slots for textures. PH packages each material as a set of these.
//   diffuse  — base color
//   nor_gl   — OpenGL-convention tangent-space normal
//   rough    — linear roughness
//   ao       — ambient occlusion
//   arm      — combined (R=AO, G=Rough, B=Metal) — single-file alternative
export type TextureMap = "diffuse" | "nor_gl" | "rough" | "ao" | "arm";

// Map alias → the JSON tree key Poly Haven uses (case-sensitive, varies).
const TEXTURE_MAP_ALIASES: Record<TextureMap, string[]> = {
  diffuse: ["Diffuse", "Color", "diff", "albedo"],
  nor_gl:  ["nor_gl", "NormalGL", "Normal", "nor_dx"],
  rough:   ["Rough", "Roughness", "rough"],
  ao:      ["AO"],
  arm:     ["arm", "ARM"],
};

const CACHED_FORMATS = { hdri: ["hdr", "exr"], texture: ["jpg", "png"], model: ["glb", "gltf", "fbx"] } as const;

// The proxy is public, so what it may fetch is bounded: the resolutions the game uses (it asks for
// 1k; 2k at most), a file of at most MAX_FILE_BYTES streamed to disk, one download per file at a
// time, at most MAX_DOWNLOADS at once, and the cache within CACHE_BUDGET_BYTES (the disk is shared).
const RESOLUTIONS = new Set(["1k", "2k"]), MAX_FILE_BYTES = 40 << 20, MAX_DOWNLOADS = 2, CACHE_BUDGET_BYTES = 2 << 30;
const inflight = new Map<string, Promise<ResolvedAsset>>();
let downloading = 0, cacheBytes: number | null = null;
function dirBytes(dir: string): number {
  let n = 0;
  try { for (const e of readdirSync(dir, { withFileTypes: true })) n += e.isDirectory() ? dirBytes(join(dir, e.name)) : statSync(join(dir, e.name)).size; } catch { /* none yet */ }
  return n;
}
/** Whether the asset is on disk already (a request that costs no download). */
export function isCached(id: string, kind: "hdri" | "texture" | "model", resolution = "1k", map: TextureMap = "diffuse"): boolean {
  if (!/^[a-z0-9_-]+$/i.test(id)) return false;
  const stem = kind === "texture" ? `texture_${map}_${resolution}` : `${kind}_${resolution}`;
  return CACHED_FORMATS[kind].some(ext => existsSync(join(CACHE_ROOT, id, `${stem}.${ext}`)));
}

// Resolve a Poly Haven asset id → cached public URL. Downloads on first hit.
// For textures, `map` selects which PBR slot you want (diffuse / nor_gl / etc.).
export function resolveAsset(id: string, kind: "hdri" | "texture" | "model", resolution = "1k", map: TextureMap = "diffuse"): Promise<ResolvedAsset> {
  const key = `${id}|${kind}|${resolution}|${map}`, running = inflight.get(key);
  if (running) return running;
  const job = resolveOnce(id, kind, resolution, map).finally(() => inflight.delete(key));
  inflight.set(key, job);
  return job;
}

async function resolveOnce(
  id: string,
  kind: "hdri" | "texture" | "model",
  resolution: string,
  map: TextureMap
): Promise<ResolvedAsset> {
  if (!/^[a-z0-9_-]+$/i.test(id) || !RESOLUTIONS.has(resolution) || !(map in TEXTURE_MAP_ALIASES) || !(kind in CACHED_FORMATS)) throw new Error(`PH: bad asset ${id}`);
  // Cache first: a file already on disk is served without asking the API, so the game
  // keeps its textures and sky when api.polyhaven.com is slow or unreachable.
  const stem = kind === "texture" ? `texture_${map}_${resolution}` : `${kind}_${resolution}`;
  for (const ext of CACHED_FORMATS[kind]) {
    const cacheName = `${stem}.${ext}`, cachePath = join(CACHE_ROOT, id, cacheName);
    if (existsSync(cachePath)) return { cachePath, publicPath: `/assets/polyhaven/${id}/${cacheName}`, url: "", format: ext };
  }

  const tree = await fetchJson<FileTree>(`/files/${encodeURIComponent(id)}`);

  // Drill into the relevant subtree.
  let sub: unknown = tree;
  if (kind === "hdri") sub = (tree as Record<string, unknown>).hdri ?? tree;
  if (kind === "texture") {
    // Try each alias for the requested PBR slot until one resolves.
    const root = tree as Record<string, unknown>;
    const aliases = TEXTURE_MAP_ALIASES[map] ?? ["Diffuse"];
    let found: unknown = null;
    for (const a of aliases) {
      if (root[a]) {
        found = root[a];
        break;
      }
    }
    sub = found ?? root.Diffuse ?? root;
  }
  if (kind === "model") sub = (tree as Record<string, unknown>).gltf ?? (tree as Record<string, unknown>).glb ?? tree;

  // Drill to resolution.
  if (typeof sub === "object" && sub) {
    const r = (sub as Record<string, unknown>)[resolution];
    if (r) sub = r;
  }

  const formats = [...CACHED_FORMATS[kind]];

  const file = pickFile(sub as FileTree, formats);
  if (!file) throw new Error(`PH: no file for ${id}/${kind}${kind === "texture" ? `/${map}` : ""}/${resolution}`);

  const ext = file.url.split(".").pop() ?? "bin";
  // Texture cache paths differentiate by map slot so diffuse/normal/rough
  // co-exist for the same asset id.
  const cacheName =
    kind === "texture" ? `texture_${map}_${resolution}.${ext}` : `${kind}_${resolution}.${ext}`;
  const cachePath = join(CACHE_ROOT, id, cacheName);
  const publicPath = `/assets/polyhaven/${id}/${cacheName}`;

  if (!existsSync(cachePath)) {
    cacheBytes ??= dirBytes(CACHE_ROOT);
    if (cacheBytes >= CACHE_BUDGET_BYTES) throw new Error("PH: the asset cache is full");
    if (downloading >= MAX_DOWNLOADS) throw new Error("PH: busy, try again shortly");
    downloading++;
    try {
      const res = await fetch(file.url, { headers: POLY_HAVEN_HEADERS, signal: AbortSignal.timeout(60_000) });
      if (!res.ok || !res.body) throw new Error(`PH download ${file.url} -> ${res.status}`);
      if (Number(res.headers.get("content-length") ?? 0) > MAX_FILE_BYTES) throw new Error(`PH: ${id} is too large`);
      // Streamed with a cap (a missing or false length can't make it hold more).
      const parts: Uint8Array[] = [];
      let size = 0;
      for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
        size += part.length;
        if (size > MAX_FILE_BYTES) throw new Error(`PH: ${id} is too large`);
        parts.push(part);
      }
      await mkdir(dirname(cachePath), { recursive: true });
      await writeFile(cachePath, Buffer.concat(parts));
      cacheBytes += size;
      console.log(`[ph] cached ${id}${kind === "texture" ? `:${map}` : ""} ${resolution} (${(size / 1024).toFixed(0)} KB)`);
    } finally { downloading--; }
  }

  return { cachePath, publicPath, url: file.url, format: ext };
}
