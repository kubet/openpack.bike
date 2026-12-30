// Routes prepared before piers were read (OSM man_made=pier): their saved world gets its piers
// from the cached map tiles, the same dataset the route was prepared from (offline: nothing is
// fetched), saved as a new content-addressed world. The stored route file stays as it was; the
// served copy points at the new world. Best effort: on any failure the route keeps its world.
import type { MapData } from "@shared/mapFormat";
import { PIERS_VERSION, validateRouteWorld } from "@shared/routeWorld";

export async function withPiers(map: MapData): Promise<MapData> {
  const real = map.meta.realWorld, reference = map.meta.geoReference;
  if (!real || !reference || real.piers === PIERS_VERSION) return map;
  try {
    const { planWorldTiles, collectFeatures, routePiers } = await import("./routeWorldBuilder");
    const { planTerrain } = await import("@shared/realTerrain");
    const { OsmTileService } = await import("./osmTiles");
    const { worldStore } = await import("./worldStore");
    // Cached tiles only: the last known dataset, never a newer one from the network.
    const cached = new OsmTileService({ fetch: () => Promise.reject(new Error("cached tiles only")) });
    const ids = planWorldTiles(map.controlPoints, reference), signal = AbortSignal.timeout(20000);
    const tiles = await Promise.all(ids.map(id => cached.tile(id.x, id.y, signal)));
    const piers = routePiers(collectFeatures(tiles, reference, planTerrain(map.controlPoints, reference).bounds), map.controlPoints);
    let saved = { hash: real.hash, bytes: real.bytes };
    if (piers.length) {
      const world = validateRouteWorld(JSON.parse(new TextDecoder().decode(Bun.gunzipSync(await worldStore.read(real.hash)))));
      saved = await worldStore.save({ ...world, piers });
    }
    return { ...map, meta: { ...map.meta, realWorld: { ...real, ...saved, piers: PIERS_VERSION } } };
  } catch (error) {
    console.warn(`[route] piers unavailable for ${map.meta.routeId}: ${(error as Error).message}`);
    return map;
  }
}
