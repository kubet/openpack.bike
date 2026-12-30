import type { TrackPath } from "../track";
import { makeNearestRoadPoint } from "@shared/PolylineIndex";

const NEAREST = makeNearestRoadPoint();

export const ROAD_PROP_CLEARANCE = 10;
export const ROAD_SIGN_CLEARANCE = 7.2;
export const ROAD_TREE_CLEARANCE = 14;
export const ROAD_LARGE_PROP_CLEARANCE = 24;

export function isRoadClear(x: number, z: number, track: TrackPath, clearance: number): boolean {
  return track.spatial.nearest(x, z, NEAREST, clearance).distanceSq >= clearance * clearance;
}
