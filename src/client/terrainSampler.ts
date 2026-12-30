// Single source of truth for ground height across the world.
//
// Used by:
//   • Ground mesh — to displace vertices.
//   • Every prop / tree / boulder — to anchor at the actual terrain elevation
//     so nothing floats and nothing buries.
//
// The ground is a gentle noise on the road's local height, fitted to the road, its lakes and its
// ravines by worldConformedHeight (terrainPipeline.ts), as the terrain workers fit theirs.

import type { TrackPath } from "./track";
import { getLakes, getRavines } from "./mapClient";
import { makeNearestRoadPoint } from "@shared/PolylineIndex";
import { worldConformedHeight } from "./terrainPipeline";

const NEAREST_ROAD = makeNearestRoadPoint();

export interface TerrainSample {
  /** Final terrain Y at (x, z) in metres. */
  y: number;
  /** Distance to nearest curve point (m). */
  dist: number;
  /** Road's Y at the nearest curve point (m). */
  roadY: number;
}

export function sampleTerrain(x: number, z: number, track: TrackPath): TerrainSample {
  // Nearest curve point — gives us the road's local Y.
  const nearest = track.spatial.nearest(x, z, NEAREST_ROAD);
  const roadY = nearest.y;
  const dist = Math.sqrt(nearest.distanceSq);

  const noise = Math.sin(x*.018)*1.4+Math.cos(z*.014)*1.6+Math.sin((x+z)*.005)*3.2;
  const y=worldConformedHeight(x,z,roadY+noise,roadY,dist,getLakes(),getRavines());

  return { y, dist, roadY };
}

/** Convenience scalar accessor. */
export function terrainY(x: number, z: number, track: TrackPath): number {
  return sampleTerrain(x, z, track).y;
}
