// Client-side track sampler. Builds a CatmullRom curve from server-supplied
// control points and exposes lookup-by-arclength so we can place riders along
// it. The curve carries real elevation — y comes from the map.

import * as THREE from "three";
import { ROAD_HALF, TRACK_HALF_WIDTH } from "@shared/track";
import type { TrackControlPoint } from "@shared/mapFormat";
import { PolylineIndex } from "@shared/PolylineIndex";
import { createRouteCurve, curveStations, routeStation } from "@shared/routeCurve";
import { LATERAL_LIMIT, RIDING_LINE, RideSurface, type RideSections } from "@shared/rideSection";
import { VisualProfile } from "./world/visualProfile";
import {SURFACE_JOIN_APPROACH} from "./world/surfaceJoins";

/** Approach slab past each deck end: carries two 8 m terrain cells, including
 * the outside lane on a curved transition, before meeting the graded ground. */
export const DECK_APPROACH = SURFACE_JOIN_APPROACH;
/** Approach slab past each end of the own road's bridge over a ravine or lake (m). */
export const BRIDGE_APPROACH = 16;
/** The gravel verge the own road draws beyond its asphalt on routes without mapped streets (m). */
export const OWN_ROAD_VERGE = 1.3;
/** Surface overlap onto the network at a join (m). */
export const DECK_LAP = .5;

export class TrackPath {
  readonly curve: THREE.CatmullRomCurve3;
  readonly length: number;
  readonly closed: boolean;
  // Server station at each equally arc-spaced point, including the endpoint.
  // Public so Minimap teleport can map a point-array index to its S directly.
  readonly samples: number;
  readonly spatial: PolylineIndex;
  readonly arcAt: Float32Array;
  // Cached world-space points + tangents for fast tube/road geometry building.
  readonly points: THREE.Vector3[];
  /** Half width of the ridden asphalt at each point (real-world routes: the matched street's),
   *  or null for the standard ROAD_HALF everywhere. */
  halfWidths: Float32Array | null = null;
  /** The ridden cross-section at each point (real-world routes: what the ride follows, see
   *  `@shared/rideSection`), or null for the standard road everywhere. */
  sections: RideSections | null = null;
  /** One-network routes (street data version 5): the route world road each point lies on (`w`,
   *  -1 where none), or null. The network draws those roads; the ride draws its own only elsewhere. */
  roads: Int32Array | null = null;
  /** One-network routes: where the ride crosses its bridge decks, exactly (the mapped decks' ends
   *  along the route, `rideDecks`), each pass; `first` on a deck's first pass; the half width and
   *  surface the network draws the deck's road with (the ride draws it so, `halfWidthAt`,
   *  `surfaceAt`). Null otherwise. */
  decks: { start: number; end: number; road: number; first: boolean; half?: number; surface?: RideSurface }[] | null = null;
  /** Real-world routes: the riding line and steering limit at each point (m, left positive; see
   *  `ridingLines`), or null for RIDING_LINE and LATERAL_LIMIT everywhere. */
  ridingLine: Float32Array | null = null;
  lateralLimit: Float32Array | null = null;

  /** The station of each control point on the curve (exact: `curveStations`). */
  readonly controlStations: Float64Array;
  private visual: VisualProfile | null = null;
  private readonly stationSpeed: number;

  constructor(controlPoints: TrackControlPoint[], length: number, closed=true) {
    this.closed=closed;
    this.curve = createRouteCurve(controlPoints,closed);
    // Scaled to the served length (the server measured the same curve).
    const raw = curveStations(this.curve, controlPoints.length, closed), total = this.curve.getLength();
    this.stationSpeed = total / (length || 1);
    this.controlStations = total > 0 ? raw.map(v => v * length / total) : raw;
    this.samples = Math.max(1024, Math.min(16384, Math.ceil(length / 8)));
    this.points = this.curve.getSpacedPoints(this.samples);
    this.arcAt = new Float32Array(this.samples + 1);
    for (let i = 1; i <= this.samples; i++) {
      this.arcAt[i] = i/this.samples*length;
    }
    // Use the server-provided station scale; the shared curve maps it to geometry.
    this.length = length;
    this.spatial = new PolylineIndex(this.points, length);
  }

  /** Called once on real-world routes before geometry/terrain are built. */
  gradeVisually(structures: readonly {start:number;end:number}[] = [],town?:ArrayLike<number>,ground?:(x:number,z:number)=>{y:number;weight:number}) {
    if(this.visual)return;
    this.visual=new VisualProfile(this.points,this.length,this.closed,structures,town,this.roads??undefined,ground);
    for(let i=0;i<this.points.length;i++)this.points[i].y+=this.visual.offset(i/this.samples*this.length);
  }

  /** Apply the visual correction after a direct curve lookup (geometry's fast path). */
  applyVisual(s:number,pos:THREE.Vector3|null,tan?:THREE.Vector3) {
    if(!this.visual)return;
    if(pos)pos.y+=this.visual.offset(s);
    if(tan){
      const a=this.closed?s-1:Math.max(0,s-1),b=this.closed?s+1:Math.min(this.length,s+1);
      tan.y+=(this.visual.offset(b)-this.visual.offset(a))/Math.max(.001,(b-a)*this.stationSpeed);tan.normalize();
    }
  }

  /** A per-point value at station `s`, interpolated. */
  private lerpAt(values: Float32Array, s: number): number {
    const f = this.uAt(Math.max(this.closed ? -Infinity : 0, Math.min(this.closed ? Infinity : this.length, s))) * this.samples, i = Math.min(this.samples - 1, Math.max(0, Math.floor(f)));
    return values[i] + (values[i + 1] - values[i]) * (f - i);
  }

  /** The line a rider keeps to at station `s` (m, left positive): the right lane of the street
   *  it is on, the middle of a cycle track or path. */
  ridingLineAt(s: number): number { return this.ridingLine ? this.lerpAt(this.ridingLine, s) : RIDING_LINE; }
  /** The rider's own line on the ground (the riding line off the route line): x,z pairs every
   *  `step` metres or less along the route. */
  riderLine(step = 2): Float32Array {
    const n = Math.max(2, Math.ceil(this.length / step) + 1), out = new Float32Array(n * 2), p = new THREE.Vector3();
    for (let i = 0; i < n; i++) { const s = i / (n - 1) * this.length; this.positionAt(p, s, this.ridingLineAt(s)); out[i * 2] = p.x; out[i * 2 + 1] = p.z; }
    return out;
  }

  /** How far either side of the route line a rider may steer at station `s` (m). */
  lateralLimitAt(s: number): number { return this.lateralLimit ? this.lerpAt(this.lateralLimit, s) : LATERAL_LIMIT; }

  /** The route world road the ride lies on at station `s` (-1 none, or not a one-network route). */
  roadAt(s: number): number { return this.roads ? this.roads[this.sampleAt(s)] : -1; }

  /** The point nearest station `s` (kinds and edges change there, they do not blend). */
  sampleAt(s: number): number {
    return Math.min(this.samples, Math.max(0, Math.round(this.uAt(Math.max(this.closed ? -Infinity : 0, Math.min(this.closed ? Infinity : this.length, s))) * this.samples)));
  }

  /** The deck and approach slab at station `s` (with DECK_LAP surface overlap: the ride's own road laps
   *  onto the network's there), or null. */
  deckAt(s: number): { start: number; end: number; half?: number; surface?: RideSurface } | null {
    if (!this.decks?.length) return null;
    const t = this.closed ? ((s % this.length) + this.length) % this.length : s;
    for (const d of this.decks) if (t >= d.start - DECK_APPROACH - DECK_LAP && t <= d.end + DECK_APPROACH + DECK_LAP) return d;
    return null;
  }

  /** The ridden surface at station `s` (asphalt where nothing is known). */
  surfaceAt(s: number): RideSurface {
    const deck = this.deckAt(s);
    if (deck?.surface !== undefined) return deck.surface;
    return this.sections ? this.sections.surface[this.sampleAt(s)] as RideSurface : RideSurface.Asphalt;
  }

  /** 1 where the ridden road is a red cycle track at station `s`, else 0. */
  cycleAt(s: number): number { const surface = this.surfaceAt(s); return surface === RideSurface.Cycle || surface === RideSurface.CycleTrack ? 1 : 0; }

  /** Half width of the ridden asphalt at station `s` (m). */
  halfWidthAt(s: number): number {
    const sampled = this.halfWidths ? this.lerpAt(this.halfWidths, s) : ROAD_HALF, deck = this.deckAt(s);
    if (deck?.half === undefined) return sampled;
    // On a deck exactly its road's width; on the lap past its ends no wider than the road it joins.
    const t = this.closed ? ((s % this.length) + this.length) % this.length : s;
    return t >= deck.start && t <= deck.end ? deck.half : Math.min(deck.half, sampled);
  }

  // Convert arc-length `s` (metres, allowed to wrap) into curve param `u` ∈ [0,1].
  uAt(s: number): number {
    return routeStation(s,this.length,this.closed)/(this.length||1);
  }

  // Position along track at arclength s, with optional lateral offset (m).
  positionAt(out: THREE.Vector3, s: number, lateral = 0) {
    const u = this.uAt(s);
    this.curve.getPointAt(u, out);
    this.applyVisual(s,out);
    if (lateral !== 0) {
      const tan = TMP_TAN;
      this.curve.getTangentAt(u, tan);
      // Right-hand normal in XZ plane (y-up).
      const horizontal = Math.hypot(tan.x, tan.z) || 1;
      const nx = tan.z / horizontal;
      const nz = -tan.x / horizontal;
      out.x += nx * lateral;
      out.z += nz * lateral;
    }
    return out;
  }

  tangentAt(out: THREE.Vector3, s: number) {
    this.physicsTangentAt(out,s);
    this.applyVisual(s,null,out);
    return out;
  }

  /** Original elevation for simulation, trainer resistance, HUD grade and climb totals. */
  physicsTangentAt(out: THREE.Vector3, s: number) {
    const u = this.uAt(s);
    this.curve.getTangentAt(u, out);
    return out;
  }

  /** Short visual staging/finish aprons; race stationing still clamps to the GPS endpoints. */
  positionAtExtended(out:THREE.Vector3,s:number,lateral=0){
    this.positionAt(out,s,lateral);
    if(!this.closed && (s<0||s>this.length)){this.tangentAt(TMP_TAN,s);out.addScaledVector(TMP_TAN,s<0?s:s-this.length);}
    return out;
  }
  terrainSupportPoints():THREE.Vector3[]{
    return this.closed?this.points:[this.positionAtExtended(new THREE.Vector3(),-12),...this.points,this.positionAtExtended(new THREE.Vector3(),this.length+6)];
  }

  /**
   * Build a ribbon along the curve.
   *  - `halfWidth`: half the ribbon width (m)
   *  - `lateralOffset`: shift the centerline sideways (m). Positive = right hand of travel.
   *  - `y`: vertical lift above the curve (m). Layered ribbons (shoulder < road < lines)
   *    stack by giving each one a slightly higher `y` to avoid z-fighting.
   *  - `uvRepeatV`: how many texture repeats *along* the ribbon (V axis). U spans -1..1
   *    across the width so a tileable square texture wraps correctly.
   *  - `dashed`: when true, only the first `dashOn` segments of every
   *    `dashEvery`-segment cycle are emitted — produces real rectangular
   *    dashes (used for the centerline). Vertices stay at full width; only
   *    the triangle indices are skipped, so dashes are crisp rectangles
   *    instead of tapered wedges.
   *  - `fadeOuter`: when true, the vertex furthest from the track centreline
   *    gets UV.x = 1, the closer one gets UV.x = 0. Combined with an alpha-
   *    gradient texture (alphaMap), this softly fades the outer edge into
   *    whatever's behind it (grass). Inner edge stays opaque.
   */
  buildRibbon(opts: {
    /** Half width, fixed or by station. */
    halfWidth: number | ((s: number) => number);
    /** Sideways shift of the centre line, fixed or by station. */
    lateralOffset?: number | ((s: number) => number);
    y?: number;
    segs?: number;
    uvRepeatV?: number;
    uvOffsetV?: number;
    dashed?: boolean;
    dashEvery?: number;
    dashOn?: number;
    dashOffset?: number;
    fadeOuter?: boolean;
    start?: number;
    end?: number;
    /** Omit quads for stretches that another pass already draws. */
    skip?: (s0: number, s1: number) => boolean;
  }): THREE.BufferGeometry {
    const segs = opts.segs ?? 480;
    const halfAt = typeof opts.halfWidth === "function" ? opts.halfWidth : (() => opts.halfWidth as number);
    const latAt = typeof opts.lateralOffset === "function" ? opts.lateralOffset : (() => (opts.lateralOffset as number | undefined) ?? 0);
    const half0 = halfAt(opts.start ?? 0), lat0 = latAt(opts.start ?? 0);
    const yLift = opts.y ?? 0.02;
    const repV = opts.uvRepeatV ?? Math.max(1, Math.round(this.length / 4));
    const offsetV = opts.uvOffsetV ?? 0;
    const dashed = !!opts.dashed;
    const dashEvery = opts.dashEvery ?? 3;
    const dashOn = opts.dashOn ?? 1;
    const dashOffset = opts.dashOffset ?? 0;
    const fadeOuter = !!opts.fadeOuter;
    const start = opts.start ?? 0;
    const end = opts.end ?? this.length;
    const spanLen = end - start;

    // For a fadeOuter ribbon we want UV.x = 0 on the vertex closer to the
    // track centreline, UV.x = 1 on the further one — so an alpha-gradient
    // alphaMap fades the outer edge into the grass.
    // Vertex 1 sits at world distance |lat + half| from centreline, vertex 2
    // at |lat - half|. Whichever is smaller is "inner".
    let v1U = 0, v2U = 1;
    if (fadeOuter) {
      const v1Dist = Math.abs(lat0 + half0);
      const v2Dist = Math.abs(lat0 - half0);
      if (v1Dist < v2Dist) { v1U = 0; v2U = 1; } else { v1U = 1; v2U = 0; }
    }

    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const tan = new THREE.Vector3();
    const pos = new THREE.Vector3();
    // Carry last frame's stable perpendicular forward. When the curve has
    // a near-vertical tangent (rare on hand-authored maps, possible on
    // noisy uploaded GPX), the horizontal component of the tangent is
    // dominated by floating-point noise and the per-vertex perpendicular
    // spins wildly between adjacent samples — edge stripes shoot off the
    // road like spider legs. Holding the previous perpendicular when the
    // tangent collapses keeps the ribbon coherent.
    let lastNx = 0;
    let lastNz = 1;
    for (let i = 0; i <= segs; i++) {
      const s = start + (i / segs) * spanLen;
      const u = this.uAt(s);
      this.curve.getPointAt(u, pos);
      this.curve.getTangentAt(u, tan);
      this.applyVisual(s,pos,tan);
      if(!this.closed && (s<0||s>this.length))pos.addScaledVector(tan,s<0?s:s-this.length);
      const tl = Math.hypot(tan.x, tan.z);
      let nx: number;
      let nz: number;
      if (tl > 0.05) {
        nx = tan.z / tl;
        nz = -tan.x / tl;
        lastNx = nx;
        lastNz = nz;
      } else {
        // Tangent has collapsed onto the Y axis — direction is undefined
        // in the horizontal plane. Reuse the most recent stable normal so
        // the ribbon's perpendicular doesn't snap to noise.
        nx = lastNx;
        nz = lastNz;
      }
      // Apply optional lateral shift to the centerline.
      const half = halfAt(s), lat = latAt(s);
      const cx = pos.x + nx * lat;
      const cz = pos.z + nz * lat;
      positions.push(cx + nx * half, pos.y + yLift, cz + nz * half);
      positions.push(cx - nx * half, pos.y + yLift, cz - nz * half);
      uvs.push(v1U, offsetV + (i / segs) * repV);
      uvs.push(v2U, offsetV + (i / segs) * repV);
    }
    // Corners tighter than the offset fold the inner edge back on itself (a flap of asphalt or
    // paint sticking out of the turn); cut those loops at their crossing.
    unfoldOffsetLine(positions, 6, 0, segs + 1);
    unfoldOffsetLine(positions, 6, 3, segs + 1);
    for (let i = 0; i < segs; i++) {
      // Dashed ribbons: emit triangles only for the "on" segments at the
      // start of each dashEvery-segment cycle.
      if (dashed && (i + dashOffset) % dashEvery >= dashOn) continue;
      if (opts.skip?.(start + (i / segs) * spanLen, start + ((i + 1) / segs) * spanLen)) continue;
      // a = left[i], b = right[i], c = left[i+1], d = right[i+1]
      // Winding (a, b, c) and (b, d, c) — CCW from above, so front face = +Y.
      const a = i * 2,
        b = a + 1,
        c = a + 2,
        d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
    // Loop weld: when this ribbon spans a full lap, snap the last vertex
    // pair onto the first so the seam is bit-exact. CatmullRom is periodic
    // but sub-mm drift between uAt(0) and uAt(length) leaves a sliver of
    // terrain visible at the finish line otherwise.
    if (this.closed && start === 0 && end === this.length) {
      const base = segs * 2 * 3;
      for (let k = 0; k < 6; k++) positions[base + k] = positions[k];
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geom.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geom.setIndex(indices);
    geom.computeVertexNormals();
    return geom;
  }

  // Backwards-compat helper used by older code paths.
  buildRoadGeometry(): THREE.BufferGeometry {
    return this.buildRibbon({ halfWidth: TRACK_HALF_WIDTH, y: 0.02 });
  }
}

const TMP_TAN = new THREE.Vector3();

/** Samples an offset line may fold back over at one corner. */
const FOLD_WINDOW = 48;
/**
 * An offset of a curve folds back on itself where the curve turns tighter than the offset (the
 * inner edge of a sharp corner). Every loop found within FOLD_WINDOW samples is cut at its
 * crossing: the vertices on the loop move onto the crossing point, so the line keeps its vertex
 * count (ribbons pair it with the other edge) and the loop collapses to nothing.
 * `positions` holds `count` points starting at `offset`, `stride` floats apart (x, y, z).
 */
export function unfoldOffsetLine(positions: number[] | Float32Array, stride: number, offset: number, count: number): number {
  const X = (i: number) => positions[offset + i * stride], Z = (i: number) => positions[offset + i * stride + 2];
  let loops = 0;
  for (let i = 0; i + 1 < count; i++) {
    const ax = X(i), az = Z(i), bx = X(i + 1), bz = Z(i + 1), dx = bx - ax, dz = bz - az;
    for (let j = Math.min(count - 2, i + FOLD_WINDOW); j >= i + 2; j--) {
      const cx = X(j), cz = Z(j), ex = X(j + 1) - cx, ez = Z(j + 1) - cz, den = dx * ez - dz * ex;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((cx - ax) * ez - (cz - az) * ex) / den, u = ((cx - ax) * dz - (cz - az) * dx) / den;
      if (t < 0 || t > 1 || u < 0 || u > 1) continue;
      // Crossing found: the loop runs from i+1 to j. Its vertices move onto the crossing, keeping
      // their own heights interpolated along the chord.
      const px = ax + dx * t, pz = az + dz * t;
      for (let k = i + 1; k <= j; k++) { positions[offset + k * stride] = px; positions[offset + k * stride + 2] = pz; }
      loops++; i = j - 1; break;
    }
  }
  return loops;
}
