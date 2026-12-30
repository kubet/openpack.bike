// Static files and large JSON with the headers a game load needs: validators (a reload revalidates
// and gets 304 instead of downloading the bundle, the rider and the textures again), compression
// for text and geometry (the bundle, glTF, HDR and route JSON shrink 3–5× on the wire), and
// long-lived caching for versioned URLs (`?rev=`). Before, every file went out uncompressed with
// `no-store`, so each load moved ~70 MB.

import { brotliCompress, gzip, constants } from "node:zlib";
import { promisify } from "node:util";
import { resolve, sep } from "node:path";

const brotli = promisify(brotliCompress), gz = promisify(gzip);

/** Worth compressing: text and float-heavy binaries. Images (png, jpg, webp) and fonts already are. */
const COMPRESSIBLE = /\.(js|mjs|css|html|json|gltf|glb|bin|hdr|map|svg|txt|wasm)$/i;
/** Smaller bodies are sent as they are (bytes). */
const MIN_COMPRESS = 1024;
/** Compressed bodies kept in memory, by path + version (bytes). */
const CACHE_LIMIT = 256 * 1024 * 1024;

type Encoding = "br" | "gzip";
const cache = new Map<string, Promise<Uint8Array<ArrayBuffer>>>(), sizes = new Map<string, number>();
let cached = 0;

/** The encoding to answer with: brotli where the client takes it, else gzip, else none. */
export function pickEncoding(req: Request): Encoding | null {
  const accept = req.headers.get("accept-encoding") ?? "";
  return /\bbr\b/.test(accept) ? "br" : /\bgzip\b/.test(accept) ? "gzip" : null;
}

/** `body` compressed (cached under `key`). A file's body is a loader, read only when it isn't cached:
 *  read first, every request for a 35 MB scene held its own copy, cached or not. */
export function compress(key: string, body: Uint8Array | (() => Promise<Uint8Array>), encoding: Encoding): Promise<Uint8Array<ArrayBuffer>> {
  const id = `${encoding} ${key}`;
  let hit = cache.get(id);
  if (hit) { cache.delete(id); cache.set(id, hit); return hit; } // most recently used last
  // Brotli quality 5 and gzip 6: close to the best ratio at a fraction of the time, off the event loop.
  hit = (typeof body === "function" ? body() : Promise.resolve(body)).then(body => encoding === "br"
    ? brotli(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_SIZE_HINT]: body.length } })
    : gz(body, { level: 6 })).then(b => new Uint8Array(b));
  cache.set(id, hit);
  hit.then(b => {
    sizes.set(id, b.byteLength); cached += b.byteLength;
    // Least recently used out first (a rebuilt bundle leaves its old versions behind).
    for (const k of cache.keys()) {
      if (cached <= CACHE_LIMIT) break;
      const size = sizes.get(k);
      if (k === id || size === undefined) continue;
      cache.delete(k); sizes.delete(k); cached -= size;
    }
  }, () => cache.delete(id));
  return hit;
}

/** A body compressed for this client (cached under `key`, which must change with the content). */
export async function encodedBody(req: Request, key: string, body: Uint8Array): Promise<{ body: Uint8Array<ArrayBuffer> | Uint8Array; encoding: Encoding | null }> {
  const encoding = body.length >= MIN_COMPRESS ? pickEncoding(req) : null;
  return encoding ? { body: await compress(key, body, encoding), encoding } : { body, encoding: null };
}

/** A URL path decoded, or null when it names no file: a broken %-escape, a NUL (both threw: a 500). */
export function decodedPath(pathname: string): string | null {
  try { const path = decodeURIComponent(pathname); return path.includes("\0") ? null : path; } catch { return null; }
}

/** `path` resolved under `root`, or null when it would leave it (encoded `..`, absolute parts). */
export function within(root: string, path: string): string | null {
  const base = resolve(root), full = resolve(base, "." + sep + path);
  return full === base || full.startsWith(base + sep) ? full : null;
}

export interface StaticOptions {
  contentType?: string;
  /** Cache for a year without revalidating (the URL changes when the content does). */
  immutable?: boolean;
}

/** A file with a validator, compression and caching; 404 when missing. */
export async function serveStatic(req: Request, path: string | null, options: StaticOptions = {}): Promise<Response> {
  const f = path ? Bun.file(path) : null;
  if (!f || !(await f.exists())) return new Response("Not found", { status: 404 });
  const stat = await f.stat();
  const etag = `W/"${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`;
  const headers: Record<string, string> = {
    "Content-Type": options.contentType ?? f.type,
    "Cache-Control": options.immutable ? "public, max-age=31536000, immutable" : "no-cache",
    ETag: etag,
    Vary: "Accept-Encoding",
  };
  if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  const encoding = COMPRESSIBLE.test(path!) && stat.size >= MIN_COMPRESS ? pickEncoding(req) : null;
  if (!encoding) return new Response(f, { headers });
  const body = await compress(`${path} ${etag}`, async () => new Uint8Array(await f.arrayBuffer()), encoding);
  return new Response(body, { headers: { ...headers, "Content-Encoding": encoding } });
}

/** JSON, compressed when large (a route's map is ~1 MB of numbers). */
export async function jsonResponse(req: Request, data: unknown, init: ResponseInit = {}): Promise<Response> {
  const text = JSON.stringify(data), encoding = text.length >= 32 * 1024 ? pickEncoding(req) : null;
  const headers = { "Content-Type": "application/json;charset=utf-8", Vary: "Accept-Encoding", ...(init.headers as Record<string, string> | undefined) };
  if (!encoding) return new Response(text, { ...init, headers });
  const bytes = new TextEncoder().encode(text);
  const body = encoding === "br"
    ? await brotli(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 4, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } })
    : await gz(bytes, { level: 5 });
  return new Response(body, { ...init, headers: { ...headers, "Content-Encoding": encoding } });
}
