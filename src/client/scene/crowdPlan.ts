// Fans at the top of a climb and on a sprint's last metres, as on race day: both sides of the
// road, thin where the effort starts to hurt and packed at the line, looking down the road for the
// riders coming up it; some with their arms up, hopping. Where each stands, in the road's own frame
// (station and offset from the centre line); Crowds.tsx draws them. Deterministic per segment.
import type { TrackSegment } from "@shared/mapFormat";

/** How far before a segment's end the fans begin (m): a climb's top, a sprint's finish. */
export const CROWD_M: Record<string, number> = { kom: 320, sprint: 120 };
/** Spacing between fans on each side (m): where they begin, and at the line. */
const SPACING: Record<string, [number, number]> = { kom: [9, 1.3], sprint: [5, 1.6] };
/** Fans stand past the asphalt's edge (and its gravel verge), up to DEPTH deeper (m). */
const OFF_EDGE = 1.6, DEPTH = 2.4;
/** Share of fans with their arms up, and so hopping. */
const ARMS_UP = .4;

export interface Fan {
  s: number;
  /** Offset from the centre line (m, + right of the direction of travel). */
  lateral: number;
  /** Facing: a turn about the vertical from the direction of travel toward the + offset side (rad);
   *  π looks back down the road. */
  face: number;
  armsUp: boolean;
  /** Indices into the palettes; height scale; hop phase (rad). */
  shirt: number; legs: number; skin: number;
  scale: number; phase: number;
}

export interface CrowdRoad {
  length: number;
  closed: boolean;
  halfWidthAt(s: number): number;
  /** On a bridge deck here: no one stands there. */
  onDeck?(s: number): boolean;
}

export function crowdPlan(road: CrowdRoad, segments: readonly TrackSegment[] | undefined, palettes: { shirts: number; legs: number; skins: number }): Fan[][] {
  const crowds: Fan[][] = [];
  for (const seg of segments ?? []) {
    const reach = CROWD_M[seg.kind ?? ""], spacing = SPACING[seg.kind ?? ""];
    if (!reach || !spacing) continue;
    const span = Math.min(reach, (seg.endS - seg.startS) * .6), rand = mulberry32(hash(seg.id));
    const fans: Fan[] = [];
    for (const side of [-1, 1]) {
      // Spacing narrows toward the line: walk back from it.
      for (let back = rand() * spacing[1]; back < span; ) {
        const s = seg.endS - back, t = back / span;
        const station = road.closed ? ((s % road.length) + road.length) % road.length : s;
        back += spacing[1] + (spacing[0] - spacing[1]) * t * t * (.7 + rand() * .6);
        if (station < 0 || station > road.length || road.onDeck?.(station)) continue;
        // Mostly looking down the road for the riders, turned in toward it.
        const face = Math.PI + side * (.5 + rand() * .7);
        fans.push({
          s: station, lateral: side * (road.halfWidthAt(station) + OFF_EDGE + rand() * DEPTH), face, armsUp: rand() < ARMS_UP,
          shirt: Math.floor(rand() * palettes.shirts), legs: Math.floor(rand() * palettes.legs), skin: Math.floor(rand() * palettes.skins),
          scale: .92 + rand() * .16, phase: rand() * Math.PI * 2,
        });
      }
    }
    if (fans.length) crowds.push(fans);
  }
  return crowds;
}

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function mulberry32(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
