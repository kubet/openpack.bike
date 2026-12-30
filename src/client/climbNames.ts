// An imported route's climbs are named on the server in km ("HC climb · 13.6 km at 7.8%"): read in
// the rider's units as the route loads.
import type { TrackSegment } from "@shared/mapFormat";
import { fmtDistance, type Units } from "./units";

const GENERATED = /^(.+) · [\d.]+ (?:km|mi) at ([\d.]+)%$/;

export function climbNamesIn(segments: TrackSegment[], units: Units): TrackSegment[] {
  return segments.map(s => {
    const m = s.id.startsWith("climb-") ? GENERATED.exec(s.name) : null;
    return m ? { ...s, name: `${m[1]} · ${fmtDistance(s.endS - s.startS, units, 1)} at ${m[2]}%` } : s;
  });
}
