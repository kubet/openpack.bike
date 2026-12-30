// Residential plots: the ground round each house divided as a village or suburb divides it, and
// what stands on it (reference HEDGES / PLANTERS and TREES rows; low walls and railings of ref2).
// - Plots: a house (touching houses as one) takes the ground nearer to it than to any other
//   building (the morphological tessellation of urban-form studies: a Voronoi partition of the
//   footprints, each pair split on the bisector of their closest points), cut at its street's
//   front line (the back of the street's sidewalk band; a verge where none is drawn), at other
//   streets, water and other land uses (kept inside its residential area), at most SIDE_MAX
//   beside the house, BACK_MAX behind it and DEPTH_MAX deep. Small houses and houses standing
//   behind another from their street are outbuildings: they stay, in a plot, and bound none.
// - Boundaries: along the street a clipped hedge, a low rendered wall with pillars and a rail, a
//   board fence or a post-and-rail fence (one per plot; each district favours one), open at the
//   drive, with a gate; between neighbouring plots a lower hedge or fence along the front part.
//   Never across a street, path, drive, the ride, water or a building: checked along its whole length.
// - Drives: a paved or gravel strip from the street (the sidewalk's back, else the carriageway)
//   past the house where the plot leaves room, else a parking pad in a deep front garden.
// - Gardens: a lawn tone per plot (mown or longer), a few garden trees (small fruit trees
//   mostly), a shed or a greenhouse on some deep plots with no mapped outbuilding, a vegetable
//   patch in some back gardens.
// All within PLOT_REACH of the ride, merged into the chunk's building details (walls, fences,
// sheds, rows) and sidewalks (drives, soil); trees are the land cover's instances: no draw of its own.
import { AreaKind, BuildingKind, RoadKind, type WorldBuilding } from "@shared/routeWorld";
import { MeshBuilder, SIDEWALK_WIDTH, addBox, pathHalf, orientedQuad, orientedTri, type ChunkWorldLayers, type StreetLine, type WorldField } from "./worldField";
import { joinMeshes } from "./guardrails";
import { SCATTER_STRIDE, type WorldAssetKind, type WorldScatterPlan } from "../../terrain/scatter/worldScatter";
import { ROUNDED, THUJA, type Variant } from "../../terrain/scatter/species";

// ─── rules ──────────────────────────────────────────────────────────

/** Plots, their street fronts and drives only this near the ride (m): beyond, a pixel or two;
 *  what stands deeper in them (side fences, sheds, patches, garden trees) only within GARDEN_REACH,
 *  where it shows between the houses along the ride. */
export const PLOT_REACH = 200, GARDEN_REACH = 120;
/** Buildings closer than this are one (semi-detached houses, a house mapped in parts) (m). */
const TOUCH = .6;
/** Houses smaller than this are outbuildings: garages, sheds, summer kitchens (m²). */
const OUTBUILDING = 45;
/** A house fronts the nearest street within this distance of its walls (m); farther, no plot. */
const FRONT_REACH = 35;
/** A plot reaches at most this far beside its house, this far behind it, and this deep from its
 *  front line (m); smaller than PLOT_MIN (m²) it is none. */
const SIDE_MAX = 12, BACK_MAX = 24, DEPTH_MAX = 60, PLOT_MIN = 60;
/** The front line stands this far behind the street's sidewalk band (m). */
const FRONT_BACK = .3;
/** Another land use's edge: plots stop this short of it (m). */
const AREA_GAP = .4;
/** Streets that plots front and stop at. */
const FRONTS = (l: StreetLine) => !l.rail && !l.bridge && !l.unpaved && l.kind >= RoadKind.Trunk && l.kind <= RoadKind.Minor;
/** Land uses a plot keeps out of (its own residential area it keeps inside). */
const OTHER_USES = new Set<number>([AreaKind.Farmland, AreaKind.Grass, AreaKind.Park, AreaKind.Forest, AreaKind.Scrub, AreaKind.Wetland, AreaKind.Sand, AreaKind.Rock,
  AreaKind.Commercial, AreaKind.Industrial, AreaKind.Cemetery, AreaKind.Sports, AreaKind.Railway, AreaKind.Orchard, AreaKind.Vineyard, AreaKind.Paved]);
/** No gardens where city blocks pave the ground (`urbanWeight(…, blocks)` above this). */
const PAVED_BLOCKS = .6;

/** Fence and hedge styles along the street and between plots. */
export const enum Front { Hedge = 0, Wall, Boards, Rails }
export const enum Side { Hedge = 0, Rails, Boards }
/** Each district (a square this many metres) favours one front style: half its plots, the next a
 *  quarter, the other two the rest. */
const DISTRICT = 480;
/** Front heights (m): hedge, wall (the low wall, its pillars, the rail between), boards, rails. */
const HEDGE_FRONT = 1.05, HEDGE_SIDE_H = .85, HEDGE_HALF = .3, HEDGE_FACET = 1.8, HEDGE_ROUND = .18;
const WALL_H = .55, WALL_HALF = .13, PILLAR_H = 1.25, PILLAR_HALF = .17, PILLAR_STEP = 3.2, WALL_RAIL = 1.05;
const BOARD_H = 1.0, BOARD_HALF = .025, POST_HALF = .045, POST_STEP = 2.4, RAIL_STEP = 2.8, RAIL_H = 1.05;
/** Fences keep FENCE_PAD off streets and paths (beyond their bands) and FENCE_WALL off walls
 *  (they stop short of a house, not in it); pieces shorter than PIECE_MIN are left out (m). */
const FENCE_PAD = .25, FENCE_WALL = .3, PIECE_MIN = 1.2;
/** A piece of a side boundary shorter than this, cut off by a drive or a wall, is left out (m): it
 *  would stand alone in the lawn. */
const SIDE_PIECE_MIN = 3;
/** Side boundaries run from the front along this share of their length, within these bounds (m). */
const SIDE_SHARE = .55, SIDE_RUN_MIN = 8, SIDE_RUN_MAX = 24;
/** Drives: width, the room they keep to the house wall and to the plot's side (m). */
const DRIVE_W = 3, DRIVE_WALL = .35, DRIVE_EDGE = .35, DRIVE_LIFT = .05, DRIVE_STEP = 2, DRIVE_MOUTH = 12;
/** A parking pad needs a front garden this deep (m). */
const PAD_DEPTH = 5.5;
/** The garden gate: leaf width (m). */
const GATE_W = 1;
/** Sheds and greenhouses on plots with a back garden this deep, a share of them (m). */
const SHED_DEPTH = 10, SHED_SHARE = .4;
/** Vegetable patches in back gardens this deep, a share of them (m). */
const PATCH_DEPTH = 9, PATCH_SHARE = .3, PATCH_ROW = .6;
/** Scatter kinds that are garden or land-cover planting (moved or cleared where plots build). */
const PLANTS: WorldAssetKind[] = ["broadleaf", "pine", "poplar", "autumnTree", "blossomTree", "bush", "grass", "tuft", "granite", "boulder", "slab"];
/** Scatter kinds that stand for the street (lamps, trees, furniture): drives keep clear of them (m). */
const STREET_ROOM = 1.1;

const linear = (c: number) => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
type RGB = [number, number, number];
const rgb = (hex: number): RGB => [linear(((hex >> 16) & 255) / 255), linear(((hex >> 8) & 255) / 255), linear((hex & 255) / 255)];
const shade = (c: RGB, k: number): RGB => [c[0] * k, c[1] * k, c[2] * k];
const HEDGE = rgb(0x578c38), HEDGE_TOP = rgb(0x72a444), HEDGE_SHOULDER = shade(HEDGE_TOP, .92);
const RENDERS = [0xe9e2d3, 0xe3d6bd, 0xd8d2c6, 0xefe6d2, 0xd9cdb8].map(rgb), WALL_CAP = rgb(0xb9b4aa), METAL = [0x4a5157, 0x3f5a48, 0x5a5048].map(rgb);
const BOARDS = [0xece8de, 0xa77b52, 0x8f8272, 0x5f7c58, 0x7d8b92].map(rgb), POSTS = [0x7a5a3c, 0x6a625a].map(rgb), GATE_WOOD = rgb(0x8a6a4a);
/** A plot's colours, one choice of each (`colour` its seed): render, metal, boards, timber posts,
 *  and whether its post-and-rail fence is timber. */
function colours(colour: number) {
  const pick = <T,>(list: readonly T[], salt: number) => list[Math.floor(hash(colour, salt) * list.length) % list.length];
  return { render: pick(RENDERS, 1), metal: pick(METAL, 2), board: pick(BOARDS, 3), post: pick(POSTS, 5), timber: hash(colour, 4) < .6 };
}
const DRIVES = [rgb(0xa9a59b), rgb(0x9c9489)], GRAVEL = rgb(0xa39a88), SOIL = rgb(0x6b5238), ROWS = [rgb(0x5d8f36), rgb(0x6e9a3c)];
const SHEDS = [0x8a6a4a, 0x9a8f80, 0x6f7a6a].map(rgb), SHED_ROOF = [0x5a5550, 0x8e6254].map(rgb), GLASS = rgb(0xb4d0d2), GLASS_FRAME = rgb(0xe8ebe8);

function hash(a: number, b: number, seed = 0): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x2f6b3c1d);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

// ─── plane geometry ─────────────────────────────────────────────────

/** A convex polygon (x, z interleaved, positive signed area) whose edge i (vertex i to i + 1)
 *  came from the half-plane tagged tags[i]. */
export interface Cell { pts: number[]; tags: number[] }
/** Edge tags: a neighbouring site's id (≥ 0), or one of these. */
export const CAP = -1, STREET = -2, AREA = -3;

/** The part of a convex cell where n · p ≥ d; the new edge along the line takes `tag`. */
export function clipCell(cell: Cell, nx: number, nz: number, d: number, tag: number): Cell {
  const p = cell.pts, n = p.length / 2, pts: number[] = [], tags: number[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, si = nx * p[i * 2] + nz * p[i * 2 + 1] - d, sj = nx * p[j * 2] + nz * p[j * 2 + 1] - d;
    if (si >= 0) { pts.push(p[i * 2], p[i * 2 + 1]); tags.push(cell.tags[i]); }
    if ((si >= 0) !== (sj >= 0)) {
      const t = si / (si - sj);
      pts.push(p[i * 2] + (p[j * 2] - p[i * 2]) * t, p[i * 2 + 1] + (p[j * 2 + 1] - p[i * 2 + 1]) * t);
      // Leaving: the edge from here runs along the cut; entering: along the rest of edge i.
      tags.push(si >= 0 ? tag : cell.tags[i]);
    }
  }
  return { pts, tags };
}

/** Signed area of a ring (positive when counter-clockwise in x, z). */
export function ringArea(r: readonly number[]): number {
  let s = 0;
  for (let i = 0, n = r.length / 2; i < n; i++) { const j = (i + 1) % n; s += r[i * 2] * r[j * 2 + 1] - r[j * 2] * r[i * 2 + 1]; }
  return s / 2;
}

/** Convex hull of ring points (monotone chain), positive signed area. */
export function convexHull(pts: readonly number[]): number[] {
  const n = pts.length / 2, idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => pts[a * 2] - pts[b * 2] || pts[a * 2 + 1] - pts[b * 2 + 1]);
  const cross = (o: number, a: number, b: number) => (pts[a * 2] - pts[o * 2]) * (pts[b * 2 + 1] - pts[o * 2 + 1]) - (pts[a * 2 + 1] - pts[o * 2 + 1]) * (pts[b * 2] - pts[o * 2]);
  const lower: number[] = [], upper: number[] = [];
  for (const i of idx) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], i) <= 1e-9) lower.pop(); lower.push(i); }
  for (let k = idx.length - 1; k >= 0; k--) { const i = idx[k]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], i) <= 1e-9) upper.pop(); upper.push(i); }
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)], out: number[] = [];
  for (const i of hull) out.push(pts[i * 2], pts[i * 2 + 1]);
  return out.length >= 6 ? out : [...pts];
}

/** Closest point on segment a–b to (x, z): its coordinates, the parameter and the distance. */
function onSegment(ax: number, az: number, bx: number, bz: number, x: number, z: number, out: number[]) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz, t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
  out[0] = ax + dx * t; out[1] = az + dz * t; out[2] = t; out[3] = Math.hypot(out[0] - x, out[1] - z);
}
const scratch = [0, 0, 0, 0];

/** Closest points between two convex rings: p on a, q on b, and their distance. */
export function closestPair(a: readonly number[], b: readonly number[]): { px: number; pz: number; qx: number; qz: number; d: number } {
  let best = { px: 0, pz: 0, qx: 0, qz: 0, d: Infinity };
  const pass = (u: readonly number[], v: readonly number[], swap: boolean) => {
    const m = v.length / 2;
    for (let i = 0; i < u.length; i += 2) for (let k = 0; k < m; k++) {
      const j = (k + 1) % m;
      onSegment(v[k * 2], v[k * 2 + 1], v[j * 2], v[j * 2 + 1], u[i], u[i + 1], scratch);
      if (scratch[3] < best.d) best = swap ? { px: scratch[0], pz: scratch[1], qx: u[i], qz: u[i + 1], d: scratch[3] } : { px: u[i], pz: u[i + 1], qx: scratch[0], qz: scratch[1], d: scratch[3] };
    }
  };
  pass(a, b, false); pass(b, a, true);
  return best;
}

/** Whether (x, z) lies inside a ring (even-odd). */
export function insideRing(r: readonly number[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, n = r.length / 2, j = n - 1; i < n; j = i++) {
    const zi = r[i * 2 + 1], zj = r[j * 2 + 1];
    if ((zi > z) !== (zj > z) && x < r[j * 2] + (r[i * 2] - r[j * 2]) * (z - zj) / (zi - zj)) inside = !inside;
  }
  return inside;
}

/** The part of s ∈ [0, len] where a + s·u lies within r of segment c–d (a capsule: the line meets
 *  it in one interval), or null. */
export function capsuleSpan(ax: number, az: number, ux: number, uz: number, len: number, cx: number, cz: number, dx: number, dz: number, r: number): [number, number] | null {
  let s0 = Infinity, s1 = -Infinity;
  for (let e = 0; e < 2; e++) {
    const wx = ax - (e ? dx : cx), wz = az - (e ? dz : cz), b = wx * ux + wz * uz, D = b * b - (wx * wx + wz * wz - r * r);
    if (D > 0) { const q = Math.sqrt(D); if (-b - q < s0) s0 = -b - q; if (-b + q > s1) s1 = -b + q; }
  }
  const ex = dx - cx, ez = dz - cz, L = Math.hypot(ex, ez);
  if (L > 1e-9) {
    const tx = ex / L, tz = ez / L;
    let lo = -Infinity, hi = Infinity;
    // Across the segment within r, along it between its ends: two slabs.
    for (const [k0, k1, min, max] of [[-tz * (ax - cx) + tx * (az - cz), -tz * ux + tx * uz, -r, r], [tx * (ax - cx) + tz * (az - cz), tx * ux + tz * uz, 0, L]]) {
      if (Math.abs(k1) < 1e-12) { if (k0 <= min || k0 >= max) hi = -Infinity; continue; }
      const a = (min - k0) / k1, b = (max - k0) / k1;
      lo = Math.max(lo, Math.min(a, b)); hi = Math.min(hi, Math.max(a, b));
    }
    if (lo < hi) { if (lo < s0) s0 = lo; if (hi > s1) s1 = hi; }
  }
  s0 = Math.max(0, s0); s1 = Math.min(len, s1);
  return s0 < s1 ? [s0, s1] : null;
}

/** The parts of s ∈ [0, len] where a + s·u lies inside a ring (even-odd), into `out`. */
function ringSpans(ax: number, az: number, ux: number, uz: number, len: number, r: readonly number[], out: number[]) {
  const hits: number[] = [];
  for (let i = 0, n = r.length / 2; i < n; i++) {
    const j = (i + 1) % n, px = r[i * 2], pz = r[i * 2 + 1], ex = r[j * 2] - px, ez = r[j * 2 + 1] - pz, den = ux * ez - uz * ex;
    if (Math.abs(den) < 1e-12) continue;
    const s = ((px - ax) * ez - (pz - az) * ex) / den, t = ((px - ax) * uz - (pz - az) * ux) / den;
    if (t >= 0 && t < 1) hits.push(s);
  }
  hits.sort((a, b) => a - b);
  for (let k = 0; k + 1 < hits.length; k += 2) { const a = Math.max(0, hits[k]), b = Math.min(len, hits[k + 1]); if (a < b) out.push(a, b); }
}

/** Union of intervals (flat pairs) as sorted, merged pairs. */
function merged(spans: number[]): number[] {
  const idx = Array.from({ length: spans.length / 2 }, (_, i) => i).sort((a, b) => spans[a * 2] - spans[b * 2]), out: number[] = [];
  for (const i of idx) {
    const a = spans[i * 2], b = spans[i * 2 + 1];
    if (out.length && a <= out[out.length - 1]) out[out.length - 1] = Math.max(out[out.length - 1], b); else out.push(a, b);
  }
  return out;
}

/** The interval of the line p + s·u (s along it) inside a convex cell, or null. */
function chord(cell: readonly number[], px: number, pz: number, ux: number, uz: number): [number, number] | null {
  let s0 = -Infinity, s1 = Infinity;
  for (let i = 0, n = cell.length / 2; i < n; i++) {
    const j = (i + 1) % n, ex = cell[j * 2] - cell[i * 2], ez = cell[j * 2 + 1] - cell[i * 2 + 1];
    // Inside: left of each edge (positive area), (e × (p - a)) ≥ 0.
    const num = ex * (pz - cell[i * 2 + 1]) - ez * (px - cell[i * 2]), den = ex * uz - ez * ux;
    if (Math.abs(den) < 1e-12) { if (num < 0) return null; continue; }
    const s = -num / den;
    if (den > 0) s0 = Math.max(s0, s); else s1 = Math.min(s1, s);
  }
  return s0 < s1 ? [s0, s1] : null;
}

// ─── sites and plots (the route world's, the same from every chunk) ───

/** What a building (or group of touching ones) is to the plots: a house with a plot of its own,
 *  a building that bounds plots (blocks, churches, a house with no street near), or an outbuilding. */
export const enum Role { Plot = 0, Bound, Out }
/** The street a site fronts: the segment nearest its walls, the closest points on the line (c) and
 *  on the walls (p), and their distance. */
interface Frontage { line: StreetLine; seg: number; cx: number; cz: number; px: number; pz: number; d: number }
export interface Site { id: number; members: number[]; hull: number[]; cx: number; cz: number; area: number; box: [number, number, number, number];
  /** Its role (`roleOf`) and the street it fronts, decided when first asked. */
  role?: Role; front?: Frontage | null;
  /** Half-planes of the streets round it (nx, nz, d: keep n · p ≥ d), made once. */
  streets?: number[];
  /** Buildings round it, nearest first (index, box gap), as far as its cell can reach. */
  near?: number[] }
/** A house's plot: its cell, the frame it was laid out in (origin on its street's centre line,
 *  f toward the house, t along the street), the front line's f, the house's extent in the frame. */
export interface Plot {
  site: Site; cell: Cell; area: number;
  ox: number; oz: number; fx: number; fz: number; tx: number; tz: number;
  front: number; ht0: number; ht1: number; hf0: number; hf1: number;
  /** The street it fronts (the segment nearest the house), and whether the layout maps a sidewalk
   *  on its side (1), maps none (0) or has no word on it (-1: the class rule in town). */
  line: StreetLine; seg: number; walk: -1 | 0 | 1;
  /** Mapped outbuildings standing in the plot. */
  outbuildings: number[];
  seed: number;
}

interface Cache {
  /** The worker's city-block paving test, set before any site is made. */
  paved?: (x: number, z: number) => number;
  sites: Map<number, Site>; plots: Map<number, Plot | null>; grid: Map<number, number[]>; hulls: (number[] | undefined)[];
  /** Each building's box: x0, z0, x1, z1; the last query each was returned by (`buildingsIn`). */
  boxes: Float64Array; seen: Uint32Array; stamp: number;
  /** Closest pairs between sites, by the lower id and the higher. */
  pairs: Map<number, { px: number; pz: number; qx: number; qz: number; d: number }>;
  /** Area and water outlines per AREA_CELL cell (built as asked): x0, z0, x1, z1, owner (areas ≥ 0, water -1 - index). */
  edges: Map<number, number[]>; areaBoxes: [number, number, number, number, number][] | null;
  /** Street and path segments per SEG_CELL cell (built as asked, padded by SEG_PAD): the line and the segment's end index. */
  segments: Map<number, { lines: StreetLine[]; index: number[] }>;
}
const caches = new WeakMap<WorldField, Cache>();
const CELL = 64, AREA_CELL = 128, SEG_CELL = 32, SEG_PAD = 14;
const key = (i: number, j: number) => (i + 32768) * 65536 + (j + 32768);

function cacheOf(field: WorldField): Cache {
  let c = caches.get(field);
  if (c) return c;
  c = { sites: new Map(), plots: new Map(), grid: new Map(), hulls: [], boxes: new Float64Array(field.world.buildings.length * 4), seen: new Uint32Array(field.world.buildings.length), stamp: 0, pairs: new Map(), edges: new Map(), areaBoxes: null, segments: new Map() };
  field.world.buildings.forEach((b, i) => {
    const [minX, minZ, maxX, maxZ] = boxOf(b.ring);
    c!.boxes[i * 4] = minX; c!.boxes[i * 4 + 1] = minZ; c!.boxes[i * 4 + 2] = maxX; c!.boxes[i * 4 + 3] = maxZ;
    for (let x = Math.floor(minX / CELL); x <= Math.floor(maxX / CELL); x++) for (let z = Math.floor(minZ / CELL); z <= Math.floor(maxZ / CELL); z++) { const k = key(x, z); let list = c!.grid.get(k); if (!list) c!.grid.set(k, list = []); list.push(i); }
  });
  caches.set(field, c);
  return c;
}
/** Buildings whose box touches a box, each once (in no particular order). */
function buildingsIn(c: Cache, minX: number, minZ: number, maxX: number, maxZ: number): number[] {
  const out: number[] = [], b = c.boxes, stamp = ++c.stamp;
  for (let x = Math.floor(minX / CELL); x <= Math.floor(maxX / CELL); x++) for (let z = Math.floor(minZ / CELL); z <= Math.floor(maxZ / CELL); z++) {
    const list = c.grid.get(key(x, z));
    if (list) for (const i of list) if (c.seen[i] !== stamp && b[i * 4] <= maxX && b[i * 4 + 2] >= minX && b[i * 4 + 1] <= maxZ && b[i * 4 + 3] >= minZ) { c.seen[i] = stamp; out.push(i); }
  }
  return out;
}
function hullOf(field: WorldField, c: Cache, i: number): number[] { return c.hulls[i] ??= convexHull(field.world.buildings[i].ring); }
const boxOf = (r: readonly number[]): [number, number, number, number] => {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (let k = 0; k < r.length; k += 2) { const x = r[k], z = r[k + 1]; if (x < minX) minX = x; if (x > maxX) maxX = x; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z; }
  return [minX, minZ, maxX, maxZ];
};
/** Distance between two boxes (0 when they overlap). */
const boxGap = (a: readonly number[], b: readonly number[]) => Math.hypot(Math.max(0, a[0] - b[2], b[0] - a[2]), Math.max(0, a[1] - b[3], b[1] - a[3]));
/** Houses (a garage-sized shed too) join their neighbours; a church or a fortification never. */
const joins = (b: WorldBuilding) => (b.kind === BuildingKind.House || b.kind === BuildingKind.Shed) && !b.worship && !b.fort;

/** The site a building belongs to (touching houses are one site, named by its lowest index). */
export function siteOf(field: WorldField, i: number): Site {
  const c = cacheOf(field);
  let site = c.sites.get(i);
  if (site) return site;
  const world = field.world, members = [i];
  if (joins(world.buildings[i])) for (let k = 0; k < members.length && members.length < 64; k++) {
    const h = hullOf(field, c, members[k]), [x0, z0, x1, z1] = boxOf(h);
    for (const j of buildingsIn(c, x0 - TOUCH, z0 - TOUCH, x1 + TOUCH, z1 + TOUCH)) if (!members.includes(j) && joins(world.buildings[j]) && boxGap([x0, z0, x1, z1], boxOf(hullOf(field, c, j))) < TOUCH && closestPair(h, hullOf(field, c, j)).d < TOUCH) members.push(j);
  }
  members.sort((a, b) => a - b);
  const points: number[] = [];
  let area = 0;
  for (const m of members) { points.push(...world.buildings[m].ring); area += Math.abs(ringArea(world.buildings[m].ring)); }
  const hull = members.length > 1 ? convexHull(points) : hullOf(field, c, i);
  let cx = 0, cz = 0;
  for (let k = 0; k < hull.length; k += 2) { cx += hull[k]; cz += hull[k + 1]; }
  cx /= hull.length / 2; cz /= hull.length / 2;
  site = { id: members[0], members, hull, cx, cz, area, box: boxOf(hull) };
  for (const m of members) c.sites.set(m, site);
  return site;
}

/** The street a site fronts: the nearest street line (FRONTS) within FRONT_REACH of its walls.
 *  Looked for near first: found within FRONT_NEAR of its walls (edge distance), nothing farther can be nearer. */
function frontage(field: WorldField, site: Site): Frontage | null {
  const near = frontageWithin(field, site, FRONT_NEAR + FRONT_HALF_MAX);
  return near && near.edge <= FRONT_NEAR ? near.front : frontageWithin(field, site, FRONT_REACH + 8)?.front ?? null;
}
/** Wider streets than this (half their carriageway) are not looked for near first (m). */
const FRONT_NEAR = 10, FRONT_HALF_MAX = 10;
function frontageWithin(field: WorldField, site: Site, r: number): { front: Frontage; edge: number } | null {
  const [x0, z0, x1, z1] = site.box, hull = site.hull, m = hull.length / 2;
  let best: Frontage | null = null, bestEdge = FRONT_REACH;
  segmentsNear(field, cacheOf(field), x0 - r + SEG_PAD, z0 - r + SEG_PAD, x1 + r - SEG_PAD, z1 + r - SEG_PAD, (line, s) => {
    if (!FRONTS(line)) return;
    const half = line.width / 2;
    {
      const ax = line.x[s - 1], az = line.z[s - 1], bx = line.x[s], bz = line.z[s];
      const gx = Math.max(0, (ax > bx ? bx : ax) - x1, x0 - (ax > bx ? ax : bx)), gz = Math.max(0, (az > bz ? bz : az) - z1, z0 - (az > bz ? az : bz));
      if (gx > r || gz > r || Math.hypot(gx, gz) - half >= bestEdge) return;
      // Closest pair between the segment and the hull.
      for (let k = 0; k < m; k++) {
        onSegment(ax, az, bx, bz, hull[k * 2], hull[k * 2 + 1], scratch);
        if (scratch[3] - half < bestEdge) { bestEdge = scratch[3] - half; best = { line, seg: s - 1, cx: scratch[0], cz: scratch[1], px: hull[k * 2], pz: hull[k * 2 + 1], d: scratch[3] }; }
      }
      for (let e = 0; e < 2; e++) {
        const x = e ? bx : ax, z = e ? bz : az;
        for (let k = 0; k < m; k++) {
          const j = (k + 1) % m;
          onSegment(hull[k * 2], hull[k * 2 + 1], hull[j * 2], hull[j * 2 + 1], x, z, scratch);
          if (scratch[3] - half < bestEdge) { bestEdge = scratch[3] - half; best = { line, seg: s - 1, cx: x, cz: z, px: scratch[0], pz: scratch[1], d: scratch[3] }; }
        }
      }
    }
  });
  return best ? { front: best, edge: bestEdge } : null;
}

/** How far a street's paved band reaches on the side of (x, z), from its centre line: the
 *  sidewalk (mapped, else the class width) and a cycle track beside the kerb (m). */
export function bandReach(line: StreetLine, seg: number, x: number, z: number): number {
  const i = Math.max(0, Math.min(line.x.length - 2, seg)), dx = line.x[i + 1] - line.x[i], dz = line.z[i + 1] - line.z[i];
  const side = -dz * (x - line.x[i]) + dx * (z - line.z[i]) >= 0 ? 1 : -1, k = side > 0 ? 2 : 0;
  const w = line.sec?.[i]?.walk, track = line.track?.[side > 0 ? 1 : 0] ?? 0, mapped = w && w[k] >= 0 ? Math.max(w[k + 1], track) : -1;
  return line.width / 2 + (mapped >= 0 ? mapped : track + (SIDEWALK_WIDTH[line.kind as RoadKind] ?? 0));
}

/** Whether a site bounds plots, has one, or is an outbuilding (see the header). */
export function roleOf(field: WorldField, site: Site): Role { return site.role ??= decideRole(field, cacheOf(field), site); }
function decideRole(field: WorldField, c: Cache, site: Site): Role {
  const world = field.world, first = world.buildings[site.id];
  site.front = null;
  if (!joins(first) || site.members.some(m => !joins(world.buildings[m]))) return Role.Bound;
  if (site.area < OUTBUILDING) return Role.Out;
  if (c.paved && c.paved(site.cx, site.cz) > PAVED_BLOCKS) return Role.Bound;
  const front = site.front = frontage(field, site);
  if (!front) return Role.Bound;
  // Behind another building from its street (a barn behind the house, a second row): three rays
  // from the house toward the street; the middle one blocked, or both outer ones, is behind.
  const ux = front.cx - front.px, uz = front.cz - front.pz, ul = Math.hypot(ux, uz) || 1, fx = ux / ul, fz = uz / ul, tx = -fz, tz = fx;
  let w0 = Infinity, w1 = -Infinity;
  for (let k = 0; k < site.hull.length; k += 2) { const t = (site.hull[k] - site.cx) * tx + (site.hull[k + 1] - site.cz) * tz; w0 = Math.min(w0, t); w1 = Math.max(w1, t); }
  const reach = Math.hypot(front.cx - site.cx, front.cz - site.cz) - bandReach(front.line, front.seg, site.cx, site.cz);
  // Buildings in the corridor toward the street (big enough to be houses themselves).
  const [bx0, bz0, bx1, bz1] = boxOf([site.cx + tx * w0, site.cz + tz * w0, site.cx + tx * w1, site.cz + tz * w1, front.cx + tx * w0, front.cz + tz * w0, front.cx + tx * w1, front.cz + tz * w1]);
  const blockers = buildingsIn(c, bx0, bz0, bx1, bz1).filter(j => !site.members.includes(j) && Math.abs(ringArea(world.buildings[j].ring)) >= OUTBUILDING);
  if (!blockers.length) return Role.Plot;
  const blocked = (off: number) => {
    const sx = site.cx + tx * off, sz = site.cz + tz * off;
    for (let d = 1; d < reach; d += 1.5) {
      const x = sx + fx * d, z = sz + fz * d;
      if (insideRing(site.hull, x, z)) continue;
      for (const j of blockers) if (insideRing(world.buildings[j].ring, x, z)) return true;
    }
    return false;
  };
  if (blocked(0) || (blocked(w0 * .6) && blocked(w1 * .6))) return Role.Out;
  return Role.Plot;
}

/** Outline segments of land uses and water near a box, from per-cell lists built as asked. */
function edgesNear(field: WorldField, c: Cache, minX: number, minZ: number, maxX: number, maxZ: number, visit: (x0: number, z0: number, x1: number, z1: number, owner: number) => void) {
  if (!c.areaBoxes) {
    c.areaBoxes = [];
    field.world.areas.forEach((a, i) => { if (a.kind === AreaKind.Residential || OTHER_USES.has(a.kind)) c.areaBoxes!.push([...boxOf(a.rings.flat()), i]); });
    field.world.water.forEach((a, i) => c.areaBoxes!.push([...boxOf(a.rings.flat()), -1 - i]));
  }
  for (let i = Math.floor(minX / AREA_CELL); i <= Math.floor(maxX / AREA_CELL); i++) for (let j = Math.floor(minZ / AREA_CELL); j <= Math.floor(maxZ / AREA_CELL); j++) {
    const k = key(i, j);
    let list = c.edges.get(k);
    if (!list) {
      list = [];
      const x0 = i * AREA_CELL, z0 = j * AREA_CELL, x1 = x0 + AREA_CELL, z1 = z0 + AREA_CELL;
      for (const b of c.areaBoxes) {
        if (b[0] > x1 || b[2] < x0 || b[1] > z1 || b[3] < z0) continue;
        const rings = b[4] >= 0 ? field.world.areas[b[4]].rings : field.world.water[-1 - b[4]].rings;
        for (const r of rings) for (let e = 0, n = r.length / 2; e < n; e++) {
          const q = (e + 1) % n, ax = r[e * 2], az = r[e * 2 + 1], bx = r[q * 2], bz = r[q * 2 + 1];
          if ((ax < bx ? ax : bx) <= x1 && (ax > bx ? ax : bx) >= x0 && (az < bz ? az : bz) <= z1 && (az > bz ? az : bz) >= z0) list.push(ax, az, bx, bz, b[4]);
        }
      }
      c.edges.set(k, list);
    }
    for (let e = 0; e < list.length; e += 5) {
      const ax = list[e], az = list[e + 1], bx = list[e + 2], bz = list[e + 3];
      if ((ax < bx ? ax : bx) <= maxX && (ax > bx ? ax : bx) >= minX && (az < bz ? az : bz) <= maxZ && (az > bz ? az : bz) >= minZ) visit(ax, az, bx, bz, list[e + 4]);
    }
  }
}

/** The plot of a site, or null (not a plot site, no street near, too small). */
export function plotOf(field: WorldField, site: Site): Plot | null {
  const c = cacheOf(field);
  if (c.plots.has(site.id)) return c.plots.get(site.id)!;
  const plot = roleOf(field, site) === Role.Plot ? layOut(field, c, site) : null;
  c.plots.set(site.id, plot);
  return plot;
}

/** Whether a site bounds its neighbours' plots: every building but an outbuilding. */
export function bounds(field: WorldField, site: Site): boolean { return roleOf(field, site) !== Role.Out; }

/** The closest points of two sites' hulls (p on a), cached by the pair. */
function pairOf(c: Cache, a: Site, b: Site) {
  const k = a.id < b.id ? a.id * 400003 + b.id : b.id * 400003 + a.id;
  let pair = c.pairs.get(k);
  if (!pair) { pair = closestPair(a.id < b.id ? a.hull : b.hull, a.id < b.id ? b.hull : a.hull); c.pairs.set(k, pair); }
  return a.id < b.id ? pair : { px: pair.qx, pz: pair.qz, qx: pair.px, qz: pair.pz, d: pair.d };
}

/** A site's centre lies within this of any of its buildings' vertices (m). */
const PLOT_SLACK = 60;

function layOut(field: WorldField, c: Cache, site: Site): Plot | null {
  roleOf(field, site);
  const front = site.front;
  if (!front) return null;
  let fx = front.px - front.cx, fz = front.pz - front.cz;
  const fl = Math.hypot(fx, fz);
  if (fl < .5) return null;
  fx /= fl; fz /= fl;
  const tx = -fz, tz = fx, ox = front.cx, oz = front.cz, hull = site.hull;
  let ht0 = Infinity, ht1 = -Infinity, hf0 = Infinity, hf1 = -Infinity;
  for (let k = 0; k < hull.length; k += 2) {
    const t = (hull[k] - ox) * tx + (hull[k + 1] - oz) * tz, f = (hull[k] - ox) * fx + (hull[k + 1] - oz) * fz;
    ht0 = Math.min(ht0, t); ht1 = Math.max(ht1, t); hf0 = Math.min(hf0, f); hf1 = Math.max(hf1, f);
  }
  const frontF = bandReach(front.line, front.seg, site.cx, site.cz) + FRONT_BACK;
  const back = Math.min(frontF + DEPTH_MAX, Math.max(hf1 + BACK_MAX, frontF + 12));
  const P = (t: number, f: number) => [ox + tx * t + fx * f, oz + tz * t + fz * f];
  // The frame's box (t across, f deep), counter-clockwise in x, z.
  const corners = [P(ht0 - SIDE_MAX, 0), P(ht1 + SIDE_MAX, 0), P(ht1 + SIDE_MAX, back), P(ht0 - SIDE_MAX, back)].flat();
  let cell: Cell = ringArea(corners) > 0 ? { pts: corners, tags: [CAP, CAP, CAP, CAP] } : { pts: [corners[6], corners[7], corners[4], corners[5], corners[2], corners[3], corners[0], corners[1]], tags: [CAP, CAP, CAP, CAP] };
  // Streets: each keeps the plot behind its band on the house's side (the line's closest point to
  // the house sets the cut). A line whose closest point is an end cuts only where it continues into
  // another whose closest point is that same end (the outside of a bend); a street ending short of
  // the house, or a piece continuing into one the house faces, leaves it to the others.
  if (!site.streets) {
    const [bx0, bz0, bx1, bz1] = boxOf(cell.pts), cuts: { x: number; z: number; d: number; reach: number; end: number }[] = [];
    const best = new Map<StreetLine, { d: number; x: number; z: number; s: number; end: number }>();
    segmentsNear(field, c, bx0 - 6, bz0 - 6, bx1 + 6, bz1 + 6, (line, s) => {
      if (!FRONTS(line)) return;
      const ax = line.x[s - 1], az = line.z[s - 1], ex = line.x[s], ez = line.z[s], last = line.x.length - 1;
      if ((ax < ex ? ax : ex) > bx1 + 20 || (ax > ex ? ax : ex) < bx0 - 20 || (az < ez ? az : ez) > bz1 + 20 || (az > ez ? az : ez) < bz0 - 20) return;
      onSegment(ax, az, ex, ez, site.cx, site.cz, scratch);
      const known = best.get(line);
      if (!known || scratch[3] < known.d) best.set(line, { d: scratch[3], x: scratch[0], z: scratch[1], s: s - 1, end: s === 1 && scratch[2] < 1e-3 ? 0 : s === last && scratch[2] > 1 - 1e-3 ? 1 : -1 });
    });
    for (const [line, b] of best) if (b.d >= .5) cuts.push({ x: b.x, z: b.z, d: b.d, reach: Math.min(bandReach(line, b.s, site.cx, site.cz) + FRONT_BACK, b.d - 1), end: b.end });
    site.streets = [];
    for (let k = 0; k < cuts.length; k++) {
      const u = cuts[k];
      if (u.end >= 0 && !cuts.some((v, j) => j !== k && v.end >= 0 && Math.hypot(v.x - u.x, v.z - u.z) < .05)) continue;
      const nx = (site.cx - u.x) / u.d, nz = (site.cz - u.z) / u.d;
      site.streets.push(nx, nz, nx * u.x + nz * u.z + u.reach);
    }
  }
  for (let k = 0; k < site.streets.length && cell.pts.length >= 6; k += 3) cell = clipCell(cell, site.streets[k], site.streets[k + 1], site.streets[k + 2], STREET);
  if (cell.pts.length < 6) return null;
  // Neighbours: every other building that bounds plots, split on the bisector of the closest
  // points; nearest first, until the next is twice as far from the house as any corner of the
  // cell (a bisector lies half the pair's distance from the house: it cannot cut the cell).
  const seen = new Set<number>([site.id]), m = hull.length / 2;
  const reachOf = () => {
    let r = 0;
    for (let k = 0; k < cell.pts.length; k += 2) {
      let d = Infinity;
      for (let e = 0; e < m; e++) { const q = (e + 1) % m; onSegment(hull[e * 2], hull[e * 2 + 1], hull[q * 2], hull[q * 2 + 1], cell.pts[k], cell.pts[k + 1], scratch); if (scratch[3] < d) d = scratch[3]; }
      if (d > r) r = d;
    }
    return r;
  };
  let radius = reachOf();
  if (!site.near) {
    const r = 2 * radius, b = site.box, list: number[] = [], gaps: number[] = [];
    for (const j of buildingsIn(c, b[0] - r, b[1] - r, b[2] + r, b[3] + r)) {
      const gap = Math.hypot(Math.max(0, c.boxes[j * 4] - b[2], b[0] - c.boxes[j * 4 + 2]), Math.max(0, c.boxes[j * 4 + 1] - b[3], b[1] - c.boxes[j * 4 + 3]));
      if (gap <= r && !site.members.includes(j)) { list.push(j); gaps[j] = gap; }
    }
    list.sort((a, q) => gaps[a] - gaps[q] || a - q);
    site.near = list.flatMap(j => [j, gaps[j]]);
  }
  for (let k = 0; k < site.near.length; k += 2) {
    const j = site.near[k], gap = site.near[k + 1];
    if (gap > 2 * radius) break;
    const other = siteOf(field, j);
    if (seen.has(other.id)) continue;
    seen.add(other.id);
    if (!bounds(field, other)) continue;
    const pair = pairOf(c, site, other);
    if (pair.d < .05 || pair.d > 2 * radius) continue;
    const nx = (pair.px - pair.qx) / pair.d, nz = (pair.pz - pair.qz) / pair.d;
    cell = clipCell(cell, nx, nz, nx * (pair.px + pair.qx) / 2 + nz * (pair.pz + pair.qz) / 2, other.id);
    if (cell.pts.length < 6) return null;
    if (cell.tags.includes(other.id)) radius = reachOf();
  }
  // Other land uses and water: the plot stops short of them; its own residential area it keeps inside.
  const [cx0, cz0, cx1, cz1] = boxOf(cell.pts);
  const nearest = new Map<number, { d: number; x: number; z: number }>(), inner: { x: number; z: number; d: number; a: number }[] = [];
  edgesNear(field, c, cx0, cz0, cx1, cz1, (ax, az, ex, ez, owner) => {
    onSegment(ax, az, ex, ez, site.cx, site.cz, scratch);
    const known = nearest.get(owner);
    if (!known || scratch[3] < known.d) nearest.set(owner, { d: scratch[3], x: scratch[0], z: scratch[1] });
    if (owner >= 0 && scratch[2] > 1e-3 && scratch[2] < 1 - 1e-3) inner.push({ x: scratch[0], z: scratch[1], d: scratch[3], a: owner });
  });
  const insideArea = new Map<number, boolean>();
  const within = (k: number) => { let v = insideArea.get(k); if (v === undefined) { v = (k >= 0 ? field.world.areas[k] : field.world.water[-1 - k]).rings.reduce((acc, r) => acc !== insideRing(r, site.cx, site.cz), false); insideArea.set(k, v); } return v; };
  for (const [k, p] of nearest) {
    if (p.d < 1 || (k >= 0 && field.world.areas[k].kind === AreaKind.Residential) || within(k)) continue;
    cell = clipCell(cell, (site.cx - p.x) / p.d, (site.cz - p.z) / p.d, (site.cx - p.x) / p.d * p.x + (site.cz - p.z) / p.d * p.z + AREA_GAP, AREA);
    if (cell.pts.length < 6) return null;
  }
  // Inside its residential area: its outline's edges facing the house bound the plot.
  for (const p of inner) if (p.d >= 1 && field.world.areas[p.a].kind === AreaKind.Residential && within(p.a)) {
    cell = clipCell(cell, (site.cx - p.x) / p.d, (site.cz - p.z) / p.d, (site.cx - p.x) / p.d * p.x + (site.cz - p.z) / p.d * p.z, AREA);
    if (cell.pts.length < 6) return null;
  }
  // A land use's edge in front of the house, facing its street (a mapped grass verge or a park strip
  // along the street), is the plot's street front.
  for (let i = 0, n = cell.pts.length / 2; i < n; i++) {
    if (cell.tags[i] !== AREA) continue;
    const j = (i + 1) % n, ax = cell.pts[i * 2], az = cell.pts[i * 2 + 1], bx = cell.pts[j * 2], bz = cell.pts[j * 2 + 1], l = Math.hypot(bx - ax, bz - az) || 1;
    const mid = ((ax + bx) / 2 - ox) * fx + ((az + bz) / 2 - oz) * fz, facing = -((bz - az) / l * fx - (bx - ax) / l * fz);
    if (mid < (hf0 + hf1) / 2 && facing > .6) cell.tags[i] = STREET;
  }
  const area = ringArea(cell.pts);
  if (area < PLOT_MIN || !cell.tags.includes(STREET)) return null;
  // Mapped outbuildings standing in it.
  const [px0, pz0, px1, pz1] = boxOf(cell.pts), outbuildings: number[] = [];
  for (const j of buildingsIn(c, px0, pz0, px1, pz1)) {
    if (site.members.includes(j)) continue;
    const h = hullOf(field, c, j);
    let x = 0, z = 0; for (let k = 0; k < h.length; k += 2) { x += h[k]; z += h[k + 1]; }
    if (insideRing(cell.pts, x / (h.length / 2), z / (h.length / 2)) && !bounds(field, siteOf(field, j))) outbuildings.push(j);
  }
  const sec = front.line.sec?.[front.seg], side = -(front.line.z[front.seg + 1] - front.line.z[front.seg]) * (site.cx - front.line.x[front.seg]) + (front.line.x[front.seg + 1] - front.line.x[front.seg]) * (site.cz - front.line.z[front.seg]) >= 0 ? 1 : -1;
  const walk = sec?.walk, k = side > 0 ? 2 : 0;
  return { site, cell, area, ox, oz, fx, fz, tx, tz, front: frontF, ht0, ht1, hf0, hf1, line: front.line, seg: front.seg, walk: walk && walk[k] >= 0 ? (walk[k + 1] > walk[k] ? 1 : 0) : -1, outbuildings, seed: field.world.buildings[site.id].seed };
}

/** The plots of houses standing in a box whose centre `keep` accepts (a building is looked at when
 *  `keep` passes within PLOT_SLACK of it: its site's own centre decides, the same from every chunk). */
export function plotsIn(field: WorldField, minX: number, minZ: number, maxX: number, maxZ: number, keep: (x: number, z: number, slack?: number) => boolean = () => true): Plot[] {
  const c = cacheOf(field), seen = new Set<number>(), out: Plot[] = [];
  for (const i of buildingsIn(c, minX, minZ, maxX, maxZ)) {
    const b = field.world.buildings[i];
    if (!joins(b)) continue;
    const site = c.sites.get(i) ?? (keep(b.ring[0], b.ring[1], PLOT_SLACK) ? siteOf(field, i) : null);
    if (!site || seen.has(site.id)) continue;
    seen.add(site.id);
    if (!keep(site.cx, site.cz) || roleOf(field, site) !== Role.Plot) continue;
    const plot = plotOf(field, site);
    if (plot) out.push(plot);
  }
  return out;
}

// ─── what stands on a plot ──────────────────────────────────────────

/** A strip on the ground: centre line from (ax, az) to (bx, bz), half width. */
export interface Strip { ax: number; az: number; bx: number; bz: number; half: number }
/** A fence run: a straight piece along a plot line, with its style and the side its body keeps to. */
export interface Run { ax: number; az: number; bx: number; bz: number; style: number; side: boolean; nx: number; nz: number; color: number }
export interface Layout {
  plot: Plot; front: number; sideStyle: number; colour: number;
  /** Near enough the ride for its garden (side fences, shed, patch, trees): its trees replace the land cover's. */
  garden: boolean;
  drive: (Strip & { gravel: boolean; mouth: number }) | null;
  gate: { x: number; z: number; ux: number; uz: number; nx: number; nz: number } | null;
  runs: Run[];
  shed: { x: number; z: number; ux: number; uz: number; w: number; d: number; glass: boolean } | null;
  patch: { x: number; z: number; ux: number; uz: number; w: number; d: number } | null;
  trees: { x: number; z: number; kind: WorldAssetKind | Variant; scale: number }[];
}
/** What the plot layout needs to know of the chunk. */
export interface PlotContext {
  x0: number; z0: number; size: number;
  /** Rendered ground height (the chunk's triangles, beyond it its neighbour's). */
  ground: (x: number, z: number) => number;
  /** Surface height and up-normal inside the chunk (for trees). */
  surface: (x: number, z: number) => { y: number; ny: number };
  /** Distance beyond the ridden asphalt's edge within `reach` (Infinity beyond). */
  rideEdge: (x: number, z: number, reach: number) => number;
  /** Town ground (sidewalk bands are paved there). */
  town: (x: number, z: number) => boolean;
  /** City-block paving 0–1 (no gardens on paved blocks). */
  paved?: (x: number, z: number) => number;
}

/** Ground a fence, a drive or a garden thing may take at (x, z): off every street, path and track
 *  (and in town their sidewalk bands), off the ride, streams, water and buildings, by `pad` (m). */
export function freeGround(field: WorldField, ctx: Pick<PlotContext, "rideEdge" | "town">, x: number, z: number, pad: number, buildings = true): boolean {
  return field.roadEdge(x, z, pad + 2) >= pad && field.pavedEdge(x, z, pad + 2, ctx.town) >= pad && ctx.rideEdge(x, z, pad + 2) >= pad + .3
    && field.streamEdge(x, z, pad + 2) >= pad + .3 && field.waterLevelAt(x, z) === undefined && (!buildings || !field.inBuilding(x, z));
}

/**
 * Where a straight run from (ax, az) to (bx, bz) may not go, as merged intervals of the distance
 * along it: `pad` from every street and path (with the band `freeGround` keeps: sidewalks in town,
 * the clearance round tracks and rails), the ride, streams and water; within `wall` of a building
 * (checked `wall` either side of the run as well); and the `extra` strips. A drive's mouth (`mouth`)
 * only stops at a carriageway's or path's edge. Exact for streets, paths, strips and buildings;
 * streams, water and the ride are sampled every half metre, where any is near.
 */
export function blockedSpans(field: WorldField, ctx: Pick<PlotContext, "rideEdge" | "town">, ax: number, az: number, bx: number, bz: number, pad: number, wall: number, extra: readonly Strip[] = [], mouth = false): number[] {
  const len = Math.hypot(bx - ax, bz - az);
  if (len < 1e-6) return [];
  const ux = (bx - ax) / len, uz = (bz - az) / len, spans: number[] = [], add = (s: [number, number] | null) => { if (s) spans.push(s[0], s[1]); };
  const x0 = Math.min(ax, bx), z0 = Math.min(az, bz), x1 = Math.max(ax, bx), z1 = Math.max(az, bz), mx = (ax + bx) / 2, mz = (az + bz) / 2, town = !mouth && ctx.town(mx, mz);
  const c = cacheOf(field);
  segmentsNear(field, c, x0, z0, x1, z1, (line, i) => {
    const path = line.unpaved || line.kind >= RoadKind.Path, street = !line.rail && !path;
    if (mouth && (line.rail || line.bridge)) return;
    {
      const cx = line.x[i - 1], cz = line.z[i - 1], dx = line.x[i], dz = line.z[i], bound = line.width / 2 + SEG_PAD;
      if ((cx < dx ? cx : dx) > x1 + bound || (cx > dx ? cx : dx) < x0 - bound || (cz < dz ? cz : dz) > z1 + bound || (cz > dz ? cz : dz) < z0 - bound) return;
      const r = mouth ? (path ? pathHalf(line) : line.width / 2) + pad
        : Math.max(line.width / 2 + (line.rail ? 1.2 : .4), path && !line.rail && !line.bridge ? pathHalf(line) : 0, street && !line.bridge && town ? bandReach(line, i - 1, mx, mz) : 0) + pad;
      if ((cx < dx ? cx : dx) > x1 + r || (cx > dx ? cx : dx) < x0 - r || (cz < dz ? cz : dz) > z1 + r || (cz > dz ? cz : dz) < z0 - r) return;
      add(capsuleSpan(ax, az, ux, uz, len, cx, cz, dx, dz, r));
    }
  });
  for (const s of extra) add(capsuleSpan(ax, az, ux, uz, len, s.ax, s.az, s.bx, s.bz, s.half + pad));
  const px = -uz * wall, pz = ux * wall;
  for (const j of buildingsIn(c, x0 - wall - .1, z0 - wall - .1, x1 + wall + .1, z1 + wall + .1)) {
    const r = field.world.buildings[j].ring, inside: number[] = [];
    ringSpans(ax, az, ux, uz, len, r, inside);
    if (wall > 0) { ringSpans(ax + px, az + pz, ux, uz, len, r, inside); ringSpans(ax - px, az - pz, ux, uz, len, r, inside); }
    for (let k = 0; k < inside.length; k += 2) spans.push(Math.max(0, inside[k] - wall), Math.min(len, inside[k + 1] + wall));
  }
  // Streams, water and the ride: sampled, only where one is near.
  const reach = len / 2 + pad + 3, wet = field.streamEdge(mx, mz, reach) < reach || field.watersNear(x0 - 1, z0 - 1, x1 + 1, z1 + 1).length > 0, ride = ctx.rideEdge(mx, mz, reach + 1) < reach + 1;
  if (wet || ride) {
    const n = Math.ceil(len / .5);
    for (let k = 0; k <= n; k++) {
      const s = len * k / n, x = ax + ux * s, z = az + uz * s;
      if ((ride && ctx.rideEdge(x, z, pad + 2) < pad + (mouth ? 0 : .3)) || (wet && (field.streamEdge(x, z, pad + 2) < pad + .3 || field.waterLevelAt(x, z) !== undefined))) spans.push(Math.max(0, s - .26), Math.min(len, s + .26));
    }
  }
  return merged(spans);
}
/** Street, path and rail segments (every one whose box, padded by SEG_PAD, touches a box), from
 *  per-cell lists built as asked; a segment may come more than once. */
function segmentsNear(field: WorldField, c: Cache, minX: number, minZ: number, maxX: number, maxZ: number, visit: (line: StreetLine, i: number) => void) {
  for (let i = Math.floor(minX / SEG_CELL); i <= Math.floor(maxX / SEG_CELL); i++) for (let j = Math.floor(minZ / SEG_CELL); j <= Math.floor(maxZ / SEG_CELL); j++) {
    let cell = c.segments.get(key(i, j));
    if (!cell) { segmentBlock(field, c, Math.floor(i * SEG_CELL / SEG_BLOCK), Math.floor(j * SEG_CELL / SEG_BLOCK)); cell = c.segments.get(key(i, j))!; }
    for (let s = 0; s < cell.index.length; s++) visit(cell.lines[s], cell.index[s]);
  }
}
/** The segment cells of one SEG_BLOCK square, each line's segments sorted into them in one pass. */
const SEG_BLOCK = 128;
function segmentBlock(field: WorldField, c: Cache, bi: number, bj: number) {
  const n = SEG_BLOCK / SEG_CELL, i0 = bi * n, j0 = bj * n, cells: { lines: StreetLine[]; index: number[] }[] = [];
  for (let k = 0; k < n * n; k++) { const cell = { lines: [], index: [] }; cells.push(cell); c.segments.set(key(i0 + (k % n), j0 + Math.floor(k / n)), cell); }
  const x0 = bi * SEG_BLOCK, z0 = bj * SEG_BLOCK;
  for (const line of field.streetsIn(x0 - SEG_PAD, z0 - SEG_PAD, x0 + SEG_BLOCK + SEG_PAD, z0 + SEG_BLOCK + SEG_PAD)) for (let s = 1; s < line.x.length; s++) {
    const ax = line.x[s - 1], az = line.z[s - 1], bx = line.x[s], bz = line.z[s];
    const a = Math.max(i0, Math.floor(((ax < bx ? ax : bx) - SEG_PAD) / SEG_CELL)), b = Math.min(i0 + n - 1, Math.floor(((ax > bx ? ax : bx) + SEG_PAD) / SEG_CELL));
    const e = Math.max(j0, Math.floor(((az < bz ? az : bz) - SEG_PAD) / SEG_CELL)), f = Math.min(j0 + n - 1, Math.floor(((az > bz ? az : bz) + SEG_PAD) / SEG_CELL));
    for (let i = a; i <= b; i++) for (let j = e; j <= f; j++) { const cell = cells[(j - j0) * n + (i - i0)]; cell.lines.push(line); cell.index.push(s); }
  }
}
/** The first blocked distance along a run (len when none). */
const firstBlocked = (spans: readonly number[], len: number) => spans.length ? Math.min(len, spans[0]) : len;

/** A street front stands this far inside its plot's edge: its body keeps to the plot (m). */
const frontInset = (style: number) => (style === Front.Hedge ? HEDGE_HALF : style === Front.Wall ? PILLAR_HALF : POST_HALF) + .02;

/** The front style of a plot: its district favours one (DISTRICT), plots vary round it. */
export function frontStyle(plot: Plot): number {
  const d = hash(Math.floor(plot.site.cx / DISTRICT), Math.floor(plot.site.cz / DISTRICT), 0xf3e), main = Math.floor(d * 4) % 4, r = hash(plot.seed, 0xf1);
  return r < .5 ? main : r < .75 ? (main + 1) % 4 : r < .88 ? (main + 2) % 4 : (main + 3) % 4;
}

/**
 * Lay out one plot: drive, gate, fence runs, shed, patch, trees. `taken`: discs (x, z, r) standing
 * for the street (lamps, street trees, furniture) that a drive's mouth keeps clear of.
 */
export function layoutPlot(field: WorldField, ctx: PlotContext, plot: Plot, taken: readonly number[], near: (site: Site) => boolean = () => true): Layout {
  // Deeper in the plot only where it shows from the ride (`near` says the same of the neighbours).
  const garden = near(plot.site);
  const { fx, fz, tx, tz, ox, oz, cell } = plot, P = (t: number, f: number): [number, number] => [ox + tx * t + fx * f, oz + tz * t + fz * f];
  const F = plot.front, style = frontStyle(plot), seed = plot.seed;
  const sideStyle = style === Front.Hedge ? (hash(seed, 0x51) < .7 ? Side.Hedge : Side.Rails) : hash(seed, 0x52) < .45 ? Side.Hedge : hash(seed, 0x53) < .6 ? Side.Rails : Side.Boards;
  const free = (x: number, z: number, pad: number, buildings = true) => freeGround(field, ctx, x, z, pad, buildings);
  const colour = Math.floor(hash(seed, 0xc0) * 1000);
  const out: Layout = { plot, front: style, sideStyle, colour, garden, drive: null, gate: null, runs: [], shed: null, patch: null, trees: [] };
  const pts = cell.pts, n = pts.length / 2;
  // Its front: the street's front line, or a mapped verge's edge a little farther in; the plot's width just behind it.
  const middle = chord(pts, ...P((plot.ht0 + plot.ht1) / 2, 0), fx, fz), Ff = middle ? Math.max(F, middle[0]) : F;
  const across = chord(pts, ...P(0, Ff + .6), tx, tz);
  const blocked: Strip[] = [];
  // Drive: beside the house where the plot leaves room, hugging the wall; else a pad in a deep front garden.
  if (across) {
    const [a0, a1] = across, left = plot.ht0 - a0, right = a1 - plot.ht1, need = DRIVE_W + DRIVE_WALL + DRIVE_EDGE;
    let t = NaN, f1 = 0;
    const deep = Math.min(plot.hf1, plot.hf0 + Math.max(5, (plot.hf1 - plot.hf0) * .6));
    if (Math.max(left, right) >= need) {
      const onRight = right > left || (right === left && hash(seed, 0xd1) < .5);
      t = onRight ? plot.ht1 + DRIVE_WALL + DRIVE_W / 2 : plot.ht0 - DRIVE_WALL - DRIVE_W / 2; f1 = Math.max(Ff + 5, deep);
    } else if (plot.hf0 - Ff >= PAD_DEPTH && plot.ht1 - plot.ht0 >= DRIVE_W + 1) {
      const onRight = hash(seed, 0xd2) < .5;
      t = onRight ? plot.ht1 - DRIVE_W / 2 - .3 : plot.ht0 + DRIVE_W / 2 + .3; f1 = plot.hf0 - .4;
    }
    // A mapped garage or shed behind in the drive's line: the drive ends at it.
    for (const j of plot.outbuildings) {
      const r = field.world.buildings[j].ring;
      let t0 = Infinity, t1 = -Infinity, g0 = Infinity;
      for (let k = 0; k < r.length; k += 2) { const tt = (r[k] - ox) * tx + (r[k + 1] - oz) * tz, ff = (r[k] - ox) * fx + (r[k + 1] - oz) * fz; t0 = Math.min(t0, tt); t1 = Math.max(t1, tt); g0 = Math.min(g0, ff); }
      if (Number.isFinite(t) && t0 < t && t1 > t && g0 > Ff + 4 && g0 < Ff + 28) f1 = Math.max(f1, g0 - .3);
    }
    const edge = Number.isFinite(t) ? chord(pts, ...P(t, 0), fx, fz) : null;
    if (edge && Math.abs(edge[0] - Ff) < 3) {
      const F0 = edge[0];
      // Within the plot (clear of its sides), and clear of walls, streets and paths along its length.
      // (Its two edges: what lies between them would cross one of them too, streets, paths and walls alike.)
      let end = f1;
      for (const k of [-1, 1]) {
        const o = t + k * (DRIVE_W / 2 + .05), [sx, sz] = P(o, F0), [ex, ez] = P(o, f1), inside = chord(pts, ...P(o, 0), fx, fz);
        end = Math.min(end, inside ? inside[1] : F0, F0 + firstBlocked(blockedSpans(field, ctx, sx, sz, ex, ez, .15, 0), f1 - F0));
        if (!inside || inside[0] > F0 + .3) end = F0;
      }
      if (end - F0 >= 4) {
        // The mouth: on toward the street over the verge, to the sidewalk's back or the carriageway's
        // edge, unless something of the street's stands there (a lamp, a tree, a sign).
        // Where the street's paving ends: a sidewalk's back where one is drawn (mapped, else the
        // class rule in town, as `sidewalkPath`), else the carriageway's edge.
        const walked = plot.walk >= 0 ? plot.walk === 1 : ctx.town(ox, oz) && (SIDEWALK_WIDTH[plot.line.kind as RoadKind] ?? 0) > 0;
        const paving = walked ? F - FRONT_BACK : plot.line.width / 2, reach = F0 - Math.max(paving, F0 - DRIVE_MOUTH);
        let mouth = F0;
        if (reach > .05) {
          let open = reach;
          for (const k of [-1, 1]) {
            const [sx, sz] = P(t + k * DRIVE_W / 2, F0), [ex, ez] = P(t + k * DRIVE_W / 2, F0 - reach);
            open = Math.min(open, firstBlocked(blockedSpans(field, ctx, sx, sz, ex, ez, -.02, 0, [], true), reach));
          }
          // Anything of the street's standing on the mouth (a disc reaching over its width and length): no mouth.
          let clash = false;
          for (let k = 0; k < taken.length && !clash; k += 3) {
            const u = (taken[k] - ox) * tx + (taken[k + 1] - oz) * tz - t, v = (taken[k] - ox) * fx + (taken[k + 1] - oz) * fz;
            clash = Math.abs(u) < DRIVE_W / 2 + taken[k + 2] && v > F0 - open - taken[k + 2] && v < F0 + taken[k + 2];
          }
          mouth = clash ? F0 : F0 - open;
        }
        const [ax, az] = P(t, mouth), [bx, bz] = P(t, end);
        out.drive = { ax, az, bx, bz, half: DRIVE_W / 2, gravel: hash(seed, 0xd3) < .4, mouth: F0 - mouth };
        blocked.push({ ax, az, bx, bz, half: DRIVE_W / 2 + .3 });
      }
    }
    // Gate: in front of the house's middle, clear of the drive.
    let g = Math.max(a0 + 1, Math.min(a1 - 1, (plot.ht0 + plot.ht1) / 2));
    const d = out.drive;
    if (d) { const dt = (d.ax - ox) * tx + (d.az - oz) * tz; if (Math.abs(g - dt) < DRIVE_W / 2 + GATE_W + .4) g = dt + Math.sign(g - dt || 1) * (DRIVE_W / 2 + GATE_W / 2 + .8); }
    const at = chord(pts, ...P(g, 0), fx, fz);
    if (at && Math.abs(at[0] - Ff) < 3 && g - GATE_W / 2 > a0 + .5 && g + GATE_W / 2 < a1 - .5) {
      const [x, z] = P(g, at[0]), flank = (s: number) => { const [fx0, fz0] = P(g + s * (GATE_W / 2 + .6), at[0] + .2); return free(fx0, fz0, .25); };
      if (free(x, z, .2) && flank(-1) && flank(1) && !field.inBuilding(...P(g, at[0] + 1))) {
        out.gate = { x, z, ux: tx, uz: tz, nx: fx, nz: fz };
        // The fence runs up to it: its end posts (pillars) are the gate's. (On the fence's line.)
        const post = style === Front.Wall ? PILLAR_HALF : style === Front.Hedge ? .06 : POST_HALF, lx = x + fx * frontInset(style), lz = z + fz * frontInset(style);
        blocked.push({ ax: lx - tx * GATE_W / 2, az: lz - tz * GATE_W / 2, bx: lx + tx * GATE_W / 2, bz: lz + tz * GATE_W / 2, half: post + (style === Front.Hedge ? .16 : .02) - FENCE_PAD });
      }
    }
  }
  const onBlocked = (x: number, z: number, pad: number) => blocked.some(s => { onSegment(s.ax, s.az, s.bx, s.bz, x, z, scratch); return scratch[3] < s.half + pad; });
  // Fence runs along the plot's lines: every street edge; the front part of each side it shares
  // with another plot (drawn by the lower-numbered plot of the two).
  for (let i = 0; i < n; i++) {
    const tag = cell.tags[i], j = (i + 1) % n;
    let ax = pts[i * 2], az = pts[i * 2 + 1], bx = pts[j * 2], bz = pts[j * 2 + 1];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < PIECE_MIN) continue;
    let side = false;
    if (tag >= 0) {
      const other = siteOf(field, tag);
      if (!garden || roleOf(field, other) !== Role.Plot || !plotOf(field, other) || (tag < plot.site.id && near(other))) continue;
      side = true;
      // From the end nearer the street, part of the way back.
      const fa = (ax - ox) * fx + (az - oz) * fz, fb = (bx - ox) * fx + (bz - oz) * fz;
      if (fb < fa) { [ax, az, bx, bz] = [bx, bz, ax, az]; }
      const run = Math.min(len, Math.max(SIDE_RUN_MIN, Math.min(SIDE_RUN_MAX, len * SIDE_SHARE)));
      bx = ax + (bx - ax) * run / len; bz = az + (bz - az) * run / len;
    } else if (tag !== STREET) continue;
    // The body keeps inside the plot: its inward normal (the cell is counter-clockwise).
    const l = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / l, uz = (bz - az) / l, nx = -uz, nz = ux;
    const inset = side ? 0 : frontInset(style);
    ax += nx * inset; az += nz * inset; bx += nx * inset; bz += nz * inset;
    // The pieces between where it may not go.
    const spans = blockedSpans(field, ctx, ax, az, bx, bz, FENCE_PAD, FENCE_WALL, blocked);
    for (let k = 0, s = 0; k <= spans.length; k += 2) {
      const e = k < spans.length ? spans[k] : l;
      if (e - s >= (side ? SIDE_PIECE_MIN : PIECE_MIN)) out.runs.push({ ax: ax + ux * s, az: az + uz * s, bx: ax + ux * e, bz: az + uz * e, style: side ? sideStyle : style, side, nx, nz, color: colour });
      if (k < spans.length) s = spans[k + 1];
    }
  }
  // A gate hangs between two pieces of its fence: without them (a piece too short, a wall there), none.
  const g = out.gate;
  if (g) {
    const hung = (s: number) => out.runs.some(r => !r.side && [r.ax, r.az, r.bx, r.bz].some((v, i, a) => i % 2 === 0 && Math.abs((v - g.x) * g.ux + (a[i + 1] - g.z) * g.uz - s * (GATE_W / 2 + .3)) < .45 && Math.abs((v - g.x) * g.nx + (a[i + 1] - g.z) * g.nz) < .6));
    if (!hung(-1) || !hung(1)) out.gate = null;
  }
  // Garden: behind the house, if the plot runs on far enough.
  let backF = -Infinity;
  for (let k = 0; k < n; k++) backF = Math.max(backF, (pts[k * 2] - ox) * fx + (pts[k * 2 + 1] - oz) * fz);
  const depth = backF - plot.hf1;
  const inPlot = (x: number, z: number, pad: number) => insideRing(pts, x, z) && edgeDistance(pts, x, z) >= pad;
  const rectFree = (t: number, f: number, w: number, d: number, pad: number) => {
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const [x, z] = P(t + a * (w / 2 + pad), f + b * (d / 2 + pad));
      if (!inPlot(x, z, .8) || !free(x, z, .3) || onBlocked(x, z, .3)) return false;
    }
    return true;
  };
  const backAcross = chord(pts, ...P(0, plot.hf1 + 2), tx, tz);
  let shedT = NaN;
  if (garden && backAcross && depth >= SHED_DEPTH && !plot.outbuildings.length && hash(seed, 0x5ed) < SHED_SHARE) {
    const glass = hash(seed, 0x6a5) < .4, w = glass ? 2.6 : 2.3 + hash(seed, 0x5e1) * .8, d = glass ? 3.6 + hash(seed, 0x5e2) * 1.2 : 2.4 + hash(seed, 0x5e3) * .6;
    const corner = hash(seed, 0x5e4) < .5 ? -1 : 1, f = backF - 1.6 - d / 2;
    const chordAt = chord(pts, ...P(0, f), tx, tz);
    if (chordAt) {
      const t = corner < 0 ? chordAt[0] + 1.4 + w / 2 : chordAt[1] - 1.4 - w / 2, [x, z] = P(t, f);
      if (rectFree(t, f, w, d, .4)) { out.shed = { x, z, ux: tx, uz: tz, w, d, glass }; shedT = t; const [sx, sz] = P(t, f - d / 2), [ex, ez] = P(t, f + d / 2); blocked.push({ ax: sx, az: sz, bx: ex, bz: ez, half: w / 2 + .4 }); }
    }
  }
  if (garden && backAcross && depth >= PATCH_DEPTH && hash(seed, 0xba7) < PATCH_SHARE) {
    const w = 3 + hash(seed, 0xba1) * 1.6, d = 4 + hash(seed, 0xba2) * 3, f = plot.hf1 + Math.max(3, (depth - d) * .55) + d / 2;
    const chordAt = chord(pts, ...P(0, f), tx, tz);
    if (chordAt && chordAt[1] - chordAt[0] > w + 3) {
      // Away from the shed, if there is one.
      const toward = Number.isFinite(shedT) ? (shedT > (chordAt[0] + chordAt[1]) / 2 ? -1 : 1) : hash(seed, 0xba3) < .5 ? -1 : 1;
      const t = toward < 0 ? chordAt[0] + 1.3 + w / 2 : chordAt[1] - 1.3 - w / 2, [x, z] = P(t, f);
      if (f + d / 2 < backF - 1 && rectFree(t, f, w, d, .3)) { out.patch = { x, z, ux: tx, uz: tz, w, d }; const [sx, sz] = P(t, f - d / 2), [ex, ez] = P(t, f + d / 2); blocked.push({ ax: sx, az: sz, bx: ex, bz: ez, half: w / 2 + .3 }); }
    }
  }
  // Garden trees: small fruit trees mostly (the rounded tree, small), now and then a shade tree or a thuja.
  // About as many as the land cover planted there (a tree in one 14 m cell in five): none, one or two.
  const want = garden ? Math.min(3, Math.floor(plot.area / 900 + hash(seed, 0x7e) * 1.1)) : 0;
  for (let k = 0, tries = 0; out.trees.length < want && tries < 8; tries++, k++) {
    const u = hash(seed, 0x700 + k), v = hash(seed, 0x780 + k), f = plot.hf0 + 2 + v * Math.max(1, backF - 2.5 - plot.hf0 - 2);
    const span = chord(pts, ...P(0, f), tx, tz);
    if (!span || span[1] - span[0] < 3.2) continue;
    const t = span[0] + 1.6 + u * (span[1] - span[0] - 3.2), [x, z] = P(t, f), r = hash(seed, 0x7a0 + k);
    const kind: WorldAssetKind | Variant = r < .72 ? ROUNDED : r < .88 ? "broadleaf" : THUJA;
    const scale = kind === ROUNDED ? .5 + hash(seed, 0x7b0 + k) * .25 : kind === THUJA ? .8 + hash(seed, 0x7b0 + k) * .3 : .65 + hash(seed, 0x7b0 + k) * .3;
    const room = kind === THUJA ? 1 : 2.4 * scale + .6;
    if (out.trees.some(o => Math.hypot(o.x - x, o.z - z) < room + 1.5) || !inPlot(x, z, 1.2) || onBlocked(x, z, room * .6) || wallWithin(field, x, z, room) || !free(x, z, 1, false)) continue;
    out.trees.push({ x, z, kind, scale });
  }
  return out;
}

/** Distance from (x, z) to the nearest edge of a ring. */
function edgeDistance(r: readonly number[], x: number, z: number): number {
  let d = Infinity;
  for (let i = 0, n = r.length / 2; i < n; i++) { const j = (i + 1) % n; onSegment(r[i * 2], r[i * 2 + 1], r[j * 2], r[j * 2 + 1], x, z, scratch); d = Math.min(d, scratch[3]); }
  return d;
}
/** Whether a building stands within `r` of (x, z) (or over it). */
function wallWithin(field: WorldField, x: number, z: number, r: number): boolean {
  const c = cacheOf(field);
  for (const j of buildingsIn(c, x - r, z - r, x + r, z + r)) { const ring = field.world.buildings[j].ring; if (insideRing(ring, x, z) || edgeDistance(ring, x, z) < r) return true; }
  return false;
}

// ─── meshes ─────────────────────────────────────────────────────────

/** A vertical quad from a to b between heights (y0 at a/b below, y1 above), facing (nx, nz). */
function face(out: MeshBuilder, ax: number, az: number, bx: number, bz: number, ya0: number, yb0: number, ya1: number, yb1: number, nx: number, nz: number, color: RGB) {
  const r = color[0], g = color[1], b = color[2], i = out.vertex(ax, ya0, az, nx, 0, nz, r, g, b);
  out.vertex(bx, yb0, bz, nx, 0, nz, r, g, b); out.vertex(bx, yb1, bz, nx, 0, nz, r, g, b); out.vertex(ax, ya1, az, nx, 0, nz, r, g, b);
  // Bottom a, bottom b, top b, top a winds toward (-dz, dx): toward the normal, or the other way round.
  if ((az - bz) * nx + (bx - ax) * nz >= 0) { out.tri(i, i + 1, i + 2); out.tri(i, i + 2, i + 3); } else { out.tri(i, i + 2, i + 1); out.tri(i, i + 3, i + 2); }
}
/** A slab along a–b standing on the ground: both faces, the top, end caps where asked. */
function slab(out: MeshBuilder, ax: number, az: number, bx: number, bz: number, ya: number, yb: number, h0: number, h1: number, half: number, color: RGB, top: RGB, capA: boolean, capB: boolean) {
  const l = Math.hypot(bx - ax, bz - az) || 1, ux = (bx - ax) / l, uz = (bz - az) / l, px = -uz * half, pz = ux * half;
  face(out, ax + px, az + pz, bx + px, bz + pz, ya + h0, yb + h0, ya + h1, yb + h1, -uz, ux, color);
  face(out, ax - px, az - pz, bx - px, bz - pz, ya + h0, yb + h0, ya + h1, yb + h1, uz, -ux, color);
  const t = [out.vertex(ax + px, ya + h1, az + pz, 0, 1, 0, ...top), out.vertex(bx + px, yb + h1, bz + pz, 0, 1, 0, ...top), out.vertex(bx - px, yb + h1, bz - pz, 0, 1, 0, ...top), out.vertex(ax - px, ya + h1, az - pz, 0, 1, 0, ...top)];
  orientedQuad(out, t[0], t[1], t[2], t[3], [0, 1, 0]);
  if (capA) face(out, ax - px, az - pz, ax + px, az + pz, ya + h0, ya + h0, ya + h1, ya + h1, -ux, -uz, color);
  if (capB) face(out, bx + px, bz + pz, bx - px, bz - pz, yb + h0, yb + h0, yb + h1, yb + h1, ux, uz, color);
}
/** A post: four sides, no top (a few centimetres across: its top is never seen). */
const SQUARE = [-1, -1, 1, -1, 1, 1, -1, 1];
function post(out: MeshBuilder, x: number, z: number, y: number, h: number, half: number, ux: number, uz: number, color: RGB) {
  const px = -uz, pz = ux;
  for (let k = 0; k < 4; k++) {
    const q = (k + 1) % 4, a = SQUARE[k * 2], b = SQUARE[k * 2 + 1], a2 = SQUARE[q * 2], b2 = SQUARE[q * 2 + 1];
    // The side's outward normal: the direction from the centre to its middle.
    const ma = (a + a2) / 2, mb = (b + b2) / 2, nx = ux * ma + px * mb, nz = uz * ma + pz * mb;
    face(out, x + (ux * a + px * b) * half, z + (uz * a + pz * b) * half, x + (ux * a2 + px * b2) * half, z + (uz * a2 + pz * b2) * half, y - .1, y - .1, y + h, y + h, nx, nz, color);
  }
}
/** A clipped hedge along a–b: sides, chamfered top edges and a flat top in facets, each its own
 *  tone; end caps where asked. */
function hedge(out: MeshBuilder, ax: number, az: number, bx: number, bz: number, ground: (x: number, z: number) => number, h: number, half: number, seed: number, capA: boolean, capB: boolean) {
  const len = Math.hypot(bx - ax, bz - az);
  if (len < .05) return;
  const ux = (bx - ax) / len, uz = (bz - az) / len, px = -uz, pz = ux, n = Math.max(1, Math.round(len / HEDGE_FACET)), c = Math.min(HEDGE_ROUND, half * .5);
  // Cross-section (across, up): foot, shoulder, top edge on each side; the points of every column.
  const sv = [-half, -half, -half + c, half - c, half, half], sw = [-.1, h - c, h, h, h - c, -.1], P = new Float64Array((n + 1) * 18);
  for (let k = 0; k <= n; k++) {
    const x = ax + (bx - ax) * k / n, z = az + (bz - az) * k / n, y = ground(x, z);
    for (let j = 0; j < 6; j++) {
      const jig = j > 0 && j < 5 ? (hash(Math.round(x * 20) + j, Math.round(z * 20)) - .5) * .07 : 0, o = (k * 6 + j) * 3;
      P[o] = x + px * (sv[j] + jig); P[o + 1] = y + sw[j] + jig; P[o + 2] = z + pz * (sv[j] + jig);
    }
  }
  const outward = [-1, -.7, 0, .7, 1], upward = [0, .7, 1, .7, 0];
  for (let k = 0; k < n; k++) for (let j = 0; j < 5; j++) {
    const i0 = (k * 6 + j) * 3, i1 = ((k + 1) * 6 + j) * 3, i2 = i1 + 3, i3 = i0 + 3;
    const ex = P[i1] - P[i0], ey = P[i1 + 1] - P[i0 + 1], ez = P[i1 + 2] - P[i0 + 2], gx = P[i3] - P[i0], gy = P[i3 + 1] - P[i0 + 1], gz = P[i3 + 2] - P[i0 + 2];
    let nx = ey * gz - ez * gy, ny = ez * gx - ex * gz, nz = ex * gy - ey * gx; const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
    const flip = (nx * px + nz * pz) * outward[j] + ny * upward[j] < 0;
    if (flip) { nx = -nx; ny = -ny; nz = -nz; }
    const base = j === 2 ? HEDGE_TOP : j === 0 || j === 4 ? HEDGE : HEDGE_SHOULDER, k2 = .86 + hash(seed + k, j) * .28, r = base[0] * k2, g = base[1] * k2, b = base[2] * k2;
    const v = out.vertex(P[i0], P[i0 + 1], P[i0 + 2], nx, ny, nz, r, g, b);
    out.vertex(P[i1], P[i1 + 1], P[i1 + 2], nx, ny, nz, r, g, b); out.vertex(P[i2], P[i2 + 1], P[i2 + 2], nx, ny, nz, r, g, b); out.vertex(P[i3], P[i3 + 1], P[i3 + 2], nx, ny, nz, r, g, b);
    // (e × g) was the unflipped normal: the quad winds with it.
    if (!flip) { out.tri(v, v + 1, v + 2); out.tri(v, v + 2, v + 3); } else { out.tri(v, v + 2, v + 1); out.tri(v, v + 3, v + 2); }
  }
  for (const [k, sign] of [[0, -1], [n, 1]] as const) {
    if (!(k ? capB : capA)) continue;
    const ids: number[] = [];
    for (let j = 0; j < 6; j++) { const o = (k * 6 + j) * 3; ids.push(out.vertex(P[o], P[o + 1], P[o + 2], ux * sign, 0, uz * sign, ...HEDGE)); }
    for (let j = 1; j + 1 < ids.length; j++) orientedTri(out, ids[0], ids[j], ids[j + 1], [ux * sign, 0, uz * sign]);
  }
}

/** One fence run's geometry into `out` (building details). */
export function buildRun(out: MeshBuilder, run: Run, ground: (x: number, z: number) => number, seed: number) {
  const { ax, az, bx, bz } = run, len = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / len, uz = (bz - az) / len;
  const at = (s: number): [number, number, number] => { const x = ax + ux * s, z = az + uz * s; return [x, ground(x, z), z]; };
  const paint = colours(run.color);
  if (run.side ? run.style === Side.Hedge : run.style === Front.Hedge) { hedge(out, ax, az, bx, bz, ground, run.side ? HEDGE_SIDE_H : HEDGE_FRONT, run.side ? HEDGE_HALF * .8 : HEDGE_HALF, seed, true, true); return; }
  if (!run.side && run.style === Front.Wall) {
    // Low rendered wall, pillars every PILLAR_STEP (and at the ends), a dark rail between them.
    const wall = paint.render, metal = paint.metal, n = Math.max(1, Math.round(len / PILLAR_STEP));
    for (let k = 0; k < n; k++) { const [x0, y0, z0] = at(len * k / n), [x1, y1, z1] = at(len * (k + 1) / n); slab(out, x0, z0, x1, z1, y0, y1, -.1, WALL_H, WALL_HALF, wall, WALL_CAP, k === 0, k === n - 1); }
    for (let k = 0; k <= n; k++) { const [x, y, z] = at(len * k / n); addBox(out, x, z, y - .1, y + PILLAR_H, PILLAR_HALF, PILLAR_HALF, Math.atan2(uz, ux), wall); }
    for (let k = 0; k < n; k++) {
      const [x0, y0, z0] = at(len * k / n + PILLAR_HALF), [x1, y1, z1] = at(len * (k + 1) / n - PILLAR_HALF), px = -uz * .015, pz = ux * .015;
      face(out, x0 + px, z0 + pz, x1 + px, z1 + pz, y0 + WALL_RAIL - .05, y1 + WALL_RAIL - .05, y0 + WALL_RAIL, y1 + WALL_RAIL, -uz, ux, metal);
      face(out, x0 - px, z0 - pz, x1 - px, z1 - pz, y0 + WALL_RAIL - .05, y1 + WALL_RAIL - .05, y0 + WALL_RAIL, y1 + WALL_RAIL, uz, -ux, metal);
    }
    return;
  }
  if (run.side ? run.style === Side.Boards : run.style === Front.Boards) {
    // Boards between posts (a paling), the posts standing a little proud.
    const board = paint.board, top = shade(board, 1.05), h = run.side ? BOARD_H * .95 : BOARD_H, n = Math.max(1, Math.round(len / POST_STEP)), postC = shade(board, .82);
    for (let k = 0; k < n; k++) { const [x0, y0, z0] = at(len * k / n), [x1, y1, z1] = at(len * (k + 1) / n); slab(out, x0, z0, x1, z1, y0, y1, .06, h, BOARD_HALF, board, top, k === 0, k === n - 1); }
    for (let k = 0; k <= n; k++) { const [x, y, z] = at(len * k / n); post(out, x, z, y, h + .08, POST_HALF, ux, uz, postC); }
    return;
  }
  // Post and two rails (timber or painted metal).
  const timber = paint.timber, color = timber ? paint.post : paint.metal, n = Math.max(1, Math.round(len / RAIL_STEP)), h = run.side ? RAIL_H * .9 : RAIL_H;
  for (let k = 0; k <= n; k++) { const [x, y, z] = at(len * k / n); post(out, x, z, y, h, timber ? POST_HALF * 1.2 : POST_HALF, ux, uz, color); }
  for (let k = 0; k < n; k++) for (const hr of [h * .45, h - .08]) {
    const [x0, y0, z0] = at(len * k / n), [x1, y1, z1] = at(len * (k + 1) / n), px = -uz * .02, pz = ux * .02;
    face(out, x0 + px, z0 + pz, x1 + px, z1 + pz, y0 + hr - .07, y1 + hr - .07, y0 + hr, y1 + hr, -uz, ux, color);
    face(out, x0 - px, z0 - pz, x1 - px, z1 - pz, y0 + hr - .07, y1 + hr - .07, y0 + hr, y1 + hr, uz, -ux, color);
  }
}

/** A flat strip on the ground in the sidewalks mesh: paving (slabs) or gravel, a low edge each side. */
function groundStrip(out: MeshBuilder, s: Strip, ground: (x: number, z: number) => number, color: RGB, code: number, lift: number) {
  const len = Math.hypot(s.bx - s.ax, s.bz - s.az);
  if (len < .5) return;
  const ux = (s.bx - s.ax) / len, uz = (s.bz - s.az) / len, px = -uz, pz = ux, n = Math.max(1, Math.ceil(len / DRIVE_STEP));
  let prev: number[] | null = null, prevSide: number[] | null = null;
  for (let k = 0; k <= n; k++) {
    const a = len * k / n, cx = s.ax + ux * a, cz = s.az + uz * a;
    const row = [-1, 0, 1].map(j => { const x = cx + px * s.half * j, z = cz + pz * s.half * j; return out.vertex(x, ground(x, z) + lift, z, 0, 1, 0, ...color, a, j * s.half + s.half, code); });
    const edge = [-1, 1].flatMap(j => { const x = cx + px * s.half * j, z = cz + pz * s.half * j, y = ground(x, z); return [out.vertex(x, y - .06, z, px * j, 0, pz * j, ...shade(color, .8), a, 0, code), out.vertex(x, y + lift, z, px * j, 0, pz * j, ...shade(color, .8), a, .06, code)]; });
    if (prev && prevSide) {
      orientedQuad(out, prev[0], row[0], row[1], prev[1], [0, 1, 0]); orientedQuad(out, prev[1], row[1], row[2], prev[2], [0, 1, 0]);
      orientedQuad(out, prevSide[0], edge[0], edge[1], prevSide[1], [-px, 0, -pz]); orientedQuad(out, prevSide[2], edge[2], edge[3], prevSide[3], [px, 0, pz]);
    }
    prev = row; prevSide = edge;
  }
}

/** A garden shed (boards, a pitched roof) or a greenhouse (light frame, glass). */
function shed(out: MeshBuilder, s: NonNullable<Layout["shed"]>, ground: (x: number, z: number) => number, seed: number) {
  const { x, z, ux, uz, w, d } = s, px = uz, pz = -ux, angle = Math.atan2(uz, ux);
  let y = Infinity;
  for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) y = Math.min(y, ground(x + ux * a * w / 2 + px * b * d / 2, z + uz * a * w / 2 + pz * b * d / 2));
  const wallH = s.glass ? 1.35 : 2 + hash(seed, 0x5a) * .3, ridge = s.glass ? 1.1 : .75, color = s.glass ? GLASS : SHEDS[Math.floor(hash(seed, 0x5b) * SHEDS.length) % SHEDS.length];
  // Body: walls, the ridge along the depth (the frame's f axis, px/pz).
  addBox(out, x, z, y - .1, y + wallH, w / 2, d / 2, angle, color);
  if (s.glass) addBox(out, x, z, y - .1, y + .35, w / 2 + .02, d / 2 + .02, angle, GLASS_FRAME);
  const roof = s.glass ? GLASS : SHED_ROOF[Math.floor(hash(seed, 0x5c) * SHED_ROOF.length) % SHED_ROOF.length], o = s.glass ? 0 : .15;
  const top = y + wallH + ridge, eave = y + wallH - (s.glass ? 0 : .05);
  for (const side of [-1, 1]) {
    const ex = x + ux * side * (w / 2 + o), ez = z + uz * side * (w / 2 + o), rx0 = x - px * (d / 2 + o), rz0 = z - pz * (d / 2 + o), rx1 = x + px * (d / 2 + o), rz1 = z + pz * (d / 2 + o);
    const nx = ux * side * ridge, ny = w / 2 + o, nz = uz * side * ridge, nl = Math.hypot(nx, ny, nz);
    const v = [out.vertex(ex - px * (d / 2 + o), eave, ez - pz * (d / 2 + o), nx / nl, ny / nl, nz / nl, ...roof), out.vertex(ex + px * (d / 2 + o), eave, ez + pz * (d / 2 + o), nx / nl, ny / nl, nz / nl, ...roof), out.vertex(rx1, top, rz1, nx / nl, ny / nl, nz / nl, ...roof), out.vertex(rx0, top, rz0, nx / nl, ny / nl, nz / nl, ...roof)];
    orientedQuad(out, v[0], v[1], v[2], v[3], [nx / nl, ny / nl, nz / nl]);
  }
  // Gables.
  for (const side of [-1, 1]) {
    const gx = x + px * side * d / 2, gz = z + pz * side * d / 2, n = [px * side, 0, pz * side];
    const v = [out.vertex(gx - ux * w / 2, y + wallH, gz - uz * w / 2, n[0], 0, n[2], ...color), out.vertex(gx + ux * w / 2, y + wallH, gz + uz * w / 2, n[0], 0, n[2], ...color), out.vertex(gx, top, gz, n[0], 0, n[2], ...color)];
    orientedTri(out, v[0], v[1], v[2], n);
  }
  if (!s.glass) addBox(out, x + px * (d / 2 + .01), z + pz * (d / 2 + .01), y, y + 1.85, .42, .02, angle, shade(color, .6));
}

/** A vegetable patch: a strip of soil (sidewalks mesh) and rows of greens along it (details). */
function patch(soil: MeshBuilder, rows: MeshBuilder, p: NonNullable<Layout["patch"]>, ground: (x: number, z: number) => number, seed: number) {
  const { x, z, ux, uz, w, d } = p, px = uz, pz = -ux;
  groundStrip(soil, { ax: x - px * d / 2, az: z - pz * d / 2, bx: x + px * d / 2, bz: z + pz * d / 2, half: w / 2 }, ground, SOIL, 3, .06);
  const count = Math.max(2, Math.floor((w - .4) / PATCH_ROW)), green = ROWS[Math.floor(hash(seed, 0xbb) * ROWS.length) % ROWS.length];
  for (let k = 0; k < count; k++) {
    const off = (k - (count - 1) / 2) * PATCH_ROW, cx = x + ux * off, cz = z + uz * off, h = .22 + hash(seed, k) * .12;
    const ax = cx - px * (d / 2 - .35), az = cz - pz * (d / 2 - .35), bx = cx + px * (d / 2 - .35), bz = cz + pz * (d / 2 - .35), ya = ground(ax, az) + .06, yb = ground(bx, bz) + .06;
    // A ridge: two sloping faces meeting over the row.
    for (const side of [-1, 1]) {
      const ex = ux * side * .18, ez = uz * side * .18, nl = Math.hypot(ux * side * h, .18, uz * side * h), n: [number, number, number] = [ux * side * h / nl, .18 / nl, uz * side * h / nl], c = shade(green, .9 + hash(seed, k * 2 + side) * .2);
      const v = [out4(rows, ax + ex, ya, az + ez, n, c), out4(rows, bx + ex, yb, bz + ez, n, c), out4(rows, bx, yb + h, bz, n, c), out4(rows, ax, ya + h, az, n, c)];
      orientedQuad(rows, v[0], v[1], v[2], v[3], n);
    }
  }
}
const out4 = (out: MeshBuilder, x: number, y: number, z: number, n: [number, number, number], c: RGB) => out.vertex(x, y, z, n[0], n[1], n[2], ...c);

/** A garden gate: a leaf between two posts, in the front's own material. */
function gate(out: MeshBuilder, g: NonNullable<Layout["gate"]>, style: number, ground: (x: number, z: number) => number, colour: number) {
  const { x, z, ux, uz, nx, nz } = g, y = ground(x, z), paint = colours(colour), angle = Math.atan2(uz, ux);
  const h = style === Front.Hedge ? 1 : style === Front.Wall ? PILLAR_H - .2 : style === Front.Boards ? BOARD_H : RAIL_H;
  const leaf = style === Front.Boards ? paint.board : style === Front.Wall ? paint.metal : style === Front.Hedge ? GATE_WOOD : paint.timber ? paint.post : paint.metal;
  // On the fence's line (it stands inset from the plot's edge by its half depth).
  const inset = frontInset(style), px = x + nx * inset, pz = z + nz * inset;
  // A hedge has no posts of its own to hang it on.
  if (style === Front.Hedge) for (const s of [-1, 1]) { const qx = px + ux * s * (GATE_W / 2 + .06), qz = pz + uz * s * (GATE_W / 2 + .06); post(out, qx, qz, ground(qx, qz), h + .12, .06, ux, uz, shade(GATE_WOOD, .8)); }
  addBox(out, px, pz, y + .08, y + h, GATE_W / 2, .025, angle, leaf);
}

// ─── the chunk ──────────────────────────────────────────────────────

const TOWN_CELL = 8;
/** Round the chunk, plots of houses this far outside it may still reach into it (m). */
const PLOT_MARGIN = FRONT_REACH + 8;

/**
 * The chunk's plots: lawn tones into its land-cover texture; for the plots it owns (by house
 * centre), fences, gates, drives, sheds, patches and garden trees. Land-cover planting on them
 * moves off drives, fences, sheds and patches, and the land cover's round trees in a plot give way to
 * its own. Meshes join the chunk's building details and sidewalks; trees its scatter.
 */
export function plotChunk(field: WorldField, ctx: PlotContext, scatter: WorldScatterPlan, layers: ChunkWorldLayers, classes: Uint8Array): { plots: number; runs: number; metres: number } {
  const { x0, z0, size } = ctx, x1 = x0 + size, z1 = z0 + size, cache = cacheOf(field);
  // Town or not, per TOWN_CELL cell (a big residential outline is slow to test point by point).
  const towns = new Map<number, boolean>(), townAt = ctx.town;
  ctx = { ...ctx, town: (x, z) => { const k = key(Math.floor(x / TOWN_CELL), Math.floor(z / TOWN_CELL)); let v = towns.get(k); if (v === undefined) towns.set(k, v = townAt((Math.floor(x / TOWN_CELL) + .5) * TOWN_CELL, (Math.floor(z / TOWN_CELL) + .5) * TOWN_CELL)); return v; } };
  // Sites decide their roles once, by the worker's own tests (the same for every chunk).
  cache.paved ??= ctx.paved;
  const near = (x: number, z: number, slack = 0) => ctx.rideEdge(x, z, PLOT_REACH + slack) < PLOT_REACH + slack, nearSite = (site: Site) => ctx.rideEdge(site.cx, site.cz, GARDEN_REACH) < GARDEN_REACH;
  const plots = plotsIn(field, x0 - PLOT_MARGIN, z0 - PLOT_MARGIN, x1 + PLOT_MARGIN, z1 + PLOT_MARGIN, near).filter(p => {
    const [a, b, c, d] = boxOf(p.cell.pts);
    return c >= x0 && a < x1 && d >= z0 && b < z1;
  });
  if (!plots.length) return { plots: 0, runs: 0, metres: 0 };
  const inChunk = (x: number, z: number) => x >= x0 && x < x1 && z >= z0 && z < z1;
  // What stands for the street (lamps, street trees, furniture): drive mouths keep clear.
  const taken: number[] = [];
  for (const [kind, rec] of Object.entries(scatter.batches) as [WorldAssetKind, Float32Array][]) if (rec && !PLANTS.includes(kind)) for (let i = 0; i < rec.length; i += SCATTER_STRIDE) taken.push(rec[i], rec[i + 2], STREET_ROOM);
  const details = new MeshBuilder(true), flat = new MeshBuilder(true), layouts: Layout[] = [];
  let metres = 0, owned = 0, runCount = 0;
  // Every plot reaching into the chunk is laid out (its drives and fences clear the chunk's planting,
  // its trees in the chunk are planted here); the chunk holding the house builds the rest.
  for (const plot of plots) {
    const own = inChunk(plot.site.cx, plot.site.cz), l = layoutPlot(field, ctx, plot, own ? taken : [], nearSite);
    layouts.push(l);
    if (!own) continue;
    owned++; runCount += l.runs.length;
    for (const run of l.runs) { buildRun(details, run, ctx.ground, plot.seed); metres += Math.hypot(run.bx - run.ax, run.bz - run.az); }
    if (l.gate) gate(details, l.gate, l.front, ctx.ground, l.colour);
    if (l.drive) groundStrip(flat, l.drive, ctx.ground, l.drive.gravel ? GRAVEL : DRIVES[plot.seed & 1], l.drive.gravel ? 3 : 0, DRIVE_LIFT);
    if (l.shed) shed(details, l.shed, ctx.ground, plot.seed);
    if (l.patch) patch(flat, details, l.patch, ctx.ground, plot.seed);
  }
  // Lawn tone per plot (mown lighter, longer darker), on the chunk's lawn texels.
  lawns(ctx, plots, layers.texture, classes);
  // Land-cover planting moves off drives, fences, sheds and patches; its round trees in a garden give way to the plot's own.
  const drives = layouts.flatMap(l => l.drive ? [l.drive] : []), runs = layouts.flatMap(l => l.runs), things = layouts.flatMap(l => [l.shed, l.patch].filter(Boolean) as { x: number; z: number; ux: number; uz: number; w: number; d: number }[]);
  const cells = layouts.filter(l => l.garden).map(l => l.plot.cell.pts), boxes = cells.map(boxOf);
  const clash = (x: number, z: number, r: number, tree: boolean) => {
    for (const d of drives) { onSegment(d.ax, d.az, d.bx, d.bz, x, z, scratch); if (scratch[3] < d.half + r) return true; }
    for (const f of runs) { onSegment(f.ax, f.az, f.bx, f.bz, x, z, scratch); if (scratch[3] < .45 + r) return true; }
    for (const t of things) { const du = (x - t.x) * t.ux + (z - t.z) * t.uz, dv = (x - t.x) * t.uz - (z - t.z) * t.ux; if (Math.abs(du) < t.w / 2 + r && Math.abs(dv) < t.d / 2 + r) return true; }
    return tree && cells.some((c, k) => x >= boxes[k][0] && x <= boxes[k][2] && z >= boxes[k][1] && z <= boxes[k][3] && insideRing(c, x, z));
  };
  for (const kind of PLANTS) {
    const rec = scatter.batches[kind];
    if (!rec) continue;
    // (The land cover's round garden trees; its conifers and blossom or autumn accents stay, as does a
    // thuja by a house front, the planting rules' (`vegetation.ts`).)
    const tree = kind === "broadleaf", kept: number[] = [];
    for (let i = 0; i < rec.length; i += SCATTER_STRIDE) if (!clash(rec[i], rec[i + 2], tree ? .5 : .3 * rec[i + 4], tree)) for (let k = 0; k < SCATTER_STRIDE; k++) kept.push(rec[i + k]);
    if (kept.length === rec.length) continue;
    scatter.instances -= (rec.length - kept.length) / SCATTER_STRIDE;
    scatter.batches[kind] = Float32Array.from(kept);
  }
  // The plots' own trees, those standing in the chunk.
  const add: Partial<Record<WorldAssetKind, number[]>> = {};
  for (const l of layouts) for (const t of l.trees) {
    if (!inChunk(t.x, t.z)) continue;
    const s = ctx.surface(t.x, t.z);
    if (s.ny < .8) continue;
    const v = typeof t.kind === "string" ? null : t.kind, kind = v ? v.kind : t.kind as WorldAssetKind, w = t.scale * (v?.w ?? 1), h = hash(Math.round(t.x * 3), Math.round(t.z * 3), 0x9a7);
    (add[kind] ??= []).push(t.x, s.y - .05, t.z, h * Math.PI * 2, w, t.scale * (v?.h ?? 1) * (.92 + hash(Math.round(t.z * 3), Math.round(t.x * 3), 7) * .16), w, (.9 + hash(Math.round(t.x * 5), Math.round(t.z * 5), 11) * .2) * (v?.tone ?? 1));
  }
  for (const [kind, list] of Object.entries(add) as [WorldAssetKind, number[]][]) { const old = scatter.batches[kind]; scatter.batches[kind] = old ? Float32Array.from([...old, ...list]) : Float32Array.from(list); scatter.instances += list.length / SCATTER_STRIDE; }
  layers.buildingDetails = joinMeshes(layers.buildingDetails, details.build());
  layers.sidewalks = joinMeshes(layers.sidewalks, flat.build());
  return { plots: owned, runs: runCount, metres };
}

/** Lawn classes a plot's tone applies to (not buildings, water, fields or paving). */
const LAWN = new Set<number>([AreaKind.None, AreaKind.Residential, AreaKind.Grass]);
function lawns(ctx: PlotContext, plots: Plot[], texture: Uint8Array, classes: Uint8Array) {
  const N = Math.round(Math.sqrt(classes.length)), cell = ctx.size / N, xs: number[] = [];
  for (const plot of plots) {
    const r = plot.cell.pts, [, minZ, , maxZ] = boxOf(r), mown = hash(plot.seed, 0x1b) < .6, k = .95 + hash(plot.seed, 0x1a) * .09;
    const tone: RGB = mown ? [k * 1.03, k * 1.04, k * .95] : [k * .93, k * .96, k * .97];
    const j0 = Math.max(0, Math.floor((minZ - ctx.z0) / cell)), j1 = Math.min(N - 1, Math.floor((maxZ - ctx.z0) / cell));
    for (let j = j0; j <= j1; j++) {
      const z = ctx.z0 + (j + .5) * cell; xs.length = 0;
      for (let i = 0, n = r.length / 2; i < n; i++) {
        const q = (i + 1) % n, za = r[i * 2 + 1], zb = r[q * 2 + 1];
        if ((za > z) !== (zb > z)) xs.push(r[i * 2] + (r[q * 2] - r[i * 2]) * (z - za) / (zb - za));
      }
      if (xs.length < 2) continue;
      xs.sort((a, b) => a - b);
      const i0 = Math.max(0, Math.ceil((xs[0] - ctx.x0) / cell - .5)), i1 = Math.min(N - 1, Math.floor((xs[xs.length - 1] - ctx.x0) / cell - .5));
      for (let i = i0; i <= i1; i++) {
        const t = j * N + i;
        if (!LAWN.has(classes[t])) continue;
        for (let c = 0; c < 3; c++) texture[t * 4 + c] = Math.min(255, texture[t * 4 + c] * tone[c]);
      }
    }
  }
}
