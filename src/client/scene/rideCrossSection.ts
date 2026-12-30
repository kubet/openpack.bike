// The ride's own road on real-world routes, built as the way it follows (`@shared/rideSection`).
// On one-network routes the network draws the roads the ride lies on (`TrackPath.roads`); this is
// drawn only where it has none (`networkStretches`): ridden bridge decks (with Bridge.tsx), tunnels,
// stretches without street data, and routes prepared before the one network. It is:
// - the surface ribbon: street asphalt, a red cycle track, slab paving or gravel, drawn with the
//   painted network's own tints so a side street and the ride are one surface;
// - its edges as real geometry: in town a raised kerb (face and stone) and a sidewalk of the
//   street's class, with rounded kerb corners where a street joins; a kerb alone beside a median
//   or the water; a flush stone edge along paths; a soft gravel verge in the country;
// - junction aprons: where a street joins or another pass crosses, the ride's surface runs on
//   down to the painted side street (it lies on the ground, a little below the ribbon), so the
//   mouth is one surface with no step, gap or overlap;
// - the markings of its class.
// Seam rule with the painted network: the ride owns the junction interior along its length; a
// mapped street is painted up to the ride's centre line (under the ribbon) and its kerb and
// sidewalk begin where the ride's corner ends (on the street's edge, SIDEWALK_BY_KIND of the
// ride's street out from the ride's kerb).
import * as THREE from "three";
import { DECK_APPROACH, DECK_LAP, unfoldOffsetLine, type TrackPath } from "../track";
import type {SurfaceJoin} from "../world/surfaceJoins";
import {ROAD_SURFACE_LIFT} from "@shared/roadProfile";
import { roadConformedHeight } from "@shared/roadProfile";
import { BIKE_SYMBOL, cycleSplit, KERB_BAND, KERB_CORNER, KERB_STONE, RIDE_KERB, RideEdge, RideSurface, sideIndex } from "@shared/rideSection";
import { RoadKind, type RouteWorld } from "@shared/routeWorld";
import { SegmentGrid, SURFACE_TINT } from "../world/worldField";
import { AreaCells } from "../world/rideContext";
import { BRIDGE_PROFILE, bridgeWeightAt, deckShoulder } from "./bridgeProfile";
import { roadRibbonSections, type RibbonSection } from "./roadGeometry";
import type { RouteOverlap } from "./routeOverlap";

/** Soft verge on country roads: gravel to VERGE_GRAVEL m, then down to the ground by VERGE (m). */
const VERGE_GRAVEL = .45, VERGE = .9;
/** Flush edge of paths: kerb stone level with the path, then a short fall to the ground (m). */
const FLUSH_FALL = .35;
/** Apron beyond the ride's kerb line where a street joins without kerb corners (m). */
const APRON = 1.2;
/** Longest tangent of a kerb corner along the ride (m): very acute side streets get a tighter one. */
const CORNER_TANGENT = 6;
/** Farthest offset line from the centre (m): the widest ribbon, sidewalk and verge. */
const FOLD_REACH = 10;
/** A crossing way running this parallel to the ride is alongside it, not a side street. */
const ACROSS_MIN = .35;
/** How far out a parallel carriageway makes the ride's side a median (kerb, no sidewalk) (m). */
const MEDIAN_REACH = 12;

const linear = (hex: number) => new THREE.Color().setHex(hex, THREE.SRGBColorSpace);
/** Edge colours (linear). Kerb stone as the painted kerbs, slabs as the painted paving. */
const KERB_TOP = new THREE.Color(.86, .85, .82), KERB_FACE = KERB_TOP.clone().multiplyScalar(.74);
const SLAB = new THREE.Color(...SURFACE_TINT.paving), SLAB_BAND = SLAB.clone().multiplyScalar(.88), SLAB_EDGE = SLAB.clone().multiplyScalar(.82);
const GRAVEL = linear(0x8e8676), DIRT = new THREE.Color(...SURFACE_TINT.dirt), CONCRETE = linear(0x858b87);

/** Per-station frame of one ribbon section: centre point and horizontal left normal, exactly as
 *  `TrackPath.buildRibbon` computes them (so every layer shares the ribbon's edges). */
export interface Frames { n: number; s: Float64Array; x: Float32Array; y: Float32Array; z: Float32Array; nx: Float32Array; nz: Float32Array }
export function sectionFrames(track: TrackPath, section: RibbonSection): Frames {
  const n = section.segments + 1, f: Frames = { n, s: new Float64Array(n), x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n), nx: new Float32Array(n), nz: new Float32Array(n) };
  const pos = new THREE.Vector3(), tan = new THREE.Vector3(), span = section.end - section.start;
  let lastNx = 0, lastNz = 1;
  for (let i = 0; i < n; i++) {
    const s = section.start + (i / section.segments) * span;
    curveAt(track, s, pos, tan);
    if (!track.closed && (s < 0 || s > track.length)) pos.addScaledVector(tan, s < 0 ? s : s - track.length);
    const tl = Math.hypot(tan.x, tan.z);
    if (tl > .05) { lastNx = tan.z / tl; lastNz = -tan.x / tl; }
    f.s[i] = s; f.x[i] = pos.x; f.y[i] = pos.y; f.z[i] = pos.z; f.nx[i] = lastNx; f.nz[i] = lastNz;
  }
  return f;
}

/** Stations per 2 m grid step by the turn there: a 2 m step turns an inner edge 15° at a time round
 *  a 7 m corner, which reads as a kink, so the steps of tight corners (and the steps either side)
 *  are split in 4 or 2; the grid's own stations are kept, so sections and dashes still line up. */
const FINE_RADIUS = [[12, 4], [30, 2]] as const;
/** The stations of a section extended by `ext` grid steps either side, split on tight corners and
 *  at `cuts` (stations where the ride's own road starts or stops): frames, the grid step each
 *  station belongs to (`grid`, from 0), and the core's first and last station (`c0`, `c1`: the
 *  section itself). */
function sectionStations(track: TrackPath, section: RibbonSection, ext: number, cuts: readonly number[] = []): { f: Frames; grid: Int32Array; c0: number; c1: number } {
  const step = (section.end - section.start) / section.segments, wide = { start: section.start - ext * step, end: section.end + ext * step, segments: section.segments + 2 * ext, firstSegment: section.firstSegment - ext };
  const coarse = sectionFrames(track, wide), m = coarse.n;
  const split = new Uint8Array(m).fill(1);
  for (let i = 0; i + 1 < m; i++) {
    const turn = Math.abs(coarse.nx[i] * coarse.nz[i + 1] - coarse.nz[i] * coarse.nx[i + 1]), radius = turn > 1e-6 ? step / turn : Infinity;
    for (const [r, sub] of FINE_RADIUS) if (radius < r) { for (const j of [i - 1, i, i + 1]) if (j >= 0 && j + 1 < m) split[j] = Math.max(split[j], sub); break; }
  }
  // Cuts inside the extended range (a loop's cuts also one lap on, for sections past its seam).
  const within = (c: number) => Number.isFinite(c) && c > wide.start && c < wide.end;
  const extra = [...cuts.filter(within), ...(track.closed ? cuts.map(c => c + track.length).filter(within) : [])].sort((a, b) => a - b);
  if (split.every(v => v === 1) && !extra.length) return { f: coarse, grid: Int32Array.from({ length: m }, (_, i) => i), c0: ext, c1: ext + section.segments };
  const stations: number[] = [], grid: number[] = [];
  let c0 = 0, c1 = 0, e = 0;
  for (let i = 0; i < m; i++) {
    if (i === ext) c0 = stations.length;
    if (i === ext + section.segments) c1 = stations.length;
    stations.push(coarse.s[i]); grid.push(i);
    if (i + 1 >= m) continue;
    const inner: number[] = [];
    for (let k = 1; k < split[i]; k++) inner.push(coarse.s[i] + (coarse.s[i + 1] - coarse.s[i]) * k / split[i]);
    while (e < extra.length && extra[e] <= coarse.s[i]) e++;
    for (; e < extra.length && extra[e] < coarse.s[i + 1]; e++) inner.push(extra[e]);
    inner.sort((a, b) => a - b);
    for (const st of inner) if (st - stations[stations.length - 1] > 1e-3 && coarse.s[i + 1] - st > 1e-3) { stations.push(st); grid.push(i); }
  }
  return { f: framesAt(track, stations), grid: Int32Array.from(grid), c0, c1 };
}
/** Frames at a list of stations (`sectionFrames` for any spacing). */
function framesAt(track: TrackPath, stations: number[]): Frames {
  const n = stations.length, f: Frames = { n, s: Float64Array.from(stations), x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n), nx: new Float32Array(n), nz: new Float32Array(n) };
  const pos = new THREE.Vector3(), tan = new THREE.Vector3();
  let lastNx = 0, lastNz = 1;
  for (let i = 0; i < n; i++) {
    const s = stations[i];
    curveAt(track, s, pos, tan);
    if (!track.closed && (s < 0 || s > track.length)) pos.addScaledVector(tan, s < 0 ? s : s - track.length);
    const tl = Math.hypot(tan.x, tan.z);
    if (tl > .05) { lastNx = tan.z / tl; lastNz = -tan.x / tl; }
    f.x[i] = pos.x; f.y[i] = pos.y; f.z[i] = pos.z; f.nx[i] = lastNx; f.nz[i] = lastNz;
  }
  return f;
}

/** A point `lateral` metres left of the centre line at station `s` (`TrackPath.positionAt`, with
 *  the open route's straight aprons beyond its ends), and the horizontal left normal there. */
function frameAt(track: TrackPath, s: number, out: { x: number; y: number; z: number; nx: number; nz: number }) {
  curveAt(track, s, P, T);
  if (!track.closed && (s < 0 || s > track.length)) P.addScaledVector(T, s < 0 ? s : s - track.length);
  const tl = Math.hypot(T.x, T.z) || 1;
  out.x = P.x; out.y = P.y; out.z = P.z; out.nx = T.z / tl; out.nz = -T.x / tl;
  return out;
}
const P = new THREE.Vector3(), T = new THREE.Vector3(), A = new THREE.Vector3(), B = new THREE.Vector3();
/** The curve's point and unit tangent at station `s`: `getPointAt` and `getTangentAt` computed
 *  exactly as three.js does, with one arc-length lookup and no allocations (a route builds
 *  hundreds of thousands of them). */
function curveAt(track: TrackPath, s: number, pos: THREE.Vector3, tan: THREE.Vector3) {
  const curve = track.curve, t = curve.getUtoTmapping(track.uAt(s), undefined as unknown as number);
  curve.getPoint(t, pos);
  curve.getPoint(Math.max(0, t - 1e-4), A); curve.getPoint(Math.min(1, t + 1e-4), B);
  tan.copy(B).sub(A).normalize();
  track.applyVisual(s,pos,tan);
}

/** Whether an offset line up to `reach` metres from the centre can fold over stations [a, b] of
 *  `f`: only where the road turns tighter than that radius; elsewhere unfolding is skipped. */
function mayFold(f: Frames, reach: number): boolean {
  for (let i = 1; i < f.n; i++) {
    const turn = Math.abs(f.nx[i - 1] * f.nz[i] - f.nz[i - 1] * f.nx[i]), step = Math.hypot(f.x[i] - f.x[i - 1], f.z[i] - f.z[i - 1]);
    if (turn > 1e-6 && step / turn < reach + 1) return true;
  }
  return false;
}

/** Indexed triangles with per-vertex position, normal, colour (RGB, or the four surface weights)
 *  and ride coordinates: across and along (m) and a paving pattern (0 none, 1 slabs, 2 kerb
 *  blocks), which the materials draw aligned to the road. */
class Builder {
  pos: number[] = []; nor: number[] = []; col: number[] = []; ride: number[] = []; idx: number[] = [];
  constructor(readonly colorSize: 3 | 4) {}
  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, color: ArrayLike<number>, across: number, along: number, pattern = 0): number {
    this.pos.push(x, y, z); this.nor.push(nx, ny, nz);
    for (let k = 0; k < this.colorSize; k++) this.col.push(color[k]);
    this.ride.push(across, along, pattern);
    return this.pos.length / 3 - 1;
  }
  /** A triangle facing (nx, ny, nz), whatever order its corners come in. */
  tri(a: number, b: number, c: number, nx: number, ny: number, nz: number) {
    const p = this.pos, ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2], vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    if (cx * nx + cy * ny + cz * nz >= 0) this.idx.push(a, b, c); else this.idx.push(a, c, b);
  }
  quad(a: number, b: number, c: number, d: number, nx: number, ny: number, nz: number) { this.tri(a, b, c, nx, ny, nz); this.tri(a, c, d, nx, ny, nz); }
  geometry(colorName: string): THREE.BufferGeometry | null {
    if (!this.idx.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute(colorName, new THREE.Float32BufferAttribute(this.col, this.colorSize));
    g.setAttribute("ride", new THREE.Float32BufferAttribute(this.ride, 3));
    g.setIndex(this.idx);
    g.computeBoundingBox(); g.computeBoundingSphere();
    return g;
  }
}

/** Surface weights (asphalt, cycle, paving, gravel) of one surface. The footpath beside a cycle
 *  track has none: its vertices carry the FOOTPATH pattern (light grey asphalt, see rideMaterials). */
/** Surface weights (asphalt, cycle track, paving, gravel) by RideSurface: a footpath is none of
 *  them, its own tint by pattern (FOOTPATH); a network cycle track is the red track alone. */
const FOOTPATH_WEIGHTS = [0, 0, 0, 0], FOOTPATH = 4;
const WEIGHTS: readonly (readonly number[])[] = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1], FOOTPATH_WEIGHTS, [0, 1, 0, 0]];

/** Mapped ways that interrupt the ride's edges: carriageways on the ground (their kind and
 *  direction), and mapped water. */
export interface RideNetwork { grid: SegmentGrid; kind: Int8Array; water: AreaCells }
const networkCache = new WeakMap<RouteWorld, RideNetwork>();
export function rideNetwork(world: RouteWorld, boxes?: readonly { minX: number; minZ: number; maxX: number; maxZ: number }[]): RideNetwork {
  const cached = boxes ? undefined : networkCache.get(world);
  if (cached) return cached;
  // Small cells: the ride's queries reach a few metres, and a town's 40 m cells hold hundreds of segments.
  const grid = new SegmentGrid(10), kinds: number[] = [];
  // Only near `boxes` (the stretches the ride draws itself), when given.
  const outside = (ax: number, az: number, bx: number, bz: number) => !!boxes && !boxes.some(box => Math.max(ax, bx) >= box.minX && Math.min(ax, bx) <= box.maxX && Math.max(az, bz) >= box.minZ && Math.min(az, bz) <= box.maxZ);
  for (const road of world.roads) {
    // (The ride's own roads are no crossing of it.)
    if (road.bridge || road.ride || road.dup || road.kind >= RoadKind.Path) continue;
    for (let i = 2; i < road.pts.length; i += 2) { if (outside(road.pts[i - 2], road.pts[i - 1], road.pts[i], road.pts[i + 1])) continue; grid.add(road.pts[i - 2], road.pts[i - 1], 0, road.pts[i], road.pts[i + 1], 0, road.width / 2, kinds.length); kinds.push(road.kind); }
  }
  const network = { grid, kind: Int8Array.from(kinds), water: new AreaCells(world.water) };
  if (!boxes) networkCache.set(world, network);
  return network;
}

/** What one side of the ribbon does at a station. */
const enum Side { None, Kerb, Verge, Flush, Bridge, Mouth }
interface Crossing { ux: number; uz: number; surface: RideSurface; corners: boolean }

export interface RideSectionGeometry { surface: THREE.BufferGeometry | null; edges: THREE.BufferGeometry | null }

/** The ride's own road laps this far onto the network's road where they join (m): the painted
 *  road darkens a band inside its edge, round its end too, which showed as a line across the join. */
const JOIN_LAP = DECK_LAP;

/**
 * Station spans where the network draws the road the ride lies on (one-network routes): every
 * point with a road (`TrackPath.roads`) outside the ride's own stretches. The ride draws its own
 * road on the first pass over each of its decks (`TrackPath.decks`, exact), and where a point
 * has no road (a tunnel), from the end of the road before to the start of the one after.
 */
export function networkStretches(track: TrackPath, world: RouteWorld | null, tunnels:readonly {start:number;end:number}[]=[]): { start: number; end: number }[] {
  const roads = track.roads;
  if (!roads || !world) return [];
  const n = roads.length, step = track.length / track.samples, p = new THREE.Vector3();
  /** The exact station of road r's end between samples a and b (or their middle). */
  const edge = (r: number, a: number, b: number) => {
    const pts = world.roads[r].pts, ends = [[pts[0], pts[1]], [pts[pts.length - 2], pts[pts.length - 1]]];
    const s0 = Math.min(a, b) * step, s1 = Math.max(a, b) * step;
    let best = (s0 + s1) / 2, bestD = 3;
    for (let s = s0 - step; s <= s1 + step; s += .25) {
      if (!track.closed && (s < 0 || s > track.length)) continue;
      track.positionAt(p, s);
      for (const [x, z] of ends) { const d = Math.hypot(p.x - x, p.z - z); if (d < bestD) { bestD = d; best = s; } }
    }
    return best;
  };
  // The ride's own stretches: roadless runs, then its decks' first passes.
  const own: { start: number; end: number }[] = [];
  // Structure flags are sampled along the route; a short tunnel may fall between samples that
  // both name an approach road. Its floor still spans the opening, with a short lap at each end.
  for(const t of tunnels)own.push({start:t.start-DECK_APPROACH,end:t.end+DECK_APPROACH});
  for (let k = 0; k < n;) {
    if (roads[k] >= 0) { k++; continue; }
    let e = k; while (e + 1 < n && roads[e + 1] < 0) e++;
    own.push({ start: k > 0 ? edge(roads[k - 1], k - 1, k) : track.closed ? 0 : -Infinity, end: e + 1 < n ? edge(roads[e + 1], e, e + 1) : track.closed ? track.length : Infinity });
    k = e + 1;
  }
  for (const d of track.decks ?? []) if (d.first) own.push({ start: d.start - DECK_APPROACH, end: d.end + DECK_APPROACH });
  own.sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  // (A deck mapped in pieces leaves hairline gaps between them: one stretch.)
  for (const o of own) { const last = merged.at(-1); if (last && o.start <= last.end + .5) last.end = Math.max(last.end, o.end); else merged.push({ ...o }); }
  // Everything else is the network's, less JOIN_LAP at each join: the ride's road runs that far
  // onto the network's, over the shaded band the painted road has round its end.
  const lo = track.closed ? 0 : -Infinity, hi = track.closed ? track.length : Infinity, out: { start: number; end: number }[] = [];
  let from = lo;
  for (const o of merged) { if (o.start - JOIN_LAP > from) out.push({ start: from, end: o.start - JOIN_LAP }); from = Math.max(from, o.end + JOIN_LAP); }
  if (from < hi) out.push({ start: from, end: hi });
  return out;
}
/** Exact surface handoffs, shared with the terrain worker rather than inferred
 * from its more coarsely sampled bridge flags. */
export function networkSurfaceJoins(track:TrackPath,world:RouteWorld|null,tunnels:readonly {start:number;end:number}[]=[]):SurfaceJoin[]{
  const spans=networkStretches(track,world,tunnels),out:SurfaceJoin[]=[];
  for(const span of spans)for(const [s,dir]of [[span.start,1],[span.end,-1]]){
    if(!Number.isFinite(s)||s<=0||s>=track.length)continue;
    const p=track.positionAt(new THREE.Vector3(),s),t=track.tangentAt(new THREE.Vector3(),s),l=Math.hypot(t.x,t.z)||1;
    const join={x:p.x,z:p.z,y:p.y+ROAD_SURFACE_LIFT,tx:t.x/l*dir,tz:t.z/l*dir,grade:t.y/l*dir,half:track.halfWidthAt(s)};
    // A tangent plane can pierce a convex, turning approach before the join.
    // Bound its inside grade by the whole ribbon, so the fill reaches the end
    // without emerging as a steep ramp through the slab in the outer lane.
    for(let back=2;back<=DECK_APPROACH;back+=2)for(const side of [-1,0,1]){
      const station=s-back*dir,q=track.positionAt(new THREE.Vector3(),station,side*track.halfWidthAt(station)),along=(q.x-p.x)*join.tx+(q.z-p.z)*join.tz;
      if(along<-.1)join.grade=Math.max(join.grade,(q.y+ROAD_SURFACE_LIFT-.004-join.y)/along);
    }
    out.push(join);
  }
  return out;
}
/** Station s lies in one of `spans` (sorted); `strict`: not on either end. */
export function inStretches(spans: readonly { start: number; end: number }[], s: number, strict = false): boolean {
  let lo = 0, hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, span = spans[mid];
    if (span.end < s) lo = mid + 1; else if (span.start > s) hi = mid - 1; else return !strict || (s > span.start && s < span.end);
  }
  return false;
}

/** Ribbon sections over the stretches NOT in `spans` (the ride's own road), on the global 2 m grid
 *  (so dashes and texture keep their phase), each with `margin` m either side. */
export function ownSections(track: TrackPath, spans: readonly { start: number; end: number }[], margin = 10): RibbonSection[] {
  const total = Math.max(1, Math.ceil(track.length / 2)), step = track.length / total, out: RibbonSection[] = [];
  const lo = track.closed ? 0 : -12, hi = track.closed ? track.length : track.length + 6;
  let from = lo;
  const add = (a: number, b: number) => {
    if (b - a < .01) return;
    const i0 = Math.max(Math.floor((a - margin) / step), Math.floor(lo / step)), i1 = Math.min(Math.ceil((b + margin) / step), Math.ceil(hi / step));
    for (let i = i0; i < i1; i += 250) { const j = Math.min(i1, i + 250); out.push({ start: i * step, end: j * step, segments: j - i, firstSegment: i }); }
  };
  for (const span of spans) { add(from, Math.min(hi, span.start)); from = Math.max(from, span.end); }
  add(from, hi);
  return out;
}

/** Ground boxes round ribbon sections (m of margin): where their crossings are looked up. */
export function sectionBoxes(track: TrackPath, sections: readonly RibbonSection[], margin = 40): { minX: number; minZ: number; maxX: number; maxZ: number }[] {
  const p = new THREE.Vector3();
  return sections.map(section => {
    const box = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
    for (let s = section.start; ; s = Math.min(section.end, s + 10)) {
      track.positionAt(p, track.closed ? s : Math.max(0, Math.min(track.length, s)));
      box.minX = Math.min(box.minX, p.x - margin); box.maxX = Math.max(box.maxX, p.x + margin); box.minZ = Math.min(box.minZ, p.z - margin); box.maxZ = Math.max(box.maxZ, p.z + margin);
      if (s >= section.end) break;
    }
    return box;
  });
}

/** A section wholly on `spans` (nothing of the ride's own road to build there). */
export function sectionCovered(spans: readonly { start: number; end: number }[], section: RibbonSection): boolean {
  return spans.some(span => span.start <= section.start && span.end >= section.end);
}

/**
 * The ribbon and its edges for the ribbon sections of a real-world route (`track.sections` set),
 * at lift `y` above the centre line. `overlap` hides repeated passes and finds the other passes a
 * kerb must give way to; `bridges` get flat concrete shoulders (the deck is Bridge.tsx); nothing
 * is built on `elsewhere` (stations another road is drawn on: `networkStretches`), and sections
 * wholly there are skipped outright (on one-network routes that is nearly all of them).
 */
export function buildRideSections(track: TrackPath, y: number, network: RideNetwork | null, bridges: readonly Span[], overlap?: RouteOverlap, elsewhere: readonly { start: number; end: number }[] = [], sections = roadRibbonSections(track)): RideSectionGeometry[] {
  return sections.filter(section => !sectionCovered(elsewhere, section)).map(section => buildSection(track, section, y, network, bridges, overlap, elsewhere));
}

/** Stations classified beyond each end of a section, so a kerb run, its corners and aprons come
 *  out the same in both sections at a seam (more than CORNER_TANGENT of road). */
const EXT = 5;

/** A bridge span as `getBridgeSpans` gives it: with its structure (`core`) inside the approaches. */
type Span = { start: number; end: number; core?: { start: number; end: number } };
function buildSection(track: TrackPath, section: RibbonSection, y: number, network: RideNetwork | null, bridges: readonly Span[], overlap: RouteOverlap | undefined, elsewhere: readonly { start: number; end: number }[]): RideSectionGeometry {
  // Frames over the section extended by EXT grid steps on either side (subdivided on tight
  // corners); the core, the section itself, is stations [c0, c1].
  const { f, c0, c1 } = sectionStations(track, section, EXT, elsewhere.flatMap(e => [e.start, e.end]));
  const n = f.n, sections = track.sections!;
  /** The station at or before s (stations increase). */
  const indexOf = (s: number) => { let lo = 0, hi = n - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (f.s[mid] <= s + 1e-6) lo = mid; else hi = mid - 1; } return lo; };
  const wrap = (s: number) => track.closed ? ((s % track.length) + track.length) % track.length : s;
  const surface = new Builder(4), edges = new Builder(3);
  const half = new Float32Array(n);
  for (let i = 0; i < n; i++) half[i] = track.halfWidthAt(f.s[i]);
  const hidden = new Uint8Array(n), repeat = new Uint8Array(n);
  // Stations inside a network stretch have no edges; a surface quad none where its middle is inside.
  const skipQuad = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    hidden[i] = overlap?.hidden(wrap(f.s[i])) || inStretches(elsewhere, wrap(f.s[i]), true) ? 1 : 0; repeat[i] = overlap?.repeat(wrap(f.s[i])) ? 1 : 0;
    skipQuad[i] = overlap?.hidden(wrap(f.s[i])) || (i + 1 < n && inStretches(elsewhere, wrap((f.s[i] + f.s[i + 1]) / 2))) ? 1 : 0;
  }
  // Offset lines (edges, kerbs, sidewalks up to FOLD_REACH out) can only fold on tight corners.
  const fold = mayFold(f, FOLD_REACH);

  // ─── the surface ribbon (the core stations) ───────────────────────
  const edgeLine = (side: number) => {
    const line = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { const o = half[i] * side; line[i * 3] = f.x[i] + f.nx[i] * o; line[i * 3 + 1] = f.y[i] + y; line[i * 3 + 2] = f.z[i] + f.nz[i] * o; }
    // Corners tighter than the offset fold the edge back on itself; cut the loops.
    if (fold) unfoldOffsetLine(line, 3, 0, n);
    return line;
  };
  const left = edgeLine(1), right = edgeLine(-1), kinds = Array.from(f.s, s => track.surfaceAt(s));
  // Where the ride follows a cycleway the surface is two strips: the grey asphalt footpath on the
  // left, the red track from the split line to the right edge (under the riding line); elsewhere one
  // surface. Both are offsets of the one route line, so they curve together.
  const splitAt = (i: number) => kinds[i] === RideSurface.Cycle ? cycleSplit(half[i]) : 0;
  const split = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const o = splitAt(i); split[i * 3] = f.x[i] + f.nx[i] * o; split[i * 3 + 1] = f.y[i] + y; split[i * 3 + 2] = f.z[i] + f.nz[i] * o; }
  if (fold) unfoldOffsetLine(split, 3, 0, n);
  // Four vertices per station (left edge, split line twice, right edge); where the surface changes
  // the quads are cut in the middle with vertices of each kind, so the change is a clean line
  // across the road, not a smear.
  const quadruple = (i: number, t: number, kind: RideSurface) => {
    const j = Math.min(n - 1, i + 1), lerp = (a: Float32Array, k: number) => a[i * 3 + k] + (a[j * 3 + k] - a[i * 3 + k]) * t;
    const h = half[i] + (half[j] - half[i]) * t, st = f.s[i] + (f.s[j] - f.s[i]) * t, o = kind === RideSurface.Cycle ? cycleSplit(h) : 0;
    // The split line lies off the centre only on a cycleway; a cut between stations places it by
    // the kind of the half it bounds.
    const nx = f.nx[i] + (f.nx[j] - f.nx[i]) * t, nz = f.nz[i] + (f.nz[j] - f.nz[i]) * t;
    const sx = t ? f.x[i] + (f.x[j] - f.x[i]) * t + nx * o : split[i * 3], sz = t ? f.z[i] + (f.z[j] - f.z[i]) * t + nz * o : split[i * 3 + 2];
    const outer = kind === RideSurface.Cycle ? FOOTPATH_WEIGHTS : WEIGHTS[kind], inner = WEIGHTS[kind];
    const foot = kind === RideSurface.Cycle || kind === RideSurface.Footpath ? FOOTPATH : 0, innerFoot = kind === RideSurface.Footpath ? FOOTPATH : 0;
    return [
      surface.vertex(lerp(left, 0), lerp(left, 1), lerp(left, 2), 0, 1, 0, outer, h, st, foot),
      surface.vertex(sx, lerp(split, 1), sz, 0, 1, 0, outer, o, st, foot),
      surface.vertex(sx, lerp(split, 1), sz, 0, 1, 0, inner, o, st, innerFoot),
      surface.vertex(lerp(right, 0), lerp(right, 1), lerp(right, 2), 0, 1, 0, inner, -h, st, innerFoot),
    ];
  };
  // Two strips where a cycle track splits the surface, else one quad edge to edge.
  const band = (a: number[], b: number[], split: boolean) => {
    if (!split) { surface.quad(a[0], a[3], b[3], b[0], 0, 1, 0); return; }
    surface.quad(a[0], a[1], b[1], b[0], 0, 1, 0); surface.quad(a[2], a[3], b[3], b[2], 0, 1, 0);
  };
  for (let i = c0; i < c1; i++) {
    if (skipQuad[i]) continue;
    const a = quadruple(i, 0, kinds[i]), cyc = (k: RideSurface) => k === RideSurface.Cycle;
    if (kinds[i] === kinds[i + 1]) { band(a, quadruple(i + 1, 0, kinds[i]), cyc(kinds[i])); continue; }
    band(a, quadruple(i, .5, kinds[i]), cyc(kinds[i])); band(quadruple(i, .5, kinds[i + 1]), quadruple(i + 1, 0, kinds[i + 1]), cyc(kinds[i + 1]));
  }

  // ─── edges, side by side ───────────────────────────────────────────
  const frame = { x: 0, y: 0, z: 0, nx: 0, nz: 0 };
  const lo = f.s[c0], hi = f.s[c1];
  /** Stations of a strip over [from, to] clipped to the section: its ends and the grid between. */
  const stationsOver = (from: number, to: number) => {
    const a = Math.max(from, lo), b = Math.min(to, hi);
    if (b - a < .05) return null;
    const list = [a];
    for (let i = 0; i < n; i++) if (f.s[i] > a + .05 && f.s[i] < b - .05) list.push(f.s[i]);
    list.push(b);
    return list;
  };
  for (const side of [1, -1]) {
    // The way crossing this side's kerb line at station s (a street, or another pass of the
    // ride), or null. `kerbed`: only streets open a kerbed side (driveways run under a sidewalk).
    const crossingAt = (s: number, kerbed: boolean, i = -1): Crossing | null => {
      const lat = side * ((i >= 0 ? half[i] : track.halfWidthAt(s)) + .05);
      if (i >= 0) { frame.x = f.x[i]; frame.z = f.z[i]; frame.nx = f.nx[i]; frame.nz = f.nz[i]; } else frameAt(track, s, frame);
      const kx = frame.x + frame.nx * lat, kz = frame.z + frame.nz * lat;
      const other = overlap ? overlap.cover(wrap(s), lat) : -1;
      if (other >= 0) {
        track.tangentAt(T, other); const tl = Math.hypot(T.x, T.z) || 1;
        // Another pass of the ride draws its own kerbs up to this one: plain ends, no corner.
        return { ux: T.x / tl, uz: T.z / tl, surface: track.surfaceAt(other), corners: false };
      }
      if (!network) return null;
      const hit = network.grid.nearest(kx, kz, 8, PROBE);
      if (hit.tag < 0 || hit.edge >= 0) return null;
      const kind = network.kind[hit.tag];
      if (kerbed && kind > RoadKind.Minor) return null;
      const g = network.grid, dx = g.bx[hit.tag] - g.ax[hit.tag], dz = g.bz[hit.tag] - g.az[hit.tag], dl = Math.hypot(dx, dz) || 1;
      return { ux: dx / dl, uz: dz / dl, surface: RideSurface.Asphalt, corners: kind <= RoadKind.Minor };
    };
    const state = new Uint8Array(n), walk = new Float32Array(n), kerbed = new Uint8Array(n), cross: (Crossing | null)[] = new Array(n).fill(null);
    for (let i = 0; i < n; i++) {
      const s = f.s[i], k = track.sampleAt(s), edge = sections.edge[sideIndex(k, side)] as RideEdge, nominal = sections.walk[sideIndex(k, side)];
      kerbed[i] = edge === RideEdge.Kerb ? 1 : 0;
      if (hidden[i] || repeat[i]) { state[i] = Side.None; continue; }
      if (bridgeWeightAt(wrap(s), bridges, track.length, track.closed) > .01) { state[i] = Side.Bridge; continue; }
      if (edge === RideEdge.Bare) { state[i] = Side.None; continue; }
      const c = crossingAt(s, edge === RideEdge.Kerb, i);
      if (c) { state[i] = Side.Mouth; cross[i] = c; continue; }
      // A kerb alone (a median, an urban park's street) needs no narrowing.
      if (edge === RideEdge.Kerb) { state[i] = Side.Kerb; walk[i] = network && nominal > KERB_STONE + .01 ? freeWalk(f, i, half[i], side, nominal, network) : nominal; }
      else state[i] = edge === RideEdge.Flush ? Side.Flush : Side.Verge;
    }
    // The station where the mouth predicate flips between stations a and b (to ~3 cm).
    const flip = (a: number, b: number, kerbSide: boolean) => {
      const inA = !!crossingAt(a, kerbSide);
      for (let k = 0; k < 6; k++) { const m = (a + b) / 2; if (!!crossingAt(m, kerbSide) === inA) a = m; else b = m; }
      return (a + b) / 2;
    };
    type Run = { a: number; b: number; state: Side; s0: number; s1: number; entry: Corner | null; exit: Corner | null };
    const runs: Run[] = [];
    for (let i = 0; i < n;) { let j = i; while (j + 1 < n && state[j + 1] === state[i]) j++; runs.push({ a: i, b: j, state: state[i] as Side, s0: f.s[i], s1: f.s[j], entry: null, exit: null }); i = j + 1; }
    // Mouths: where exactly the crossing way meets the kerb line, and the kerb corners of the
    // kerbed runs either side (their sidewalk width is the nominal one: a skewed street crosses
    // the band before it reaches the kerb, and the corner is cut along its edge).
    for (let r = 0; r < runs.length; r++) {
      const run = runs[r], prev = runs[r - 1], next = runs[r + 1];
      if (run.state !== Side.Mouth) continue;
      const kerbSide = !!kerbed[run.a] || !!kerbed[run.b];
      if (prev && prev.state !== Side.None) run.s0 = flip(f.s[run.a - 1], f.s[run.a], kerbSide);
      if (next && next.state !== Side.None) run.s1 = flip(f.s[run.b], f.s[run.b + 1], kerbSide);
      const cin = cross[run.a]!, cout = cross[run.b] ?? cin;
      if (prev?.state === Side.Kerb && cin.corners) run.entry = corner(track, run.s0, side, cin, walk[prev.b], -1);
      if (next?.state === Side.Kerb && cout.corners) run.exit = corner(track, run.s1, side, cout, walk[next.a], 1);
    }
    for (let r = 0; r < runs.length; r++) {
      const run = runs[r], prev = runs[r - 1], next = runs[r + 1];
      if (run.state === Side.None) continue;
      if (run.state === Side.Mouth) {
        // The apron: the ride's surface carried on down to the painted way, between the corners;
        // run ends at the extended range stop there (the next section carries on).
        const c = cross[run.a]!, from = prev ? run.s0 + (run.entry ? run.entry.tangent : -APRON) : run.s0, to = next ? run.s1 + (run.exit ? run.exit.tangent : APRON) : run.s1;
        const list = stationsOver(from, to);
        if (list) apron(track, surface, list, side, Math.max(APRON, run.entry?.reach ?? 0, run.exit?.reach ?? 0), y, c.surface);
        if (run.entry && run.entry.s >= lo && run.entry.s < hi) cornerPiece(track, edges, run.entry, side, y);
        if (run.exit && run.exit.s >= lo && run.exit.s < hi) cornerPiece(track, edges, run.exit, side, y);
        continue;
      }
      // This run's strip: trimmed to the mouths either side (to the kerb corner's tangent point,
      // or the apron's end); a run of another kind starts on the last station of the one before,
      // so kinds join without a gap.
      let from = prev && prev.state !== Side.None && prev.state !== Side.Mouth ? f.s[run.a - 1] : f.s[run.a], to = f.s[run.b];
      if (prev?.state === Side.Mouth) from = prev.s1 + (prev.exit ? prev.exit.tangent : APRON);
      if (next?.state === Side.Mouth) to = next.s0 + (next.entry ? next.entry.tangent : -APRON);
      if (to - from < .3) continue;
      const list = stationsOver(from, to);
      if (!list) continue;
      // (A bridge shoulder: as wide as the deck's beside it, `deckShoulder`.)
      const widthAt = run.state === Side.Bridge ? (s: number) => { const t = wrap(s), span = bridges.find(b => t >= b.start - .01 && t <= b.end + .01); return span ? deckShoulder(span, t, !!track.decks) : BRIDGE_PROFILE.shoulder; }
        : (s: number) => walk[Math.max(run.a, Math.min(run.b, indexOf(s)))];
      // A kerbed sidewalk is closed with an end face wherever it stops without a corner.
      strip(track, edges, list, side, run.state, widthAt, y, fold,
        run.state === Side.Kerb && !!prev && !(prev.state === Side.Mouth && prev.exit) && list[0] === from,
        run.state === Side.Kerb && !!next && !(next.state === Side.Mouth && next.entry) && list[list.length - 1] === to);
    }
  }
  return { surface: surface.geometry("surface"), edges: edges.geometry("color") };
}
const PROBE = { edge: 0, d: 0, y: 0, half: 0, tag: 0, t: 0 };

/** The sidewalk width free at station i: shortened where mapped water or a carriageway running
 *  alongside lies in the band; only the kerb (KERB_STONE) where the band's middle is taken, or
 *  where a carriageway runs alongside within MEDIAN_REACH beyond it (a median: the network plants
 *  that strip). Streets crossing the band are the mouths' business (corners), not a narrowing. */
function freeWalk(f: Frames, i: number, half: number, side: number, walk: number, network: RideNetwork): number {
  const tx = -f.nz[i], tz = f.nx[i];
  const at = (c: number) => [f.x[i] + f.nx[i] * (half + c) * side, f.z[i] + f.nz[i] * (half + c) * side] as const;
  const alongside = (x: number, z: number, reach: number, within: number) => {
    const hit = network.grid.nearest(x, z, reach, PROBE);
    if (hit.tag < 0 || hit.edge >= within) return false;
    const g = network.grid, dx = g.bx[hit.tag] - g.ax[hit.tag], dz = g.bz[hit.tag] - g.az[hit.tag];
    return Math.abs(dx * tx + dz * tz) / (Math.hypot(dx, dz) || 1) > .7;
  };
  const blocked = (c: number) => { const [x, z] = at(c); return network.water.inside(x, z) || alongside(x, z, 4, .3); };
  if (blocked(.3) || blocked(walk / 2)) return KERB_STONE;
  const [mx, mz] = at(walk + MEDIAN_REACH / 2);
  if (alongside(mx, mz, MEDIAN_REACH / 2, MEDIAN_REACH / 2)) return KERB_STONE;
  for (const share of [1, .75, .5]) if (!blocked(walk * share)) return Math.max(KERB_STONE, walk * share - (share < 1 ? .3 : 0));
  return KERB_STONE;
}

/**
 * Kerb corner where a side street's edge (through the kerb line at station `s`, direction u)
 * meets the ride's kerb: a quarter-round of radius up to KERB_CORNER tangent to both, on the
 * sidewalk side (`dir` -1: the sidewalk lies before the mouth, +1: after it), kept within the
 * sidewalk width. In local coordinates (a along the ride from s, c out from its kerb line).
 */
interface Corner { s: number; R: number; ca: number; n2a: number; n2c: number; ua: number; uc: number; walk: number; tangent: number; reach: number }
function corner(track: TrackPath, s: number, side: number, crossing: Crossing, walk: number, dir: number): Corner | null {
  if (walk < KERB_STONE + .6) return null;
  frameAt(track, s, SCRATCH);
  const tx = -SCRATCH.nz, tz = SCRATCH.nx, ox = SCRATCH.nx * side, oz = SCRATCH.nz * side;
  let ua = crossing.ux * tx + crossing.uz * tz, uc = crossing.ux * ox + crossing.uz * oz;
  if (uc < 0) { ua = -ua; uc = -uc; }
  if (uc < ACROSS_MIN) return null;
  // The side street edge's normal toward the sidewalk (along -dir... i.e. the side the sidewalk is on).
  let n2a = -uc, n2c = ua;
  if (Math.sign(n2a) !== Math.sign(dir)) { n2a = -n2a; n2c = -n2c; }
  const fall = 1 - n2c;
  let R = Math.min(KERB_CORNER, (walk - .15) / Math.max(1e-3, fall));
  R = Math.min(R, CORNER_TANGENT * Math.abs(n2a) / Math.max(1e-3, fall));
  if (R < .6) return null;
  const ca = R * fall / n2a;
  // T2 (where the arc meets the side street's edge) and the reach of the apron beyond the kerb.
  const t2c = R - R * n2c;
  return { s, R, ca, n2a, n2c, ua, uc, walk, tangent: ca, reach: Math.max(t2c, R) + .6 };
}
const SCRATCH = { x: 0, y: 0, z: 0, nx: 0, nz: 0 };

/** World point at local (a, c) of a corner: the ride's frame at s + a, c out from its kerb. */
function local(track: TrackPath, s: number, side: number, a: number, c: number, out: THREE.Vector3): THREE.Vector3 {
  frameAt(track, s + a, SCRATCH);
  const lat = (track.halfWidthAt(s + a) + c) * side;
  return out.set(SCRATCH.x + SCRATCH.nx * lat, SCRATCH.y, SCRATCH.z + SCRATCH.nz * lat);
}

/** The rounded kerb and sidewalk corner (see `corner`): kerb face and stone along the arc and up
 *  the side street's edge to the sidewalk width, slabs fanned from the corner's outer point, and
 *  the outer face along the sidewalk's back edge. */
function cornerPiece(track: TrackPath, out: Builder, k: Corner, side: number, y: number) {
  const top = (() => { frameAt(track, k.s, SCRATCH); return SCRATCH.y + y + RIDE_KERB; })(), centreY = SCRATCH.y, h = track.halfWidthAt(k.s);
  const groundAt = (c: number) => centreY + roadConformedHeight(0, 0, h + Math.max(0, c)) - .03;
  // Kerb path in local coordinates with the inward (sidewalk-side) normal at each point.
  const C = [k.ca, k.R], path: { a: number; c: number; ia: number; ic: number }[] = [];
  const phi1 = Math.atan2(-k.R, 0), phi2 = Math.atan2(-k.n2c, -k.n2a);
  let dphi = phi2 - phi1; while (dphi > Math.PI) dphi -= 2 * Math.PI; while (dphi < -Math.PI) dphi += 2 * Math.PI;
  const steps = Math.max(2, Math.ceil(Math.abs(dphi) / (Math.PI / 12)));
  for (let j = 0; j <= steps; j++) { const phi = phi1 + dphi * j / steps, ca = Math.cos(phi), sa = Math.sin(phi); path.push({ a: C[0] + ca * k.R, c: C[1] + sa * k.R, ia: -ca, ic: -sa }); }
  // Up the side street's edge to the sidewalk's back line.
  const t2 = path[path.length - 1], along = (k.walk - t2.c) / k.uc;
  if (along > .05) path.push({ a: t2.a + k.ua * along, c: k.walk, ia: k.n2a, ic: k.n2c });
  const w = new THREE.Vector3();
  const vert = (a: number, c: number, yy: number, nx: number, ny: number, nz: number, color: THREE.Color, pattern = 0) => { local(track, k.s, side, a, c, w); return out.vertex(w.x, yy, w.z, nx, ny, nz, [color.r, color.g, color.b], (track.halfWidthAt(k.s) + c) * side, k.s + a, pattern); };
  const dirWorld = (a: number, c: number) => { frameAt(track, k.s, SCRATCH); return [-SCRATCH.nz * a + SCRATCH.nx * side * c, SCRATCH.nx * a + SCRATCH.nz * side * c] as const; };
  // Kerb face (toward the road) and the stone band on top.
  for (let j = 0; j + 1 < path.length; j++) {
    const p = path[j], q = path[j + 1], [nx, nz] = dirWorld(-(p.ia + q.ia) / 2, -(p.ic + q.ic) / 2), l = Math.hypot(nx, nz) || 1;
    const a0 = vert(p.a, p.c, groundAt(p.c), nx / l, 0, nz / l, KERB_FACE), a1 = vert(q.a, q.c, groundAt(q.c), nx / l, 0, nz / l, KERB_FACE);
    const b0 = vert(p.a, p.c, top, nx / l, 0, nz / l, KERB_FACE), b1 = vert(q.a, q.c, top, nx / l, 0, nz / l, KERB_FACE);
    out.quad(a0, a1, b1, b0, nx / l, 0, nz / l);
    // The stone, then the darker band, as rings inward of the kerb line.
    for (const [from, to, color] of [[0, KERB_STONE, KERB_TOP], [KERB_STONE, KERB_STONE + KERB_BAND, SLAB_BAND]] as const) {
      const s0 = vert(p.a + p.ia * from, p.c + p.ic * from, top, 0, 1, 0, color, 2), s1 = vert(q.a + q.ia * from, q.c + q.ic * from, top, 0, 1, 0, color, 2);
      const i0 = vert(p.a + p.ia * to, p.c + p.ic * to, top, 0, 1, 0, color, 2), i1 = vert(q.a + q.ia * to, q.c + q.ic * to, top, 0, 1, 0, color, 2);
      out.quad(s0, s1, i1, i0, 0, 1, 0);
    }
  }
  // Slabs: a fan from the corner's outer point over the band's inner edge.
  const hub = vert(k.ca, k.walk, top, 0, 1, 0, SLAB, 1), ring = KERB_STONE + KERB_BAND;
  const inner = path.map(p => ({ a: p.a + p.ia * ring, c: Math.min(k.walk, p.c + p.ic * ring) }));
  for (let j = 0; j + 1 < inner.length; j++) {
    const p = inner[j], q = inner[j + 1];
    out.tri(hub, vert(p.a, p.c, top, 0, 1, 0, SLAB, 1), vert(q.a, q.c, top, 0, 1, 0, SLAB, 1), 0, 1, 0);
  }
  // Back edge of the sidewalk from the corner's outer point to the side street's edge.
  const end = path[path.length - 1], [bx, bz] = dirWorld(0, 1);
  if (Math.abs(end.a - k.ca) > .05) {
    const a0 = vert(k.ca, k.walk, top, bx, 0, bz, SLAB_EDGE), a1 = vert(end.a, k.walk, top, bx, 0, bz, SLAB_EDGE);
    const b0 = vert(k.ca, k.walk, groundAt(k.walk) - .01, bx, 0, bz, SLAB_EDGE), b1 = vert(end.a, k.walk, groundAt(k.walk) - .01, bx, 0, bz, SLAB_EDGE);
    out.quad(a0, a1, b1, b0, bx, 0, bz);
  }
}

/** The ride's surface carried on beyond its edge over a mouth: from the ribbon edge (on the
 *  ribbon's own stations, so they share the edge exactly) down to just under the painted way
 *  `reach` metres out. */
function apron(track: TrackPath, out: Builder, stations: number[], side: number, reach: number, y: number, surface: RideSurface) {
  const w = WEIGHTS[surface], ids: number[] = [];
  for (const s of stations) {
    const h = track.halfWidthAt(s);
    frameAt(track, s, SCRATCH);
    const cy = SCRATCH.y;
    for (const c of [0, reach]) {
      const lat = (h + c) * side, yy = c ? cy + roadConformedHeight(0, 0, Math.abs(lat)) - .02 : cy + y;
      ids.push(out.vertex(SCRATCH.x + SCRATCH.nx * lat, yy, SCRATCH.z + SCRATCH.nz * lat, 0, 1, 0, w, lat, s));
    }
  }
  for (let j = 0; j + 1 < stations.length; j++) out.quad(ids[j * 2], ids[j * 2 + 2], ids[j * 2 + 3], ids[j * 2 + 1], 0, 1, 0);
}

/**
 * One side's edge along `stations`: a raised kerb and sidewalk (`walk(s)` wide, closed with end
 * faces where the run starts or ends without a corner), a soft gravel verge, a flush stone edge,
 * or a flat concrete bridge shoulder.
 */
/** Sine of the turn between a station's neighbours below which the edge counts as straight. */
const STRAIGHT = .003;
function strip(track: TrackPath, out: Builder, stations: number[], side: number, kind: Side, walk: (s: number) => number, y: number, fold: boolean, capStart: boolean, capEnd: boolean) {
  // Cross-section columns: lateral offset from the ribbon edge, height (relative: 'road' top of
  // the ribbon, 'top' kerb top, 'ground' the bed), colour and face normal (up, out, in).
  type Col = { c: (s: number) => number; h: "road" | "top" | "ground" | "fall"; color: THREE.Color; pattern?: number };
  let faces: { cols: [Col, Col]; normal: "up" | "in" | "out" }[];
  if (kind === Side.Kerb) {
    // Kerb face, light kerb stone, a slightly darker band, then slabs (gameplay1), and the back edge.
    const kerbC = () => 0, stoneC = (s: number) => Math.min(KERB_STONE, Math.max(KERB_STONE, walk(s))), bandC = (s: number) => Math.min(KERB_STONE + KERB_BAND, Math.max(KERB_STONE, walk(s)));
    const outerC = (s: number) => Math.max(KERB_STONE, walk(s));
    faces = [
      { cols: [{ c: kerbC, h: "ground", color: KERB_FACE }, { c: kerbC, h: "top", color: KERB_FACE }], normal: "in" },
      { cols: [{ c: kerbC, h: "top", color: KERB_TOP, pattern: 2 }, { c: stoneC, h: "top", color: KERB_TOP, pattern: 2 }], normal: "up" },
      { cols: [{ c: stoneC, h: "top", color: SLAB_BAND, pattern: 2 }, { c: bandC, h: "top", color: SLAB_BAND, pattern: 2 }], normal: "up" },
      { cols: [{ c: bandC, h: "top", color: SLAB, pattern: 1 }, { c: outerC, h: "top", color: SLAB, pattern: 1 }], normal: "up" },
      { cols: [{ c: outerC, h: "top", color: SLAB_EDGE }, { c: outerC, h: "ground", color: SLAB_EDGE }], normal: "out" },
    ];
  } else if (kind === Side.Flush) {
    faces = [
      { cols: [{ c: () => 0, h: "road", color: KERB_TOP, pattern: 2 }, { c: () => KERB_STONE, h: "road", color: KERB_TOP, pattern: 2 }], normal: "up" },
      { cols: [{ c: () => KERB_STONE, h: "road", color: KERB_FACE }, { c: () => KERB_STONE + FLUSH_FALL, h: "ground", color: KERB_FACE }], normal: "up" },
    ];
  } else if (kind === Side.Bridge) {
    faces = [{ cols: [{ c: () => 0, h: "road", color: CONCRETE }, { c: walk, h: "road", color: CONCRETE }], normal: "up" }];
  } else {
    const verge = track.surfaceAt(stations[0]) === RideSurface.Gravel ? DIRT : GRAVEL;
    faces = [
      { cols: [{ c: () => 0, h: "road", color: verge }, { c: () => VERGE_GRAVEL, h: "fall", color: verge }], normal: "up" },
      { cols: [{ c: () => VERGE_GRAVEL, h: "fall", color: verge }, { c: () => VERGE, h: "ground", color: verge }], normal: "up" },
    ];
  }
  // Per station frame and heights; on a straight stretch of constant width every other station is
  // left out (the ribbon's edge is straight between them too, so the kerb still meets it).
  const all = stations.map(s => { frameAt(track, s, SCRATCH); return { ...SCRATCH, h: track.halfWidthAt(s), s, w: walk(s) }; });
  const fr = all.filter((p, i) => {
    if (i === 0 || i === all.length - 1 || i % 2 === 0) return true;
    const a = all[i - 1], b = all[i + 1];
    return Math.abs(a.nx * b.nz - a.nz * b.nx) > STRAIGHT || Math.abs(a.h + b.h - 2 * p.h) > .01 || Math.abs(a.w + b.w - 2 * p.w) > .01 || Math.abs(a.y + b.y - 2 * p.y) > .02;
  });
  const m = fr.length;
  const heightOf = (col: Col, i: number) => {
    const p = fr[i], c = col.c(p.s), road = p.y + y;
    if (col.h === "road") return road - .004;
    if (col.h === "top") return road + RIDE_KERB;
    const g = p.y + roadConformedHeight(0, 0, p.h + c);
    // A verge falls halfway to the ground first; the ground column tucks just under it.
    return col.h === "fall" ? Math.min(road - .02, (road + g) / 2) : g - .03;
  };
  for (const face of faces) {
    const line: number[] = [], cols = face.cols, idx: number[] = [];
    // A face of no width anywhere along the run (the band and slabs of a kerb alone) is left out.
    if (face.normal === "up" && fr.every(p => Math.abs(cols[1].c(p.s) - cols[0].c(p.s)) < .01)) continue;
    for (let i = 0; i < m; i++) for (const col of cols) { const p = fr[i], lat = (p.h + col.c(p.s)) * side; line.push(p.x + p.nx * lat, heightOf(col, i), p.z + p.nz * lat); }
    // Tight corners fold the offset lines back on themselves; cut the loops.
    if (fold) for (let k = 0; k < 2; k++) unfoldOffsetLine(line, 6, k * 3, m);
    for (let i = 0; i < m; i++) for (let k = 0; k < 2; k++) {
      const p = fr[i], col = cols[k];
      const nx = face.normal === "up" ? 0 : p.nx * side * (face.normal === "out" ? 1 : -1), nz = face.normal === "up" ? 0 : p.nz * side * (face.normal === "out" ? 1 : -1);
      idx.push(out.vertex(line[(i * 2 + k) * 3], line[(i * 2 + k) * 3 + 1], line[(i * 2 + k) * 3 + 2], nx, face.normal === "up" ? 1 : 0, nz, [col.color.r, col.color.g, col.color.b], (p.h + col.c(p.s)) * side, p.s, col.pattern ?? 0));
    }
    for (let i = 0; i + 1 < m; i++) {
      const p = fr[i], nx = face.normal === "up" ? 0 : p.nx * side * (face.normal === "out" ? 1 : -1), nz = face.normal === "up" ? 0 : p.nz * side * (face.normal === "out" ? 1 : -1);
      out.quad(idx[i * 2], idx[i * 2 + 1], idx[i * 2 + 3], idx[i * 2 + 2], nx, face.normal === "up" ? 1 : 0, nz);
    }
  }
  // End faces of a kerbed sidewalk that stops without a corner.
  if (kind === Side.Kerb) for (const [end, on] of [[0, capStart], [m - 1, capEnd]] as const) {
    if (!on) continue;
    const p = fr[end], sign = end === 0 ? -1 : 1, tx = -p.nz * sign, tz = p.nx * sign, W = Math.max(KERB_STONE, walk(p.s)), road = p.y + y;
    const at = (c: number, yy: number) => { const lat = (p.h + c) * side; return out.vertex(p.x + p.nx * lat, yy, p.z + p.nz * lat, tx, 0, tz, [SLAB_EDGE.r, SLAB_EDGE.g, SLAB_EDGE.b], lat, p.s); };
    const gIn = p.y + roadConformedHeight(0, 0, p.h) - .03, gOut = p.y + roadConformedHeight(0, 0, p.h + W) - .03;
    out.quad(at(0, gIn), at(W, gOut), at(W, road + RIDE_KERB), at(0, road + RIDE_KERB), tx, 0, tz);
  }
}

// ─── markings ─────────────────────────────────────────────────────────

/** Line half widths (m): street lines as the painted network's (0.14 m), cycle-track edges. */
const STREET_LINE = .07, CYCLE_LINE = .06;
/** The network's path edge lines (`worldField`): this wide, this far in from the path's edge (m). */
const PATH_LINE = .12, PATH_LINE_IN = .15;
/** Street edge lines this far in from the kerb (gameplay1: ~0.4 m), cycle-track and footpath edge
 *  lines this far in (m). */
const EDGE_IN = .4, CYCLE_IN = .21;
/** Dashes: DASH_ON of every DASH_EVERY ribbon steps (2 m): 4 m dash, 6 m gap. */
const DASH_EVERY = 5, DASH_ON = 2;
/** Bicycle symbols: one every SYMBOL_EVERY m on a global station grid, drawn at SYMBOL_SIZE of
 *  BIKE_SYMBOL, where the whole symbol lies on the cycle track away from junctions. */
const SYMBOL_EVERY = 50, SYMBOL_SIZE = .85;

/**
 * Markings of one ribbon section by the class rule (`laneMarks`): street edge lines, a dashed
 * centre line on two lanes, a double solid centre line and dashed dividers on four, white edge
 * lines and bicycle symbols on cycle tracks. Vertex alpha stops them at junctions (`paint`) and
 * on hidden repeats; quads with no paint at either end are not emitted.
 */
export function buildRideMarkings(track: TrackPath, section: RibbonSection, y: number, overlap?: RouteOverlap, elsewhere: readonly { start: number; end: number }[] = []): THREE.BufferGeometry | null {
  const { f, grid } = sectionStations(track, section, 0, elsewhere.flatMap(e => [e.start, e.end])), n = f.n, sec = track.sections!;
  const wrap = (s: number) => track.closed ? ((s % track.length) + track.length) % track.length : s;
  const k = Array.from(f.s, s => track.sampleAt(s)), half = Array.from(f.s, s => track.halfWidthAt(s));
  const hidden = Array.from(f.s, s => overlap?.hidden(wrap(s)) || overlap?.repeat(wrap(s)) || inStretches(elsewhere, wrap(s), true) ? 1 : 0), fold = mayFold(f, FOLD_REACH);
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  const line = (offset: (i: number) => number, w: number, on: (i: number) => boolean, dashed: boolean) => {
    const lateral = offset, alpha = new Float32Array(n);
    let any = false;
    // Paint is on or off per station; a line runs only between two painted stations, so it ends
    // cleanly (short of a junction or a change of kind), never fading out.
    for (let i = 0; i < n; i++) { alpha[i] = on(i) && !hidden[i] ? (overlap ? overlap.paint(wrap(f.s[i]), lateral(i)) : 1) : 0; any ||= alpha[i] > 0; }
    if (!any) return;
    const pts = new Float32Array(n * 6);
    for (let i = 0; i < n; i++) for (const [j, o] of [[0, w], [1, -w]] as const) {
      const lat = lateral(i) + o;
      pts[i * 6 + j * 3] = f.x[i] + f.nx[i] * lat; pts[i * 6 + j * 3 + 1] = f.y[i] + y; pts[i * 6 + j * 3 + 2] = f.z[i] + f.nz[i] * lat;
    }
    if (fold) { unfoldOffsetLine(pts, 6, 0, n); unfoldOffsetLine(pts, 6, 3, n); }
    const base = pos.length / 3;
    for (let i = 0; i < n; i++) { for (let j = 0; j < 6; j++) pos.push(pts[i * 6 + j]); col.push(1, 1, 1, alpha[i], 1, 1, 1, alpha[i]); }
    for (let i = 0; i + 1 < n; i++) {
      if (dashed && (section.firstSegment + grid[i]) % DASH_EVERY >= DASH_ON) continue;
      if (!alpha[i] || !alpha[i + 1]) continue;
      const a = base + i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  };
  // (The surface at each station: on a deck its road's, exactly to its ends.)
  const surf = Array.from(f.s, s => track.surfaceAt(s));
  const street = (i: number) => surf[i] === RideSurface.Asphalt;
  for (const side of [1, -1]) line(i => side * (half[i] - EDGE_IN), STREET_LINE, i => street(i) && sec.edgeLines[k[i]] === 1, false);
  line(() => 0, STREET_LINE, i => street(i) && sec.lanes[k[i]] === 2, true);
  for (const side of [1, -1]) {
    line(() => side * .15, STREET_LINE, i => street(i) && sec.lanes[k[i]] === 4, false);
    line(i => side * half[i] / 2, STREET_LINE, i => street(i) && sec.lanes[k[i]] === 4, true);
  }
  // A cycle track or footpath of the network: its white edge lines as the network paints them
  // (`worldField.pathEdges`: PATH_LINE wide, PATH_LINE_IN in from each edge).
  const path = (i: number) => surf[i] === RideSurface.CycleTrack || surf[i] === RideSurface.Footpath;
  for (const side of [1, -1]) line(i => side * (half[i] - PATH_LINE_IN - PATH_LINE / 2), PATH_LINE / 2, path, false);
  // White edge lines on both edges of the cycle track and of the footpath beside it (gameplay2).
  const cycle = (i: number) => surf[i] === RideSurface.Cycle;
  line(i => -(half[i] - CYCLE_IN), CYCLE_LINE, cycle, false);
  line(i => cycleSplit(half[i]) - CYCLE_IN, CYCLE_LINE, cycle, false);
  line(i => cycleSplit(half[i]) + CYCLE_IN, CYCLE_LINE, cycle, false);
  line(i => half[i] - CYCLE_IN, CYCLE_LINE, cycle, false);
  symbols(track, section.start, section.end, y, overlap, pos, col, idx, elsewhere);
  if (!idx.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(new Float32Array(pos.length).map((_, i) => i % 3 === 1 ? 1 : 0), 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 4));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

/** Bicycle symbols on the cycle-track stretches of [start, end): centred, facing the direction
 *  of travel, only where the whole symbol lies on the track clear of junctions and repeats. */
function symbols(track: TrackPath, start: number, end: number, y: number, overlap: RouteOverlap | undefined, pos: number[], col: number[], idx: number[], elsewhere: readonly { start: number; end: number }[]) {
  const wrap = (s: number) => track.closed ? ((s % track.length) + track.length) % track.length : s;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), half = SYMBOL_EVERY / 2;
  for (let s = Math.ceil((start - half) / SYMBOL_EVERY) * SYMBOL_EVERY + half; s < end; s += SYMBOL_EVERY) {
    if (s < start || (!track.closed && (s < 10 || s > track.length - 10))) continue;
    const surface = track.surfaceAt(s);
    if (surface !== RideSurface.Cycle && surface !== RideSurface.CycleTrack || [-3, -1.5, 0, 1.5, 3].some(o => track.surfaceAt(s + o) !== surface)) continue;
    // On the middle of the red track (between the ribbon's right edge and the split line; a
    // network cycle track is the track alone).
    const mid = surface === RideSurface.CycleTrack ? 0 : (cycleSplit(track.halfWidthAt(s)) - track.halfWidthAt(s)) / 2;
    if ([-1, 0, 1].some(o => inStretches(elsewhere, wrap(s + o)))) continue;
    if (overlap && [[-1, -.9], [-1, .9], [0, 0], [1, -.9], [1, .9]].some(([o, l]) => overlap.hidden(wrap(s + o)) || overlap.paint(wrap(s + o), mid + l) < 1)) continue;
    for (let v = 0; v < BIKE_SYMBOL.length; v += 6) {
      const tri = [a, b, c];
      // The symbol's x runs to the rider's right: negative lateral offsets.
      for (let q = 0; q < 3; q++) { track.positionAt(tri[q], s + BIKE_SYMBOL[v + q * 2 + 1] * SYMBOL_SIZE - .6, mid - BIKE_SYMBOL[v + q * 2] * SYMBOL_SIZE); tri[q].y += y; }
      e1.subVectors(b, a); e2.subVectors(c, a);
      const up = e1.x * e2.z - e1.z * e2.x < 0, base = pos.length / 3;
      for (const p of up ? [a, b, c] : [a, c, b]) { pos.push(p.x, p.y, p.z); col.push(1, 1, 1, 1); }
      idx.push(base, base + 1, base + 2);
    }
  }
}

/** For the terrain worker, per support point (`terrainSupportPoints`: open routes add one at each
 *  end): the ridden street's class where the ride draws a kerb and sidewalk (unmapped stretches
 *  count as tertiary: SIDEWALK_UNMAPPED), else -1; null where the ride draws none. */
export function rideKerbClasses(track: TrackPath, realWorld: boolean): Int8Array | null {
  const sec = track.sections;
  if (!sec || !realWorld) return null;
  // Kerbed where either side has a sidewalk (not a kerb alone).
  const walked = (i: number) => [1, -1].some(side => sec.edge[sideIndex(i, side)] === RideEdge.Kerb && sec.walk[sideIndex(i, side)] > KERB_STONE + .01);
  const kerb = Int8Array.from(sec.kind, (k, i) => walked(i) ? (k < 0 ? RoadKind.Tertiary : k) : -1);
  return track.closed ? kerb : Int8Array.from([kerb[0], ...kerb, kerb[kerb.length - 1]]);
}

/** For the terrain worker, per support point: 1 where the ride is a red cycle track (street
 *  furniture keeps it clear and posts its grass strip), else 0; null without sections. */
export function rideCycleFlags(track: TrackPath): Float32Array | null {
  const sec = track.sections;
  if (!sec) return null;
  const c = Float32Array.from(sec.surface, v => v === RideSurface.Cycle || v === RideSurface.CycleTrack ? 1 : 0);
  return track.closed ? c : Float32Array.from([c[0], ...c, c[c.length - 1]]);
}
