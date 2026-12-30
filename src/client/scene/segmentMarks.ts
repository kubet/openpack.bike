// Where a timed segment is painted on the road: its kind's word and a line across the asphalt where
// it starts, a chequered line in its colour where it ends; a climb's hairpins numbered down to its
// top (the last one 1), as the great climbs number theirs. (The distance to a climb's top is the
// grade card's, GradeProfile.tsx: painted far up the road it was too small to read.) None within MARK_GAP of the route's own line
// (its chequers already mark it) or of another mark: the first along the road wins.
import type { TrackSegment } from "@shared/mapFormat";

/** Metres between two marks, or a mark and the route's line, at the least. */
export const MARK_GAP = 40;
export interface SegmentMark { s: number; kind: string; role: "start" | "end" | "hairpin"; label: string }

export function segmentMarks(route: { length: number; closed: boolean; segments?: readonly TrackSegment[]; hairpins?: readonly number[] }): SegmentMark[] {
  const { length, closed } = route, line = closed ? [0] : [0, length];
  const gap = (a: number, b: number) => { const d = Math.abs(a - b); return closed ? Math.min(d, length - d) : d; };
  const marks: SegmentMark[] = [];
  for (const seg of route.segments ?? []) {
    const kind = seg.kind ?? "segment";
    marks.push({ s: seg.startS, kind, role: "start", label: kind.toUpperCase() }, { s: seg.endS, kind, role: "end", label: "" });
    if (kind === "kom") {
      const pins = (route.hairpins ?? []).filter(s => s > seg.startS && s < seg.endS);
      pins.forEach((s, i) => marks.push({ s, kind: "hairpin", role: "hairpin", label: String(pins.length - i) }));
    }
  }
  const kept: SegmentMark[] = [];
  for (const mark of marks.sort((a, b) => a.s - b.s)) {
    if (!(mark.s >= 0 && mark.s <= length) || line.some(s => gap(s, mark.s) < MARK_GAP)) continue;
    if (kept.every(k => gap(k.s, mark.s) >= MARK_GAP)) kept.push(mark);
  }
  return kept;
}
