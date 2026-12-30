// Where each of a route's set pieces stands (map meta `pieces`), and the ground it keeps clear of
// trees, rocks and roadside posts: one answer for SetPieces, the terrain's scatter (ChunkedTerrain)
// and the road's edge props, so nothing grows through a lighthouse or stands in a gate's tower.
import * as THREE from "three";
import type { SetPiece, SetPieceKind } from "@shared/mapFormat";
import type { TrackPath } from "../track";
import { RIDE_THROUGH } from "./setPieceGeometry";
import { SCATTER_STRIDE } from "../../terrain/scatter/worldScatter";
import { isRoadClear } from "./roadClearance";

/** A piece beside the road keeps its ground this far clear of any road (m), pushed out sideways in
 *  PUSH_M steps up to PUSH_MAX m further: a leg that curves, another pass of the road. */
const ROAD_MARGIN = 3, PUSH_M = 2, PUSH_MAX = 80;
/** The approach to a station is read this far back along the road (m). */
const APPROACH_M = 40;

export interface PieceSpot {
  piece: SetPiece; index: number;
  /** Its origin: on the road's line (over it) or `off` out to its side; the road's height there. */
  x: number; z: number; roadY: number;
  /** Its turn about y: +z along the road; one beside it faces the road with its front (−x). */
  yaw: number; over: boolean; width: number;
  /** Circles kept clear around it (world x, z, radius m). */
  clearings: { x: number; z: number; r: number }[];
}

/** Each kind's clearings in its own frame (x across, z along the road), for a road `width` wide. */
function localClearings(kind: SetPieceKind, width: number): { x: number; z: number; r: number }[] {
  switch (kind) {
    case "observatory": return [{ x: 1, z: 0, r: 13 }];
    case "lighthouse": return [{ x: 3, z: 1, r: 11 }];
    case "watchtower": return [{ x: 0, z: 0, r: 7 }];
    case "turbines": return [-70, 0, 70].map(z => ({ x: 0, z, r: 7 }));
    case "gate": return [{ x: 0, z: 0, r: width / 2 + 8 }];
    case "rockArch": return [{ x: 0, z: 0, r: width / 2 + 10 }];
  }
}

export function setPieceSpots(track: TrackPath, pieces: readonly SetPiece[]): PieceSpot[] {
  const at = new THREE.Vector3(), tangent = new THREE.Vector3();
  return pieces.map((piece, index) => {
    const over = RIDE_THROUGH.has(piece.kind), width = track.halfWidthAt(piece.s) * 2, local = localClearings(piece.kind, width);
    track.positionAt(at, piece.s);
    const roadY = at.y, ahead = !over && piece.ahead ? piece.ahead : 0;
    // Its line: the road's here, or (one placed ahead) the approach's, carried on past the station.
    track.tangentAt(tangent, ahead ? Math.max(0, piece.s - APPROACH_M) : piece.s);
    const h = Math.hypot(tangent.x, tangent.z) || 1, dx = tangent.x / h, dz = tangent.z / h;
    // positionAt's lateral +1 is the road's left: (dz, −dx).
    const baseX = at.x + dx * ahead, baseZ = at.z + dz * ahead;
    let x = at.x, z = at.z;
    if (!over) {
      // Out to its side, and on out until its ground is clear of the road.
      const reach = Math.max(...local.map(c => Math.hypot(c.x, c.z) + c.r)) + width / 2 + ROAD_MARGIN;
      for (let out = piece.off; out <= piece.off + PUSH_MAX; out += PUSH_M) {
        x = baseX + dz * piece.side * out; z = baseZ - dx * piece.side * out;
        if (isRoadClear(x, z, track, reach)) break;
      }
    }
    const along = Math.atan2(dx, dz);
    // Over the road: along it. Beside it: its front (−x) to the road; one ahead faces the rider coming.
    const yaw = over ? along : ahead ? Math.atan2(-dz, dx) : piece.side === 1 ? along : along + Math.PI;
    const cos = Math.cos(yaw), sin = Math.sin(yaw);
    const clearings = local.map(c => ({ x: x + c.x * cos + c.z * sin, z: z - c.x * sin + c.z * cos, r: c.r }));
    return { piece, index, x, z, roadY, yaw, over, width, clearings };
  });
}

/** True where no set piece keeps the ground clear. */
export function clearOfPieces(spots: readonly PieceSpot[], x: number, z: number, margin = 0): boolean {
  for (const s of spots) for (const c of s.clearings) if ((x - c.x) ** 2 + (z - c.z) ** 2 < (c.r + margin) ** 2) return false;
  return true;
}

/** A chunk's scatter without what stands in a set piece's clearing (records x, y, z, … in world metres). */
export function clearPieceScatter(plan: { batches: Partial<Record<string, Float32Array>>; instances: number }, spots: readonly PieceSpot[]): void {
  if (!spots.length) return;
  for (const [kind, records] of Object.entries(plan.batches)) {
    if (!records) continue;
    const kept: number[] = [];
    for (let i = 0; i < records.length; i += SCATTER_STRIDE) if (clearOfPieces(spots, records[i], records[i + 2])) for (let k = 0; k < SCATTER_STRIDE; k++) kept.push(records[i + k]);
    if (kept.length === records.length) continue;
    plan.instances -= (records.length - kept.length) / SCATTER_STRIDE;
    plan.batches[kind] = Float32Array.from(kept);
  }
}

const known = new WeakMap<TrackPath, { pieces: readonly SetPiece[]; spots: PieceSpot[] }>();
/** The spots of `pieces` on `track`, worked out once for each track and list (shared by the
 *  scatter, the roadside props and the pieces themselves). */
export function pieceSpotsOn(track: TrackPath, pieces: readonly SetPiece[] = []): PieceSpot[] {
  const hit = known.get(track);
  if (hit && hit.pieces === pieces) return hit.spots;
  const spots = setPieceSpots(track, pieces);
  known.set(track, { pieces, spots });
  return spots;
}
