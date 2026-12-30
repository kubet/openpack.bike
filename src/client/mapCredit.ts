// The credit a route's map data asks for (OpenStreetMap's ODbL, OpenMapTiles' CC-BY, the elevation
// sources' terms): shown where the rider looks before and between riding (the loading screen, the
// ride menu), linking to the full credits; null for a route made of none of it.
import type { MapData } from "@shared/mapFormat";

export const CREDITS_PAGE = "/terrain-attribution.html";

export function mapCredit(map: MapData): string | null {
  if (!map.meta.terrain) return null;
  return map.meta.realWorld ? "© OpenStreetMap contributors · OpenMapTiles · Elevation: Mapzen" : `Real elevation · Mapzen / contributors · ${Math.round(map.meta.terrain.metresPerPixel)} m sampling`;
}
