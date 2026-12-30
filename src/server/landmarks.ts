// Routes prepared before places of worship were read (OpenMapTiles poi class place_of_worship):
// their saved world's buildings get their rites from the cached map tiles, the same dataset the
// route was prepared from (offline: nothing is fetched), saved as a new content-addressed world.
// The stored route file stays as it was; the served copy points at the new world. Best effort:
// on any failure the route keeps its world.
import type { MapData } from "@shared/mapFormat";
import { LANDMARKS_VERSION, validateRouteWorld } from "@shared/routeWorld";

export async function withLandmarks(map: MapData): Promise<MapData> {
  const real = map.meta.realWorld, reference = map.meta.geoReference;
  if (!real || !reference || real.landmarks === LANDMARKS_VERSION) return map;
  try {
    const { planWorldTiles, collectFeatures, tagWorship } = await import("./routeWorldBuilder");
    const { planTerrain } = await import("@shared/realTerrain");
    const { OsmTileService, OSM_TILE_ZOOM } = await import("./osmTiles");
    const { decodeVectorTile } = await import("./vectorTile");
    const { worldStore } = await import("./worldStore");
    // Cached tiles only: the last known dataset, never a newer one from the network; only their
    // points of interest are decoded.
    const cached = new OsmTileService({ fetch: () => Promise.reject(new Error("cached tiles only")) }), poi = new Set(["poi"]);
    const ids = planWorldTiles(map.controlPoints, reference), signal = AbortSignal.timeout(20000);
    const tiles = await Promise.all(ids.map(async id => { const bytes = await cached.raw(id.x, id.y, signal); return { ...id, z: OSM_TILE_ZOOM, layers: bytes ? decodeVectorTile(bytes, poi) : [] }; }));
    const sites = collectFeatures(tiles, reference, planTerrain(map.controlPoints, reference).bounds).worship ?? [];
    let saved = { hash: real.hash, bytes: real.bytes };
    if (sites.length) {
      const world = validateRouteWorld(JSON.parse(new TextDecoder().decode(Bun.gunzipSync(await worldStore.read(real.hash)))));
      if (tagWorship(world.buildings, sites)) saved = await worldStore.save(world);
    }
    return { ...map, meta: { ...map.meta, realWorld: { ...real, ...saved, landmarks: LANDMARKS_VERSION } } };
  } catch (error) {
    console.warn(`[route] landmarks unavailable for ${map.meta.routeId}: ${(error as Error).message}`);
    return map;
  }
}
