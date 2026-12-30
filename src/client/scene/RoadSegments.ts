// Road surface segment computation.
// Walks the track in 2 m steps, assigns each sample a surface type based on
// bridges, water proximity, and biome, then merges contiguous same-surface
// samples into a small list of {start, end, surface} segments consumed by
// Road.tsx. All segments share the same halfwidth (ROAD_HALF, in
// @shared/track) — varying widths read as fake merge lanes.

import * as THREE from "three";
import type { TrackPath } from "../track";
import { getLakes, getRavines } from "../mapClient";
import { getBridgeSpans } from "./bridgeProfile";

export type RoadSurface =
  | "tarmac"
  | "dirt"
  | "cobble"
  | "mud"
  | "sand"
  | "paver"
  | "gravel";

export interface RoadSegment {
  start: number;
  end: number;
  surface: RoadSurface;
}

/** How a route's road is surfaced. The patches below (gravel, sand, dirt every so many metres) are
 *  decoration the ride's physics knows nothing of (its rolling resistance is the route's own data,
 *  routeRollings): a hand-made catalog route or an imported one is drawn as the tarmac it is ridden
 *  on. (Summit Road began on a 30 m "gravel" patch of giant cobbles, cut off square at the line.) */
export function surfaceModeOf(meta: { imported?: unknown; profile?: string }): "mixed" | "tarmac" {
  return meta.imported || meta.profile === "authored" ? "tarmac" : "mixed";
}

const STEP_M = 2;
const LAKE_MARGIN = 20;
const MIN_SEGMENT_LEN = 6;

export function computeRoadSegments(
  track: TrackPath,
  worldName: string | undefined,
  biome: string | undefined,
  surfaceMode:"mixed"|"tarmac"="mixed",
): RoadSegment[] {
  if(surfaceMode==="tarmac")return [{start:0,end:track.length,surface:"tarmac"}];
  const lakes = getLakes();
  const ravines = getRavines();
  const tmp = new THREE.Vector3();
  const len = track.length;
  const bridgeSpans = collectAllBridgeSpans(track, lakes, ravines);

  const surfaces: RoadSurface[] = [];
  for (let s = 0; s < len; s += STEP_M) {
    track.positionAt(tmp, s);
    surfaces.push(classifySurface(s, tmp, bridgeSpans, lakes, worldName, biome));
  }

  if (surfaces.length === 0) return [];

  const segments: RoadSegment[] = [];
  let curStart = 0;
  let curSurface = surfaces[0];
  for (let i = 1; i < surfaces.length; i++) {
    if (surfaces[i] === curSurface) continue;
    segments.push({ start: curStart, end: i * STEP_M, surface: curSurface });
    curStart = i * STEP_M;
    curSurface = surfaces[i];
  }
  segments.push({ start: curStart, end: len, surface: curSurface });

  // Merge segments shorter than MIN_SEGMENT_LEN into the previous one.
  const merged: RoadSegment[] = [];
  for (const seg of segments) {
    if (seg.end - seg.start < MIN_SEGMENT_LEN && merged.length > 0) {
      merged[merged.length - 1].end = seg.end;
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

function classifySurface(
  s: number,
  pos: THREE.Vector3,
  bridgeSpans: SpanRange[],
  lakes: ReturnType<typeof getLakes>,
  worldName: string | undefined,
  biome: string | undefined,
): RoadSurface {
  if (bridgeSpans.some((sp) => s >= sp.start && s <= sp.end)) return "tarmac";

  for (const lake of lakes) {
    const dx = pos.x - lake.x;
    const dz = pos.z - lake.z;
    const d = Math.hypot(dx, dz);
    if (d < lake.radius + LAKE_MARGIN && d > lake.radius - 8) return "mud";
  }

  if (worldName === "desert" || worldName === "sunset_dunes" || biome === "desert") {
    const isTarmac = Math.floor(s / 200) % 5 !== 2;
    if (isTarmac) return "tarmac";
    return pos.y < 25 ? "sand" : "dirt";
  }

  if (biome === "coastal") {
    for (const lake of lakes) {
      if (Math.hypot(pos.x - lake.x, pos.z - lake.z) < lake.radius + 35) return "sand";
    }
    return "tarmac";
  }

  if (biome === "alpine") {
    return Math.floor(s / 30) % 12 === 0 ? "gravel" : "tarmac";
  }

  return Math.floor(s / 30) % 20 === 10 ? "dirt" : "tarmac";
}

interface SpanRange {
  start: number;
  end: number;
}

export function collectAllBridgeSpans(
  track: TrackPath,
  lakes: ReturnType<typeof getLakes>,
  ravines: ReturnType<typeof getRavines>,
): SpanRange[] {
  const spans=getBridgeSpans(track,lakes,ravines);
  return spans.flatMap(span=>span.end>track.length?[{start:span.start,end:track.length},{start:0,end:span.end-track.length}]:[span]);
}
