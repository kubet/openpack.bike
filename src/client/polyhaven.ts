// Suspense-friendly Poly Haven asset resolver.
// We hit our own /api/poly/<id> proxy which downloads + caches on the server,
// then returns the public path the client can load with normal Three.js loaders.
//
// Throws a Promise (React Suspense pattern) so Three loaders inside <Suspense>
// just work without per-asset state plumbing.

const cache = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();
const failed = new Map<string, Error>();

export type AssetKind = "hdri" | "texture" | "model";
export type TextureMap = "diffuse" | "nor_gl" | "rough" | "ao" | "arm";

export function usePolyAsset(
  id: string,
  kind: AssetKind,
  res = "1k",
  map: TextureMap = "diffuse"
): string {
  const key = `${id}:${kind}:${res}:${map}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const err = failed.get(key);
  if (err) throw err;
  let p = inflight.get(key);
  if (!p) {
    const url =
      `/api/poly/${encodeURIComponent(id)}?kind=${kind}&res=${res}` +
      (kind === "texture" ? `&map=${map}` : "");
    p = fetch(url)
      .then(async (r) => {
        const j = (await r.json()) as { ok: boolean; publicPath?: string; error?: string };
        if (!j.ok || !j.publicPath) throw new Error(j.error || "poly haven proxy failed");
        cache.set(key, j.publicPath);
        return j.publicPath;
      })
      .catch((e: Error) => {
        failed.set(key, e);
        throw e;
      });
    inflight.set(key, p);
  }
  throw p;
}

/** Promise form of usePolyAsset for imperative (non-React) loaders. */
export function loadPolyAsset(id: string, kind: AssetKind, res = "1k", map: TextureMap = "diffuse"): Promise<string> {
  try { return Promise.resolve(usePolyAsset(id, kind, res, map)); }
  catch (pending) { return pending instanceof Promise ? (pending as Promise<string>) : Promise.reject(pending); }
}
