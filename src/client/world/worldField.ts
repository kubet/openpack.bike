// Worker-side real-world field: shapes terrain around mapped roads and water,
// rasterises land cover, and builds per-chunk meshes as plain typed arrays.
// No three.js here — the terrain worker bundle stays small.

import { AreaKind, BuildingKind, RoadKind, RoofShape, roadWidth, type RouteWorld, type StreetSection, type WorldArea, type WorldBuilding, type WorldRoad } from "@shared/routeWorld";
import { earcut } from "./earcut";
import { Riverside } from "./riverside";
import { buildChurch, towerMasts } from "./landmarks";
import { Fortifications } from "./fortress";
import { SIDEWALK_BY_KIND } from "@shared/rideSection";
import { alignRoads, mappedSegments, sample, slice, type Aligned, type Prim } from "./alignment";
import { addVectorPolygon, DASH_EVERY, PrimFlag, PrimType, Surface, VEC_ARC_PIECE, VectorPacker } from "./vectorRoads";
import { buildNetworkIn, emitNetwork, KERB_HEIGHT, KERB_STRIP, raisedIndex, type Band, type NetworkLine, type StreetNetwork } from "./streetNetwork";
import { cycleSymbols } from "./streetMarkings";
import { BED_DROP, clearDecks, EMBANKMENTS, FillGrid, raiseApproaches, type LevelWorld } from "./embankment";
import { bankRing, isStandingWater, RING, settledLevel, SHORE_FREEBOARD, SHORE_OUT, SHORE_STEP } from "./standingWater";
import {MappedTunnels} from "./tunnels";
import {bridgeApproaches} from "./bridgeApproaches";
import {buildingGround} from "./buildingGround";
import type {TunnelProfile} from "../scene/tunnelGeometry";
import {buildingBlocksRide,type RideNear} from "./buildingClearance";
import {BuildingPassages} from "./buildingPassages";

const smooth = (t: number) => { const x = Math.max(0, Math.min(1, t)); return x * x * (3 - 2 * x); };
const hash = (a: number, b = 0) => { let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1); h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); return ((h ^ (h >>> 13)) >>> 0) / 4294967296; };
/** Smooth value noise in [0, 1): the hash on a grid of `cell` metres, blended between corners.
 *  (The hash alone per cell painted visible squares into the ground.) */
const valueNoise = (x: number, z: number, cell: number, seed = 0) => {
  const gx = x / cell, gz = z / cell, ix = Math.floor(gx), iz = Math.floor(gz), u = gx - ix, v = gz - iz, su = u * u * (3 - 2 * u), sv = v * v * (3 - 2 * v);
  const a = hash(ix + seed, iz), b = hash(ix + 1 + seed, iz), c = hash(ix + seed, iz + 1), d = hash(ix + 1 + seed, iz + 1);
  return (a + (b - a) * su) + ((c + (d - c) * su) - (a + (b - a) * su)) * sv;
};

// ─── spatial helpers ─────────────────────────────────────────────────

/** Segments are registered in every cell their box, padded by their half width and SEGMENT_PAD,
 *  touches (m). A squared distance times LOWER_BOUND is below the square of the exact distance,
 *  whatever the rounding of either (a margin of a millionth). */
const SEGMENT_PAD = 2, LOWER_BOUND = 1 - 1e-6;
/** Street grading's regions (m), and how far from a lookup a street segment still counts: the
 *  nearest bed is sought within 12 m of its edge, and beds blend in to 16 m from theirs and 8 m
 *  past a segment's end (`bedHeight`); a segment beyond adds exactly nothing. Plus how far a
 *  street's segments reach past the box it is filed under (`gradeStreets`). */
const STREET_REGION = 128, STREET_LOOKUP_REACH = 24;
/** Street regions kept (the least recently asked go first; a chunk asks under 100): all of a
 *  ride's held ~9 MB a km in a city. One asked again is graded again from the same vertex heights:
 *  the same grade to the bit. */
const STREET_REGIONS_KEPT = 256;
/** Uniform grid over line segments with per-segment height and half width. */
export class SegmentGrid {
  private cells = new Map<number, number[]>();
  ax: number[] = []; az: number[] = []; ay: number[] = []; bx: number[] = []; bz: number[] = []; by: number[] = []; half: number[] = []; tag: number[] = [];
  maxHalf = 0;
  constructor(private readonly cell = 48) {}
  private key(cx: number, cz: number) { return (cx + 32768) * 65536 + (cz + 32768); }
  add(ax: number, az: number, ay: number, bx: number, bz: number, by: number, half: number, tag: number) {
    const id = this.ax.length;
    this.ax.push(ax); this.az.push(az); this.ay.push(ay); this.bx.push(bx); this.bz.push(bz); this.by.push(by); this.half.push(half); this.tag.push(tag);
    this.maxHalf = Math.max(this.maxHalf, half);
    const pad = half + SEGMENT_PAD;
    const x0 = Math.floor((Math.min(ax, bx) - pad) / this.cell), x1 = Math.floor((Math.max(ax, bx) + pad) / this.cell);
    const z0 = Math.floor((Math.min(az, bz) - pad) / this.cell), z1 = Math.floor((Math.max(az, bz) + pad) / this.cell);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) { const k = this.key(x, z); let list = this.cells.get(k); if (!list) this.cells.set(k, list = []); list.push(id); }
  }
  /** Segment with the smallest distance relative to its own half width. */
  nearest(x: number, z: number, reach: number, out: { edge: number; d: number; y: number; half: number; tag: number; t: number; x?: number; z?: number }) {
    out.edge = Infinity; out.d = Infinity; out.tag = -1;
    const r = Math.ceil(reach / this.cell), cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell);
    for (let i = cx - r; i <= cx + r; i++) for (let j = cz - r; j <= cz + r; j++) {
      const list = this.cells.get(this.key(i, j)); if (!list) continue;
      for (const s of list) {
        // A segment that cannot beat the best so far (nor come within reach) is skipped on a lower
        // bound of its distance: the box round it, then the plain square root (the hypot below is
        // exact to an ulp of it). The rest run as before, in the same order, so ties resolve alike.
        const h = this.half[s], limit = Math.min(reach, out.edge) + h;
        const ex = Math.max(Math.min(this.ax[s], this.bx[s]) - x, x - Math.max(this.ax[s], this.bx[s]), 0), ez = Math.max(Math.min(this.az[s], this.bz[s]) - z, z - Math.max(this.az[s], this.bz[s]), 0);
        if (limit > 0 && (ex * ex + ez * ez) * LOWER_BOUND > limit * limit) continue;
        const dx = this.bx[s] - this.ax[s], dz = this.bz[s] - this.az[s], len2 = dx * dx + dz * dz;
        const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((x - this.ax[s]) * dx + (z - this.az[s]) * dz) / len2)) : 0;
        const px = this.ax[s] + dx * t - x, pz = this.az[s] + dz * t - z;
        if (limit > 0 && (px * px + pz * pz) * LOWER_BOUND > limit * limit) continue;
        const d = Math.hypot(px, pz), edge = d - this.half[s];
        if (d - this.half[s] > reach) continue;
        if (edge < out.edge) { out.edge = edge; out.d = d; out.half = this.half[s]; out.y = this.ay[s] + (this.by[s] - this.ay[s]) * t; out.tag = this.tag[s]; out.t = t; out.x = x + px; out.z = z + pz; }
      }
    }
    return out;
  }
  private readonly seen: number[] = [];
  private query = 0;
  /** Blend beds within 4 m of the nearest edge. Independently smoothed street
   *  pieces can disagree at a junction; selecting one makes a vertical seam.
   *  Compact continuous weights remove that switch, with no per-sample arrays. */
  bedHeight(x: number, z: number, edge: number, plane=false,reference=-1): number {
    const stamp = ++this.query, reach = plane?12:Math.max(0, edge + 4);
    let sum = 0, weight = 0, fallback=0, fallbackWeight=0;
    const rx=reference<0?0:this.bx[reference]-this.ax[reference],rz=reference<0?0:this.bz[reference]-this.az[reference],rl=Math.hypot(rx,rz);
    const ry=reference<0?0:this.ay[reference]+(this.by[reference]-this.ay[reference])*((x-this.ax[reference])*rx+(z-this.az[reference])*rz)/Math.max(1e-9,rl*rl);
    this.each(x - reach, z - reach, x + reach, z + reach, s => {
      if (this.seen[s] === stamp) return;
      this.seen[s] = stamp;
      const dx = this.bx[s] - this.ax[s], dz = this.bz[s] - this.az[s], l2 = dx * dx + dz * dz;
      const along=l2>1e-9?((x-this.ax[s])*dx+(z-this.az[s])*dz)/l2:0,t=Math.max(0,Math.min(1,along));
      const d = Math.hypot(this.ax[s] + dx * t - x, this.az[s] + dz * t - z) - this.half[s];
      // Full-width street beds have a constant interior weight. Referencing
      // the nearest bed's edge instead made overlapping parallel bands tilt
      // toward whichever centre line was closer, even inside both footprints.
      const level=this.ay[s]+(this.by[s]-this.ay[s])*(plane?along:t);
      // Distinct crossing levels and hillside terraces keep their own beds.
      // Only aligned, height-compatible bands share the constant interior.
      const length=Math.sqrt(l2);let w=1-smooth((d-edge)/4);
      if(plane){
        if(reference<0){fallback+=level*w*Math.max(.001,length);fallbackWeight+=w*Math.max(.001,length);}
        const compatible=reference<0?1:smooth((Math.abs(dx*rx+dz*rz)/Math.max(1e-9,length*rl)-.75)/.15)*(1-smooth((Math.abs(level-ry)-.75)/1.25));
        const side=Math.abs((x-this.ax[s])*dz-(z-this.az[s])*dx)/Math.max(1e-9,length)-this.half[s];
        const interior=(1-smooth(Math.max(0,side)/12))*(1-smooth(Math.max(0,-along,along-1)*length/8));
        w+=(interior-w)*compatible;
      }
      if (w <= 0) return;
      const measure = w * Math.max(.001, length);
      // Local grade planes agree across a straight road, even when its source
      // segments have unequal lengths. Clamped endpoints create sideways bowls.
      sum += level * measure; weight += measure;
    });
    // Past a terminal's longitudinal feather, its widened bed still has a
    // lateral fade. Keep that end plane finite rather than dividing by zero.
    return weight>1e-12?sum/weight:reference>=0?ry:fallback/fallbackWeight;
  }
  /**
   * The smallest edge distance (distance less half width) of any segment within `reach` of it, or
   * Infinity: `nearest(...).edge` where it finds one, for callers wanting only that. A minimum does
   * not depend on the order segments are visited, so only the cells a qualifying segment must be
   * registered in are visited (its padded box reaches within reach - SEGMENT_PAD of the point).
   */
  /** Each segment id in the cells a box touches (a segment may come more than once). */
  each(minX: number, minZ: number, maxX: number, maxZ: number, visit: (s: number) => void) {
    for (let i = Math.floor(minX / this.cell); i <= Math.floor(maxX / this.cell); i++) for (let j = Math.floor(minZ / this.cell); j <= Math.floor(maxZ / this.cell); j++) {
      const list = this.cells.get(this.key(i, j));
      if (list) for (const s of list) visit(s);
    }
  }
  edge(x: number, z: number, reach: number): number {
    let best = Infinity;
    const m = Math.max(0, reach - SEGMENT_PAD) + 1e-6, c = this.cell;
    for (let i = Math.floor((x - m) / c), i1 = Math.floor((x + m) / c); i <= i1; i++) for (let j = Math.floor((z - m) / c), j1 = Math.floor((z + m) / c); j <= j1; j++) {
      const list = this.cells.get(this.key(i, j)); if (!list) continue;
      for (const s of list) {
        const h = this.half[s], limit = Math.min(reach, best) + h;
        const ex = Math.max(Math.min(this.ax[s], this.bx[s]) - x, x - Math.max(this.ax[s], this.bx[s]), 0), ez = Math.max(Math.min(this.az[s], this.bz[s]) - z, z - Math.max(this.az[s], this.bz[s]), 0);
        if (limit > 0 && (ex * ex + ez * ez) * LOWER_BOUND > limit * limit) continue;
        const dx = this.bx[s] - this.ax[s], dz = this.bz[s] - this.az[s], len2 = dx * dx + dz * dz;
        const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((x - this.ax[s]) * dx + (z - this.az[s]) * dz) / len2)) : 0;
        const px = this.ax[s] + dx * t - x, pz = this.az[s] + dz * t - z;
        if (limit > 0 && (px * px + pz * pz) * LOWER_BOUND > limit * limit) continue;
        const d = Math.hypot(px, pz);
        if (d - h > reach) continue;
        if (d - h < best) best = d - h;
      }
    }
    return best;
  }
}

/** Polygon set with row buckets for fast point-in-polygon and shore distance. */
class PolygonIndex {
  private rows = new Map<number, number[]>();
  private ex0: number[] = []; private ez0: number[] = []; private ex1: number[] = []; private ez1: number[] = []; private owner: number[] = [];
  constructor(readonly polygons: readonly WorldArea[], private readonly row = 16) {
    polygons.forEach((polygon, p) => { for (const ring of polygon.rings) for (let i = 0, n = ring.length / 2; i < n; i++) {
      const j = (i + 1) % n, id = this.ex0.length;
      this.ex0.push(ring[i * 2]); this.ez0.push(ring[i * 2 + 1]); this.ex1.push(ring[j * 2]); this.ez1.push(ring[j * 2 + 1]); this.owner.push(p);
      const r0 = Math.floor(Math.min(ring[i * 2 + 1], ring[j * 2 + 1]) / this.row), r1 = Math.floor(Math.max(ring[i * 2 + 1], ring[j * 2 + 1]) / this.row);
      for (let r = r0; r <= r1; r++) { let list = this.rows.get(r); if (!list) this.rows.set(r, list = []); list.push(id); }
    } });
  }
  /** Index of the containing polygon, or -1. Even-odd over all rings of one polygon. */
  inside(x: number, z: number): number {
    const list = this.rows.get(Math.floor(z / this.row)); if (!list) return -1;
    const crossings = new Map<number, number>();
    for (const e of list) {
      const z0 = this.ez0[e], z1 = this.ez1[e];
      if ((z0 > z) === (z1 > z)) continue;
      const xi = this.ex0[e] + (this.ex1[e] - this.ex0[e]) * (z - z0) / (z1 - z0);
      if (xi > x) crossings.set(this.owner[e], (crossings.get(this.owner[e]) ?? 0) + 1);
    }
    for (const [p, c] of crossings) if (c % 2) return p;
    return -1;
  }
  /** Nearest polygon edge within `reach`: its distance and polygon (-1 when none). */
  nearestEdge(x: number, z: number, reach: number, out = { d: 0, owner: -1 }): { d: number; owner: number } {
    out.d = reach; out.owner = -1;
    for (let r = Math.floor((z - reach) / this.row); r <= Math.floor((z + reach) / this.row); r++) {
      const list = this.rows.get(r); if (!list) continue;
      for (const e of list) {
        const ax = this.ex0[e], az = this.ez0[e], bx = this.ex1[e], bz = this.ez1[e];
        if (Math.min(ax, bx) > x + reach || Math.max(ax, bx) < x - reach) continue;
        const dx = bx - ax, dz = bz - az, len2 = dx * dx + dz * dz;
        const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2)) : 0;
        const d = Math.hypot(ax + dx * t - x, az + dz * t - z);
        if (d < out.d) { out.d = d; out.owner = this.owner[e]; }
      }
    }
    return out;
  }
  /** Distance to the nearest polygon edge within `reach`. */
  edgeDistance(x: number, z: number, reach: number): number {
    let best = reach;
    for (let r = Math.floor((z - reach) / this.row); r <= Math.floor((z + reach) / this.row); r++) {
      const list = this.rows.get(r); if (!list) continue;
      for (const e of list) {
        const ax = this.ex0[e], az = this.ez0[e], dx = this.ex1[e] - ax, dz = this.ez1[e] - az, len2 = dx * dx + dz * dz;
        const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2)) : 0;
        best = Math.min(best, Math.hypot(ax + dx * t - x, az + dz * t - z));
      }
    }
    return best;
  }
}

class BoxGrid<T> {
  private cells = new Map<number, T[]>();
  constructor(private readonly cell: number) {}
  private key(cx: number, cz: number) { return (cx + 32768) * 65536 + (cz + 32768); }
  add(item: T, minX: number, minZ: number, maxX: number, maxZ: number) {
    for (let x = Math.floor(minX / this.cell); x <= Math.floor(maxX / this.cell); x++) for (let z = Math.floor(minZ / this.cell); z <= Math.floor(maxZ / this.cell); z++) {
      const k = this.key(x, z); let list = this.cells.get(k); if (!list) this.cells.set(k, list = []); list.push(item);
    }
  }
  /** Every item in the cells the box touches, without allocating (an item may come more than once). */
  each(minX: number, minZ: number, maxX: number, maxZ: number, visit: (item: T) => void) {
    for (let x = Math.floor(minX / this.cell); x <= Math.floor(maxX / this.cell); x++) for (let z = Math.floor(minZ / this.cell); z <= Math.floor(maxZ / this.cell); z++) {
      const list = this.cells.get(this.key(x, z));
      if (list) for (const item of list) visit(item);
    }
  }
  /** The first item (in `query`'s order) in the cells round (x, z) that `test` accepts, or null:
   *  a point lookup without building the query's set and list. */
  find(x: number, z: number, test: (item: T) => boolean): T | null {
    const list = this.cells.get(this.key(Math.floor(x / this.cell), Math.floor(z / this.cell)));
    if (list) for (const item of list) if (test(item)) return item;
    return null;
  }
  query(minX: number, minZ: number, maxX: number, maxZ: number): T[] {
    const out = new Set<T>();
    for (let x = Math.floor(minX / this.cell); x <= Math.floor(maxX / this.cell); x++) for (let z = Math.floor(minZ / this.cell); z <= Math.floor(maxZ / this.cell); z++) for (const item of this.cells.get(this.key(x, z)) ?? []) out.add(item);
    return [...out];
  }
}
function ringBox(rings: readonly number[][]) {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const r of rings) for (let i = 0; i < r.length; i += 2) { minX = Math.min(minX, r[i]); maxX = Math.max(maxX, r[i]); minZ = Math.min(minZ, r[i + 1]); maxZ = Math.max(maxZ, r[i + 1]); }
  return { minX, minZ, maxX, maxZ };
}

// ─── mesh accumulation ───────────────────────────────────────────────

export interface MeshArrays { positions: Float32Array; normals: Float32Array; colors: Float32Array; extra?: Float32Array; indices?: Uint32Array }
export class MeshBuilder {
  p: number[] = []; n: number[] = []; c: number[] = []; e: number[] | null; i: number[] = [];
  constructor(withExtra = false) { this.e = withExtra ? [] : null; }
  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, r: number, g: number, b: number, e0 = 0, e1 = 0, e2 = 0) {
    this.p.push(x, y, z); this.n.push(nx, ny, nz); this.c.push(r, g, b); this.e?.push(e0, e1, e2);
    return this.p.length / 3 - 1;
  }
  tri(a: number, b: number, c: number) { this.i.push(a, b, c); }
  get empty() { return this.i.length === 0; }
  build(): MeshArrays | null {
    if (this.empty) return null;
    return { positions: new Float32Array(this.p), normals: new Float32Array(this.n), colors: new Float32Array(this.c), ...(this.e ? { extra: new Float32Array(this.e) } : {}), indices: new Uint32Array(this.i) };
  }
}
/** Vertex colours are linear; palette entries are authored as sRGB hex. */
const linear = (c: number) => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
const rgb = (hex: number): [number, number, number] => [linear(((hex >> 16) & 255) / 255), linear(((hex >> 8) & 255) / 255), linear((hex & 255) / 255)];
const shade = (c: [number, number, number], k: number): [number, number, number] => [c[0] * k, c[1] * k, c[2] * k];
const mix = (a: [number, number, number], b: [number, number, number], t: number): [number, number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

// Linear-space vertex tints; asphalt matches the ridden road material tint.
const ASPHALT = rgb(0x555555), SERVICE = rgb(0x5c5c5a), PAVING = rgb(0x9c998f), GRAVEL = rgb(0x8a7a60), DIRT = rgb(0x7f6b52);
const BALLAST = rgb(0x7d766b), RAIL = rgb(0x4a4a4e), STREAM = rgb(0x3b6f78);
/** Linear tints of the painted surfaces: road mask channels R, G, B, and the stream mask. */
export const SURFACE_TINT = { asphalt: ASPHALT, paving: rgb(0xb4b2ab), dirt: DIRT, water: STREAM, cycle: rgb(0x8a3d36) } as const;
/** House renders: whites, creams, the ochres and pale yellows of Pannonian villages, a few pastels. */
const WALLS = [0xf1ede4, 0xefe3c6, 0xeed9a8, 0xe8c98f, 0xf2e2c4, 0xe6d9c3, 0xdfe2dc, 0xe9d2bd, 0xd9e0e2, 0xf0dcb0].map(rgb);
/** Apartment blocks, as the reference sheet: sand, beige, grey-beige and warm grey renders, a
 *  terracotta; classic blocks (facade variants 7–9) take light stone. */
const BLOCK_WALLS = [0xe2cc9e, 0xe7d8bb, 0xcfc5b3, 0xd9c7a2, 0xc9c1b5, 0xb97a60, 0xe4d3b0, 0xd5cab6].map(rgb);
const CLASSIC_STONE = [0xddcfb2, 0xd6c8ab, 0xe3d7bf].map(rgb);
const INDUSTRIAL_WALLS = [0xb9bcbc, 0xa9adb0, 0xc4c1b8, 0x9fa6a9].map(rgb);
const BRICKS = [0xbc8a76, 0xb0806e, 0xc49480, 0xa87868, 0xb89282].map(rgb);
/**
 * A mapped building colour in the reference palette: reds and browns are face brick (drawn with
 * courses, in BRICKS tones), anything else a light render of its hue (lightness .68–.9,
 * saturation at most .32), so a dark or garish tag never makes a black or neon block.
 */
export function mappedWall(hex: number): { brick: boolean; hex: number } {
  const r = ((hex >> 16) & 255) / 255, g = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  let h = 0;
  if (d) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  if (s > .25 && l < .62 && (h < 32 || h > 340)) return { brick: true, hex };
  const L = Math.max(.68, Math.min(.9, l)), S = Math.min(.32, s), c = (1 - Math.abs(2 * L - 1)) * S, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = L - c / 2;
  const [r1, g1, b1] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  const byte = (v: number) => Math.round((v + m) * 255);
  return { brick: false, hex: (byte(r1) << 16) | (byte(g1) << 8) | byte(b1) };
}
const TILE_ROOFS = [0xa9624c, 0xb46c52, 0x9c5c4a, 0xae735a, 0xa36a54, 0x8e6254].map(rgb);
const FLAT_ROOFS = [0x7a7874, 0x86837d, 0x6f706f, 0x8c8a84].map(rgb);

// ─── land cover colours (sRGB bytes) ────────────────────────────────
// Industrial land (works, garages, quarries) is a zoning outline round whole plots, not a paved
// surface: worn, dry ground a little greyer than the residential green. As concrete grey it read
// as one vast slab smeared into the verges by the 2 m cover texels.

export const COVER: Record<number, [number, number, number]> = {
  [AreaKind.None]: [118, 158, 74], [AreaKind.Grass]: [112, 164, 72], [AreaKind.Park]: [98, 158, 66], [AreaKind.Forest]: [62, 104, 50],
  [AreaKind.Scrub]: [116, 136, 72], [AreaKind.Wetland]: [96, 128, 84], [AreaKind.Sand]: [214, 196, 150], [AreaKind.Rock]: [150, 145, 134],
  [AreaKind.Residential]: [128, 150, 96], [AreaKind.Commercial]: [132, 148, 102], [AreaKind.Industrial]: [138, 144, 106],
  [AreaKind.Cemetery]: [104, 146, 78], [AreaKind.Sports]: [96, 162, 70], [AreaKind.Railway]: [140, 132, 118], [AreaKind.Orchard]: [120, 158, 72],
  [AreaKind.Vineyard]: [138, 146, 82], [AreaKind.Water]: [58, 92, 96], [AreaKind.Building]: [120, 116, 108], [AreaKind.Paved]: [146, 146, 144],
};
export const CROPS: [number, number, number][] = [[196, 176, 96], [210, 190, 116], [128, 160, 74], [104, 140, 62], [150, 118, 82], [172, 160, 88], [140, 150, 70], [186, 168, 110]];
/** Mapped streets and paths are painted into the ground (see `roadMask`): MASK² texels per
 *  chunk of signed distance to the surface edge, ±MASK_RANGE m at 1/MASK_SCALE m steps. */
export const MASK = 256, MASK_RANGE = 4, MASK_SCALE = 32;
/** A painted surface's share of a mask texel (a byte) from the signed distance at its centre. */
const maskCoverage = (d: number, cell: number) => Math.round(255 * Math.max(0, Math.min(1, .5 - d / cell)));
/** Paths are painted at least this half-width, so the 2 m mask texels keep them continuous (m). */
const PATH_HALF_MIN = 1.1;
/** A narrow band's two fields (`paintStrip`) hold a texel's value of the band's far edge only
 *  within this of that edge (m): 2√2 texels, as far as a bilinear sample of an edge point reaches. */
const STRIP_LINEAR = 2.9;
/** Raised sidewalks in town where the map gives no width, by street class (m; 0 = none): 3–4 m as
 *  the reference town streets (gameplay1, 3) measure against the rider, main streets widest;
 *  motorways, trunks, service roads, tracks and paths none. (Were 3.2, 3.2, 2.8, 2.2.) */
export const SIDEWALK_WIDTH: Partial<Record<RoadKind, number>> = SIDEWALK_BY_KIND;
/** Class carriageway widths the route world was built with before `roadWidth` gave minor streets
 *  3 m lanes: a road still that wide was never mapped wider and takes today's class width. */
const LEGACY_WIDTH: Partial<Record<RoadKind, number>> = { [RoadKind.Minor]: 5.5 };
/** A paved path this close outside a street's sidewalk, and parallel to it, is the sidewalk itself (m). */
const SIDEWALK_TWIN = 6;
/** Mapped layout (`StreetSection`): street trees stand in a verge at least this wide (m). */
const VERGE_TREE = 2.6;
/** Narrowest sidewalk kept where a wall stands close to the kerb (m). */
const SIDEWALK_MIN = .9;
/** Kerb height (m). */
export const KERB = KERB_HEIGHT;
/** Street trees: on sidewalks at least TREE_SIDEWALK wide, every TREE_SPACING metres, in a pit
 *  TREE_KERB out from the kerb (the references' trees line the kerb), at least TREE_CORNER along
 *  the street from any other carriageway (junction corners). */
const TREE_SIDEWALK = 3, TREE_SPACING = 10, TREE_KERB = .9, TREE_CORNER = 3;
/** A street tree stands at least this far off the ride's asphalt (its lane), the ridden street's
 *  own trees on its sidewalks as any street's (m). */
const TREE_RIDE_CLEAR = .3;
const TOWN_COVER = new Set<number>([AreaKind.Residential, AreaKind.Commercial, AreaKind.Industrial, AreaKind.Paved]);
/** Lane dashes on mapped streets in the ridden road's rhythm (Road.tsx: 2 of every 5 of its 2 m
 *  segments, a 4 m dash and a 6 m gap) and its line widths (0.1 m lane lines, 0.12 m edge lines);
 *  none within LINE_CLEAR_END of a chain end (junctions) (m). */
const LINE_DASH_EVERY = 10, LINE_DASH_ON = 4, LINE_CLEAR_END = 9, LINE_HALF = .05, EDGE_LINE_HALF = .06;
/** Zebra crossings (see `crossings`): bar width and pitch across the street, length along it (main
 *  streets longer), clearance from each kerb (m); at signals a stop line STOP_LINE wide STOP_GAP
 *  before the bars (m). */
const CROSSING_BAR = .5, CROSSING_PITCH = 1, CROSSING_LENGTH = 3, CROSSING_LENGTH_MAIN = 4, CROSSING_KERB_CLEAR = .3, STOP_LINE = .4, STOP_GAP = 1.5;
/** Street pieces whose ends lie within CHAIN_JOIN, running on straight (cosine at least
 *  CHAIN_STRAIGHT), continue one another (m). */
const CHAIN_JOIN = .3, CHAIN_STRAIGHT = .85;
/** Markings stop this far beyond a lower-class side street's kerb (its corner's return) (m). */
const SIDE_STREET_CLEAR = 5;
/** Carriageways at least this wide are four lanes; solid lines are drawn in pieces this long (m). */
const FOUR_LANES = 9.5, SOLID_STEP = 2;
const LINE_PAINT = rgb(0xdcdcd6);
/** Street lamp spacing along a town street (m); main streets stagger them across both sides. */
export const LAMP_SPACING = 40;
/** Banks beside mapped water: ground below the water level rises to BANK_RISE above it within
 *  BANK_TOP of the shore (a terrain cell, so the shoreline itself is above the water) and eases
 *  back by BANK; never by more than BANK_MAX_LIFT, which would be a wrong level (m). */
const BANK_TOP = 8, BANK = 20, BANK_RISE = .25, BANK_MAX_LIFT = 4;
/** Made ground steeper than this (ground normal y; 1:1.5 is 0.83) is a retaining face, painted
 *  in its light concrete. */
const MADE_FACE = .78, RETAINING_FACE: [number, number, number] = [176, 172, 164];
/** Beside a road bed on the ground, fill keeps off a verge this wide beyond the bed's own verge
 *  (half the terrain cell: the 8 m triangles at the carriageway's edge stay flat) (m). */
const BED_FLAT = 4;
/** Fill looks for road beds on the ground this far round (m). */
const BED_REACH = 16;
/** Low-poly water: lattice triangle size (m). */
export const WATER_FACET = 7;
/** Stream channels: bed depth (scaled with the stream's width) and bank width (m). */
const CHANNEL_MIN_DEPTH = .3, CHANNEL_MAX_DEPTH = 1.4, CHANNEL_BANK = 1.8;
/** Height of a pier deck above the water (m). */
const PIER_CLEARANCE = 1.2;
/** Overpasses: a mapped bridge shorter than OVERPASS_MAX_LENGTH whose deck would pass within
 *  OVERPASS_CLEARANCE of the ridden road (within RIDE_REACH of its centre line) is drawn on the ground (m). */
const OVERPASS_MAX_LENGTH = 150, OVERPASS_CLEARANCE = 4.5, RIDE_REACH = 6;
/** A mapped deck that nowhere rises this far above the ground under it is drawn on the ground (m). */
const LOW_DECK = 2.5;
/** Mapped bridge decks this close to a ridden bridge share its height (fully within
 *  TWIN_DECK_REACH: one structure, on the ridden bridge's piers). */
const RIDDEN_DECK_REACH = 45;
export const TWIN_DECK_REACH = RIDDEN_DECK_REACH * .6;
/** Past the ridden deck's end a mapped twin eases back to its own profile over this length; a
 *  deck coming this close to the ridden centre line crosses it (m). */
const TWIN_FEATHER = 80, TWIN_CROSSING = 2.5;
/** Close-up detail strength per cover (texture alpha); natural ground is 255. */
const DETAIL: Partial<Record<AreaKind, number>> = {
  [AreaKind.Water]: 0, [AreaKind.Building]: 30, [AreaKind.Paved]: 120, [AreaKind.Commercial]: 130, [AreaKind.Industrial]: 200, [AreaKind.Railway]: 140, [AreaKind.Sand]: 150,
};
/** Land-cover alpha 1..ROW_CODES encodes field row directions; detail strengths start above. */
export const ROW_CODES = 18;
/** Towns and water from a distance: roofs and walls, and water reflecting the sky. */
const FAR_TOWN: [number, number, number] = [152, 136, 118], FAR_WATER: [number, number, number] = [104, 136, 150];
/** Even-odd point test over all rings of one area. */
function insideRings(rings: readonly number[][], x: number, z: number): boolean {
  let inside = false;
  for (const ring of rings) for (let i = 0, n = ring.length / 2, j = n - 1; i < n; j = i++) {
    const zi = ring[i * 2 + 1], zj = ring[j * 2 + 1];
    if ((zi > z) !== (zj > z) && x < ring[j * 2] + (ring[i * 2] - ring[j * 2]) * (z - zj) / (zi - zj)) inside = !inside;
  }
  return inside;
}
/** Footprint boxes, a hair wider than the ring (so rounding at its edge never decides). */
const footprintBoxes = new WeakMap<WorldBuilding, Float64Array>();
/** `insideRings` for a building footprint, behind its box (a point lookup asks many buildings). */
function insideFootprint(b: WorldBuilding, x: number, z: number): boolean {
  let box = footprintBoxes.get(b);
  if (!box) { const r = ringBox([b.ring]); footprintBoxes.set(b, box = Float64Array.of(r.minX - 1e-6, r.minZ - 1e-6, r.maxX + 1e-6, r.maxZ + 1e-6)); }
  return x >= box[0] && x <= box[2] && z >= box[1] && z <= box[3] && insideRings([b.ring], x, z);
}
/** Paint order: later kinds cover earlier ones. */
const PAINT_ORDER: AreaKind[] = [AreaKind.Residential, AreaKind.Commercial, AreaKind.Industrial, AreaKind.Railway, AreaKind.Cemetery, AreaKind.Sports, AreaKind.Paved,
  AreaKind.Farmland, AreaKind.Orchard, AreaKind.Vineyard, AreaKind.Grass, AreaKind.Park, AreaKind.Scrub, AreaKind.Wetland, AreaKind.Sand, AreaKind.Rock, AreaKind.Forest];

export interface ChunkWorldLayers {
  /** Bridge decks and rails (streets and paths on the ground are painted, see `roadMask`). */
  roads: MeshArrays | null;
  /** Centre dashes of main streets. */
  markings: MeshArrays | null;
  /** Raised sidewalks with kerbs along town streets (drawn near the camera only). */
  sidewalks: MeshArrays | null;
  /** Building details: balconies, cornices, doors, chimneys, roof housings (near only). */
  buildingDetails: MeshArrays | null;
  structures: MeshArrays | null;
  water: MeshArrays | null;
  buildings: MeshArrays | null;
  /** Fortification walls, full (drawn near the camera only) and as the far prism (`fortress.ts`). */
  forts: MeshArrays | null;
  fortsFar: MeshArrays | null;
  /** RGBA land-cover texture, `textureSize`² texels covering the chunk. */
  texture: Uint8Array;
  textureSize: number;
  /** RGBA road mask, MASK² texels covering the chunk (see `roadMask`). */
  roadMask: Uint8Array;
  /** Stream (R), cycle lane (G, A) and footpath (B) distance mask, RGBA, MASK² texels covering the chunk (see `streamMask`). */
  streamMask: Uint8Array;
  /** RGBA, MASK² texels covering the chunk: R the unpaved tracks' and paths' second field, G B A the
   *  cycle lane, footpath and unpaved coverage (see `roadMask` and `streamMask`). */
  lineMask: Uint8Array;
  /** The exact ground roads (`vectorRoads`): RGBA32UI texels, VEC_WIDTH wide, `height` rows. */
  vectors?: { data: Uint32Array; height: number } | null;
}

/** A clipped shrub: a once-subdivided icosahedron, slightly squashed, each facet its own tone. */
function addShrub(out: MeshBuilder, x: number, y: number, z: number, r: number, color: [number, number, number], seed: number) {
  const t = (1 + Math.sqrt(5)) / 2;
  const base = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(v => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; });
  const faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const mid = (a: number[], b: number[]) => { const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], l = Math.hypot(m[0], m[1], m[2]); return [m[0] / l, m[1] / l, m[2] / l]; };
  let f = 0;
  for (const [ia, ib, ic] of faces) {
    const a = base[ia], b = base[ib], c = base[ic], ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
    for (const tri of [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]]) {
      const pts = tri.map(v => [x + v[0] * r, y + r * .82 + v[1] * r * .82, z + v[2] * r]);
      const nx = tri[0][0] + tri[1][0] + tri[2][0], ny = tri[0][1] + tri[1][1] + tri[2][1], nz = tri[0][2] + tri[1][2] + tri[2][2], nl = Math.hypot(nx, ny, nz) || 1;
      const k = .86 + hash(seed, f++) * .28, c2 = shade(color, k);
      const ids = pts.map(p => out.vertex(p[0], p[1], p[2], nx / nl, ny / nl, nz / nl, ...c2));
      orientedTri(out, ids[0], ids[1], ids[2], [nx / nl, ny / nl, nz / nl]);
    }
  }
}

/**
 * A clipped hedge from (ax, az) to (bx, bz), `h` tall over ground heights ya/yb, `half` its
 * half depth: sides, chamfered top edges and a flat top in facets HEDGE_FACET long with their
 * own tones, and end caps. Corners are nudged by a hash of their position, so neighbouring
 * facets share them and the surface stays closed.
 */
function addHedge(out: MeshBuilder, ax: number, az: number, ya: number, bx: number, bz: number, yb: number, h: number, half: number, seed: number, capStart = true, capEnd = true) {
  const len = Math.hypot(bx - ax, bz - az);
  if (len < .05) return;
  const ux = (bx - ax) / len, uz = (bz - az) / len, px = -uz, pz = ux, n = Math.max(1, Math.round(len / HEDGE_FACET)), c = Math.min(HEDGE_ROUND, half * .5, h * .4);
  // Cross-section (across, up): foot, shoulder, top edge on each side.
  const section = [[-half, -.1], [-half, h - c], [-half + c, h], [half - c, h], [half, h - c], [half, -.1]];
  const at = (k: number, j: number): [number, number, number] => {
    const t = k / n, x = ax + (bx - ax) * t, z = az + (bz - az) * t, y = ya + (yb - ya) * t, [v, w] = section[j];
    const jig = j > 0 && j < 5 ? (hash(Math.round(x * 20) + j, Math.round(z * 20)) - .5) * .08 : 0;
    return [x + px * (v + jig), y + w + jig, z + pz * (v + jig)];
  };
  for (let k = 0; k < n; k++) for (let j = 0; j < 5; j++) {
    const p0 = at(k, j), p1 = at(k + 1, j), p2 = at(k + 1, j + 1), p3 = at(k, j + 1);
    const ex = p1[0] - p0[0], ey = p1[1] - p0[1], ez = p1[2] - p0[2], fx = p3[0] - p0[0], fy = p3[1] - p0[1], fz = p3[2] - p0[2];
    let nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx; const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
    const mx = (p0[0] + p2[0]) / 2 - (ax + bx) / 2, mz = (p0[2] + p2[2]) / 2 - (az + bz) / 2, outward = nx * (mx * px + mz * pz) * px + nz * (mx * px + mz * pz) * pz + ny;
    if (outward < 0) { nx = -nx; ny = -ny; nz = -nz; }
    const color = shade(j === 2 ? HEDGE_TOP : j === 0 || j === 4 ? HEDGE_SIDE : shade(HEDGE_TOP, .92), .86 + hash(seed + k, j) * .28);
    const ids = [p0, p1, p2, p3].map(p => out.vertex(p[0], p[1], p[2], nx, ny, nz, ...color));
    orientedQuad(out, ids[0], ids[1], ids[2], ids[3], [nx, ny, nz]);
  }
  for (const [k, sign] of [[0, -1], [n, 1]] as const) {
    if (!(k ? capEnd : capStart)) continue;
    const pts = section.map((_, j) => at(k, j)), ids = pts.map(p => out.vertex(p[0], p[1], p[2], ux * sign, 0, uz * sign, ...HEDGE_SIDE));
    for (let j = 1; j + 1 < ids.length; j++) orientedTri(out, ids[0], ids[j], ids[j + 1], [ux * sign, 0, uz * sign]);
  }
}

/**
 * A cornice round a flat roof: one closed band along the footprint (`ring`, walls facing out by
 * `flip`), `depth` proud of the walls and `inset` over the roof, from y0 to y1, mitred at the
 * corners. Eight triangles a wall (outer face, top, underside, the inner lip on the roof); the
 * box a wall it replaces cost twelve and overlapped its neighbours at every corner.
 */
export function addCornice(out: MeshBuilder, ring: readonly number[], flip: number, y0: number, y1: number, depth: number, inset: number, color: [number, number, number]) {
  const m = ring.length / 2, pts: number[][] = [];
  for (let i = 0; i < m; i++) { const j = (i + 1) % m; if (Math.hypot(ring[j * 2] - ring[i * 2], ring[j * 2 + 1] - ring[i * 2 + 1]) >= .05) pts.push([ring[i * 2], ring[i * 2 + 1]]); }
  const n = pts.length;
  if (n < 3) return;
  const normal = (i: number) => { const a = pts[i], b = pts[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[1] - a[1]) / l * flip, -(b[0] - a[0]) / l * flip]; };
  // Mitred offsets at each corner, capped at three times the offset on sharp corners.
  const miter = (i: number) => {
    const a = normal((i + n - 1) % n), b = normal(i), mx = a[0] + b[0], mz = a[1] + b[1], ml = Math.hypot(mx, mz);
    if (ml < 1e-6) return b;
    const cos = (mx * b[0] + mz * b[1]) / ml, k = Math.min(3, 1 / Math.max(cos, 1 / 3));
    return [mx / ml * k, mz / ml * k];
  };
  const mit = pts.map((_, i) => miter(i)), top = shade(color, 1.06), under = shade(color, .8);
  const P = (i: number, d: number, y: number) => [pts[i][0] + mit[i][0] * d, y, pts[i][1] + mit[i][1] * d];
  const face = (a: number[], b: number[], c: number[], d: number[], nrm: number[], col: [number, number, number]) => {
    const ids = [a, b, c, d].map(p => out.vertex(p[0], p[1], p[2], nrm[0], nrm[1], nrm[2], ...col));
    orientedQuad(out, ids[0], ids[1], ids[2], ids[3], nrm);
  };
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, [nx, nz] = normal(i);
    face(P(i, depth, y0), P(j, depth, y0), P(j, depth, y1), P(i, depth, y1), [nx, 0, nz], color);
    face(P(i, -inset, y1), P(j, -inset, y1), P(j, depth, y1), P(i, depth, y1), [0, 1, 0], top);
    face(P(i, 0, y0), P(j, 0, y0), P(j, depth, y0), P(i, depth, y0), [0, -1, 0], under);
    face(P(i, -inset, y1 - .14), P(j, -inset, y1 - .14), P(j, -inset, y1), P(i, -inset, y1), [-nx, 0, -nz], color);
  }
}

/** A box around (x, z): from y0 to y1, half extents hx along `angle`, hz across; no windows.
 *  No underside unless `bottom` (a balcony slab seen from the street): everything else stands on
 *  the ground or a roof, where the underside is never seen. */
export function addBox(out: MeshBuilder, x: number, z: number, y0: number, y1: number, hx: number, hz: number, angle: number, color: [number, number, number], bottom = false) {
  const c = Math.cos(angle), s = Math.sin(angle), P = (u: number, v: number) => [x + u * c - v * s, z + u * s + v * c] as const;
  const corners = [P(-hx, -hz), P(hx, -hz), P(hx, hz), P(-hx, hz)];
  for (let k = 0; k < 4; k++) {
    const [ax, az] = corners[k], [bx, bz] = corners[(k + 1) % 4], ex = bx - ax, ez = bz - az, l = Math.hypot(ex, ez) || 1, nx = ez / l, nz = -ex / l;
    const mx = (ax + bx) / 2 - x, mz = (az + bz) / 2 - z, sign = nx * mx + nz * mz >= 0 ? 1 : -1;
    const v = [out.vertex(ax, y0, az, nx * sign, 0, nz * sign, ...color), out.vertex(bx, y0, bz, nx * sign, 0, nz * sign, ...color), out.vertex(bx, y1, bz, nx * sign, 0, nz * sign, ...color), out.vertex(ax, y1, az, nx * sign, 0, nz * sign, ...color)];
    orientedQuad(out, v[0], v[1], v[2], v[3], [nx * sign, 0, nz * sign]);
  }
  const t = corners.map(([cx, cz]) => out.vertex(cx, y1, cz, 0, 1, 0, ...shade(color, 1.06)));
  orientedQuad(out, t[0], t[1], t[2], t[3], [0, 1, 0]);
  if (!bottom) return;
  const bt = corners.map(([cx, cz]) => out.vertex(cx, y0, cz, 0, -1, 0, ...shade(color, .8)));
  orientedQuad(out, bt[0], bt[1], bt[2], bt[3], [0, -1, 0]);
}
/** Blocks up to this height (m) with a simple footprint get a tiled hip roof. */
const LOW_BLOCK = 10.5;
/** Footprint area over its oriented bounding box area (1 = a rectangle). */
function rectangularity(ring: readonly number[]): number {
  const box = orientedBox(ring);
  if (!box) return 0;
  let area = 0;
  for (let i = 0, n = ring.length / 2; i < n; i++) { const j = (i + 1) % n; area += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1]; }
  return Math.abs(area) / 2 / Math.max(1e-6, box.length * box.width);
}
/** Blocks this tall are towers: balcony stacks on every side, a crown storey (m). */
const TOWER = 30;
/** Blocks: 4 m ground floor, then 3 m storeys in 3.1 m window bays (as the facade shader). */
const GROUND_FLOOR = 4, BLOCK_BAY = 3.1;
/** Office blocks: height range (m), share of mid-rise blocks off commercial land, frame render. */
const OFFICE_MIN = 10, OFFICE_MAX = 40, OFFICE_SHARE = .08, OFFICE_FRAME = rgb(0xe6e4df);
const ringCentre = (ring: readonly number[]): [number, number] => { let x = 0, z = 0; const n = ring.length / 2; for (let i = 0; i < n; i++) { x += ring[i * 2]; z += ring[i * 2 + 1]; } return [x / n, z / n]; };
/** Nominal window bay by building kind (m), as the facade shader draws them. */
const FACADE_BAY: Record<BuildingKind, number> = { [BuildingKind.Shed]: 3.6, [BuildingKind.House]: 3.6, [BuildingKind.Block]: BLOCK_BAY, [BuildingKind.Industrial]: 6 };
/** Walls shorter than this carry no window (m). */
const BLANK_WALL = 1.9;
/**
 * Window bays fitted to one wall: a whole number of equal bays, each close to the kind's nominal
 * bay, so no window is ever cut by a corner. 0 for a wall too short for one.
 */
export function wallBays(len: number, kind: BuildingKind): { n: number; bay: number } {
  if (len < BLANK_WALL) return { n: 0, bay: 0 };
  const n = Math.max(1, Math.round(len / FACADE_BAY[kind]));
  return { n, bay: len / n };
}
const BALCONY_DEPTH = 1.25, BALCONY_SLAB = rgb(0xdcd8cf), BALCONY_GLASS = rgb(0x9fb6c6), BALCONY_RAIL = rgb(0x33383e);
/** Shopfront awnings: charcoal, bottle green, burgundy; a share of shop blocks carry them. */
const AWNINGS = [0x3c3f44, 0x2f5e45, 0x8e3434].map(rgb), AWNING_SHARE = .55;
const PLANTER = rgb(0x8f8c86), SHRUB = rgb(0x4f8a32);
const DOORS = [0x5b3a29, 0x2f4a5c, 0x6b2d2a, 0x3d4b35, 0x4a4a4a, 0x7a5a3a];
/** Bridge concrete: light, weathered (dark structures read as black slabs against the sky). */
const BRIDGE_CONCRETE = rgb(0xcac6bd), BRIDGE_STEEL = rgb(0x8a949b);
/** Mapped decks: girder depth (deeper on decks longer than DEEP_DECK_LENGTH), edge beam
 *  (width, top above the deck) and steel railing on it (height, inset from the edge) (m). */
const DECK_DEPTH = .7, DEEP_DECK = 1.4, DEEP_DECK_LENGTH = 100, DECK_EDGE = .4, DECK_EDGE_TOP = .25, DECK_RAIL = 1.1, DECK_RAIL_IN = .18;
/** Mapped bridge piers: about every PIER_STEP m where the deck stands PIER_MIN_CLEAR above the ground (m). */
const PIER_STEP = 32, PIER_MIN_CLEAR = 2.2;
/** A mapped deck's dry end sits DECK_SEAM_LIFT above the finished ground (its approach street is
 *  painted on the ground); the correction eases out over DECK_SEAM m, half the deck at most (m). */
const DECK_SEAM = 16, DECK_SEAM_LIFT = .03;
/** Abutment under a mapped deck's dry end: its length along the deck (m). */
const ABUTMENT = 1.6;
/** A deck end more than this above the finished ground stands on its abutment, unseamed (m). */
const DECK_SEAM_MAX = 1.2;
/** An end with water this far beyond it (m) is not on a bank. */
const DECK_SEAM_BEYOND = 6;
/** Clipped hedges (medians; garden fronts are the plots', `plots.ts`). */
const HEDGE_SIDE = rgb(0x578c38), HEDGE_TOP = rgb(0x72a444);
/** Clipped hedges as the reference: rounded top edges (a HEDGE_ROUND chamfer) and facets about
 *  HEDGE_FACET long, each its own tone, so a hedge reads as leaves, not a green box (m). */
const HEDGE_ROUND = .2, HEDGE_FACET = 1.8;
/** Boulevard medians: strip widths that get a hedge, the hedge height, and a gap every so often (m). */
const MEDIAN_MIN = 2.5, MEDIAN_MAX = 12, MEDIAN_HEDGE = .75, MEDIAN_BREAK = 36;
/** A median strip shorter than this is a junction island: paved, no hedge (m). */
const MEDIAN_RUN = 30;
/** Medians are traced along a street only this far round the chunk: a strip reaching in from
 *  there is longer than MEDIAN_RUN (street vertices are at most 4 m apart) (m). */
const MEDIAN_REACH = MEDIAN_RUN + 8;
/** Roof eaves fascia depth and colour. */
const FASCIA = .2, FASCIA_TINT = rgb(0xe8e4dc);
/** Mansard roofs on classic blocks (the old town's fronts, as the reference town buildings): a
 *  steep slate slope MANSARD_RISE high, inset MANSARD_INSET from the eaves, a flat top, and a
 *  dormer over every window bay of the long sides. Only on classic blocks this tall (m). */
const MANSARD_RISE = 2.9, MANSARD_INSET = 1.15, MANSARD_MIN = 8, MANSARD_MAX = 24;
const MANSARDS = [0x5d636b, 0x676a6e, 0x545a62].map(rgb), DORMER_FRAME = rgb(0xe9e6df), DORMER_GLASS = rgb(0x33414f);
/** Blocks within SHOP_STREET of a street carriageway have shops on the ground floor (this share of them) (m). */
const SHOP_STREET = 6, SHOP_SHARE = .9;

/** Per-vertex mitred side vectors of a line (left of its direction, scaled by the mitre). */
export function sideVectors(line: PreparedLine): { sx: Float32Array; sz: Float32Array } {
  const n = line.x.length, sx = new Float32Array(n), sz = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    let dx0 = line.x[i] - line.x[a], dz0 = line.z[i] - line.z[a], dx1 = line.x[b] - line.x[i], dz1 = line.z[b] - line.z[i];
    const l0 = Math.hypot(dx0, dz0) || 1, l1 = Math.hypot(dx1, dz1) || 1;
    dx0 /= l0; dz0 /= l0; dx1 /= l1; dz1 /= l1;
    if (i === 0) { dx0 = dx1; dz0 = dz1; } if (i === n - 1) { dx1 = dx0; dz1 = dz0; }
    let px = -(dz0 + dz1), pz = dx0 + dx1; const pl = Math.hypot(px, pz) || 1; px /= pl; pz /= pl;
    const miter = Math.min(2, 1 / Math.max(.5, px * -dz1 + pz * dx1));
    sx[i] = px * miter; sz[i] = pz * miter;
  }
  return { sx, sz };
}

/** What street work needs to know about a place: whether it is town, and how far the ride is (for
 *  props that must keep out of the rider's lane; the ridden road itself is one of the mapped roads,
 *  `WorldRoad.ride`, drawn as every other). */
export interface StreetContext { town: (x: number, z: number) => boolean; ride: (x: number, z: number, reach?: number) => number; rideHalf?: (x: number, z: number) => number;
  /** The rider's own line passes this near (x, z): a kerb here would be under the bike. */
  rider?: (x: number, z: number) => boolean;
  /** The chunk being built: street work outside it (plus a margin) is skipped. */
  bounds?: { minX: number; minZ: number; maxX: number; maxZ: number } }
/** Margin round the chunk within which sidewalk paths are computed (m). */
const PATH_MARGIN = 24;
/** A sidewalk sample on one side of a street: from the kerb (a) out to the sidewalk's back (b);
 *  its width w (narrowed where a wall stands closer), the width it has unnarrowed (f), and the
 *  verge between the kerb and the paving (v; 0 when the paving starts at the kerb). */
export interface SidewalkPoint { ax: number; az: number; bx: number; bz: number; w: number; f: number; v: number }
/** Street network (streetNetwork.ts): lines this far round a chunk take part (corners look ~30 m
 *  along their kerbs); kerbs and sidewalks are raised within NETWORK_REACH of the ride, painted
 *  beyond; the painted asphalt reaches RETURN_GROW past a rounded kerb return, under its kerb (m). */
const NETWORK_MARGIN = 40, NETWORK_REACH = 160, RETURN_GROW = .15;
/** A band this far inside the ride's width is ridden over: it lies flush (m). */
const RIDDEN_IN = .6;
/** Narrowest paving kept where a cycle track runs along a sidewalk (m): narrower, the kerb stone alone. */
const BAND_CLIP = .5;

/** A paved cycleway: painted as a red cycle lane. */
const isCycleway = (line: PreparedLine) => !line.rail && !line.unpaved && line.kind === RoadKind.Cycleway;
/** A paved footway or path: painted as a grey asphalt footpath with white edge lines (gameplay2),
 *  unless it is a street's sidewalk (painted with the street, `roadMask`). Along town water the
 *  quay's raised promenade (riverside.ts) runs beside it, out to its painted edge. */
const isFootpath = (line: PreparedLine) => !line.sidewalk && !line.rail && !line.unpaved && !line.bridge && (line.kind === RoadKind.Footway || line.kind === RoadKind.Path);
/** A footpath meeting a carriageway or a cycle track runs on PATH_UNDER beneath it (their surface
 *  wins); one running within PATH_GAP of a cycle track fills the gap up to it: the two share one
 *  edge (m). */
const PATH_UNDER = .4, PATH_GAP = 1;
/** Painted cycle lanes and footpaths are at least this half-width where the map gives no width:
 *  3 m, as the reference's red track and grey footpath (was 2.4 m for cycle lanes) (m). */
const CYCLE_HALF_MIN = 1.5, FOOTPATH_HALF = 1.5;
/** A painted lane is tested for running over another street every this many metres (m; see `laneStrip`). */
const LANE_PROBE = 2;
/** Exact ground roads (`vectorRoads`): lines are packed from this far round the chunk; a
 *  primitive is listed in the cells within its half width and VEC_REACH (its anti-aliasing, the
 *  kerb's shading beside it: the ground shader's 1.5 m verge and 1.6 m edge band), so the exact
 *  distances are complete wherever the shader reads them (at .6 m, 2% of the verge beside a kerb
 *  missed its road and lost the smooth shading) (m). */
const VEC_MARGIN = 20, VEC_REACH = 1.6;
/** Cycle lanes and edge lines stop this far out from a crossing street's carriageway, about where
 *  its kerb return begins; lane lines and centre lines at its edge (m). */
const LANE_MOUTH = 2.5;
/** Half the painted width of a path or track (its edge on the ground): mapped width or the kind's minimum. */
export const pathHalf = (line: Readonly<PreparedLine>) => Math.max(line.width / 2, line.unpaved ? PATH_HALF_MIN : isCycleway(line) ? CYCLE_HALF_MIN : isFootpath(line) ? FOOTPATH_HALF : PATH_HALF_MIN);

/** A line's box is taken from its mapped vertices; its densified points are stored in single
 *  precision, a few tenths of a millimetre off at these coordinates (m). */
const BOX_SLACK = .01;
/** Whether (x, z) lies more than `reach` outside a box (on any axis): no point of what it bounds
 *  is within `reach` of it. Callers pass their test's distance plus a hair, so rounding at the
 *  limit never decides. */
const outsideBox = (b: { minX: number; minZ: number; maxX: number; maxZ: number }, x: number, z: number, reach: number) => x < b.minX - reach || x > b.maxX + reach || z < b.minZ - reach || z > b.maxZ + reach;
/** Whether (x, z) lies more than `reach` outside the box of segment i of a line (vertices i - 1, i). */
const farFromSegment = (l: { x: ArrayLike<number>; z: ArrayLike<number> }, i: number, x: number, z: number, reach: number) => {
  const ax = l.x[i - 1], bx = l.x[i], az = l.z[i - 1], bz = l.z[i];
  return x < (ax < bx ? ax : bx) - reach || x > (ax > bx ? ax : bx) + reach || z < (az < bz ? az : bz) - reach || z > (az > bz ? az : bz) + reach;
};

/** Main streets carry a dashed centre line, as the ridden road does (mapped single-lane ones none;
 *  unmapped, a two-way street from 5.5 m, as the server keeps two lanes on). */
const dashed = (line: PreparedLine) => !line.rail && !line.unpaved && line.kind <= RoadKind.Tertiary && (line.lanes ? line.lanes >= 2 : line.width >= 5.5);

/** `pier`: a footway deck ending out on the water (0 start, 1 end, 2 both ends wet), drawn as a timber dock (`Riverside.dock`). */
export interface PreparedLine {
  /** The ride follows it (`WorldRoad.ride`); drawn as any road, except a ridden bridge (the ride's
   *  bridge draws it). Made from the GPS track (`WorldRoad.synthetic`). */
  ride?: true; synthetic?: true; sidewalk?: true; approach?:[boolean,boolean];
  /** Mapped as a bridge, drawn as a road on the ground (an overpass or deck the elevation data has no room for). */
  flat?: true;
  kind: number; width: number; bridge: boolean; unpaved: boolean; rail: boolean; pier?: 0 | 1 | 2; x: Float32Array; z: Float32Array; y: Float32Array; box: { minX: number; minZ: number; maxX: number; maxZ: number };
  /** Street layout: the cross-section of each segment (between vertices i and i + 1), and the
   *  carriageway's lanes, lanes against the line's direction and one-way (the same along a line). */
  sec?: (StreetSection | undefined)[]; lanes?: number; backward?: number; oneway?: boolean;
  /** Painted cycle lanes and parking inside the carriageway edge, cycle lanes alone, cycle tracks
   *  beside the kerb [left, right] (m). */
  edge?: [number, number]; cycle?: [number, number]; track?: [number, number];
  /** Streets: the chain of pieces continuing one another at their ends (same class, straight on;
   *  a way split where the ride joins it, where its layout changes) this piece belongs to, whether
   *  each end continues, and where the chain's arc length stands at this piece (`phase` at its
   *  start, running `dir` along it): lane markings run on through a chain, in one rhythm. */
  chain?: number; through?: [boolean, boolean]; phase?: number; dir?: 1 | -1;
  /** The pieces each end continues into (the chain's neighbours), if any. */
  link?: [PreparedLine | null, PreparedLine | null];
  /** Its drawn alignment (`alignment.ts`, straights and fillets, arc length from its start), and per
   *  vertex its arc length on it and the carriageway's half width there (tapered at joints with
   *  pieces of another width). Absent on bridges and rails (straight between their mapped nodes). */
  align?: Prim[]; at?: Float32Array; half?: Float32Array;
  /** Markings stop this far from each end (m; see `linkChains`). */
  clear?: [number, number];
  /** Bridges: girder depth under the deck (m), index in `decks` tags, and whether the ends
   *  have been fitted to the finished ground (`seamDeck`). */
  depth?: number; deck?: number; seamed?: true }
/** A mapped street, path or rail as the chunk builders see it (densified, heights resolved). */
export type StreetLine = Readonly<PreparedLine>;

/** The mapped sidewalk beside a segment on one side (1: the side `sideVectors` points to, which is
 *  right of the line's direction; -1 left), as offsets out from the kerb [from, to] (from = to:
 *  none); null where the layout has no word on it (the class rule applies). */
function mappedWalk(sec: StreetSection | undefined, side: number): [number, number] | null {
  const w = sec?.walk, k = side > 0 ? 2 : 0;
  return w && w[k] >= 0 ? [w[k], w[k + 1]] : null;
}
/**
 * Lane lines across a carriageway, as offsets right of the centre line (as `paintLine` takes them).
 * Mapped lanes: one-way, dashed dividers; two-way, the centre line where the lanes against the
 * line end (double solid from four lanes, else dashed) and dashed dividers; within the part the
 * cycle lanes and parking leave. Otherwise from the width: under 9.5 m two lanes, from it four.
 * Main roads (secondary and up) also solid edge lines 0.3 m in.
 */
function laneMarks(line: PreparedLine): { offset: number; dashed: boolean }[] {
  const half = line.width / 2, marks: { offset: number; dashed: boolean }[] = [];
  const left = -half + (line.edge?.[0] ?? 0), right = half - (line.edge?.[1] ?? 0);
  if (line.lanes && right - left > line.lanes * 2) {
    const n = line.lanes, lane = (right - left) / n, centre = line.oneway ? -1 : Math.min(n - 1, Math.max(1, line.backward ?? Math.floor(n / 2)));
    for (let k = 1; k < n; k++) {
      const offset = left + k * lane;
      if (k !== centre) marks.push({ offset, dashed: true });
      else if (n >= 4) marks.push({ offset: offset - .15, dashed: false }, { offset: offset + .15, dashed: false });
      else marks.push({ offset, dashed: true });
    }
  } else if (line.width >= FOUR_LANES) marks.push({ offset: -.15, dashed: false }, { offset: .15, dashed: false }, { offset: -half / 2, dashed: true }, { offset: half / 2, dashed: true });
  else marks.push({ offset: 0, dashed: true });
  if (line.kind <= RoadKind.Secondary) marks.push({ offset: left + .3, dashed: false }, { offset: right - .3, dashed: false });
  return marks;
}

const TEXTURE = 256;

export class WorldField {
  private readonly lines: PreparedLine[] = [];
  private readonly lineGrid = new BoxGrid<PreparedLine>(128);
  /** The ends of the ride's own decks (not drawn here, Bridge.tsx): a street ending at one carries on. */
  private readonly rideDeckEnds: number[] = [];
  private tunnelEnds:readonly {x:number;z:number}[]=[];
  tunnels:MappedTunnels|null=null;
  prepareTunnels(ground:(x:number,z:number)=>number,ridden:readonly TunnelProfile[]){
    // The ride near a bore, and whether it passes there on one of its own decks.
    const ride=this.ride,deck=this.riddenDeck,near=ride&&((x:number,z:number)=>{const r=ride(x,z);return r&&{y:r.y,d:r.d,half:r.half,deck:!!deck?.(x,z)};});
    this.tunnels=new MappedTunnels(this.world.tunnels??[],this.lines,ground,ridden,(x,z)=>this.inBuilding(x,z),near);
    this.continueTunnels([...this.tunnelEnds,...this.tunnels.ends()]);
  }
  continueTunnels(ends:readonly {x:number;z:number}[]){this.tunnelEnds=ends;this.lastNetwork=null;}
  private readonly conform = new SegmentGrid(40);
  /** Raised roads' fill (`embankment.ts`) and the beds of roads on the ground, which fill never buries. */
  private fills = new FillGrid();
  private readonly beds = new SegmentGrid(40);
  private readonly sidewalkPaths=new SegmentGrid(32);
  /** Standing water bodies (`standingWater.ts`), by index; while settling their levels the old
   *  banks are left out of the ground. */
  private readonly standing: boolean[];
  /** Their boxes grown by the bank ring's reach: x0, z0, x1, z1 each. */
  private readonly ringBoxes: number[] = [];
  private settling = false;
  /** Road and rail surfaces for vegetation clearance (includes bridges). */
  readonly clearance = new SegmentGrid(40);
  /** Bridge decks (tag: deck index), so that decks side by side read as one structure. */
  private readonly decks = new SegmentGrid(40);
  /** Stream beds, kept clear of trees and bushes. */
  private readonly streamClearance = new SegmentGrid(40);
  /** Street carriageways on the ground (no paths, rails or bridges): where sidewalks stop. */
  private readonly carriageways = new SegmentGrid(40);
  /** Painted paths at their painted half width, and streets with their town sidewalk band (`pavedEdge`). */
  private readonly paths = new SegmentGrid(40);
  private readonly walks = new SegmentGrid(40);
  /** Paved cycle tracks on the ground at their painted half width: where sidewalk paving stops. */
  private readonly cycleTracks = new SegmentGrid(16);
  /** Each line's index in `lines`. */
  private readonly lineIndex = new Map<PreparedLine, number>();
  private readonly water: PolygonIndex;
  private readonly waterGrid = new BoxGrid<number>(256);
  private readonly areaGrid = new BoxGrid<WorldArea>(256);
  private readonly buildingGrid = new BoxGrid<WorldBuilding>(128);
  private readonly passages: BuildingPassages;
  private readonly streams: { width: number; x: Float32Array; z: Float32Array; box: ReturnType<typeof ringBox> }[] = [];
  private readonly streamGrid = new BoxGrid<number>(256);
  private readonly probe = { edge: 0, d: 0, y: 0, half: 0, tag: 0, t: 0 };
  private readonly shoreProbe = { d: 0, owner: -1 };
  /** Sidewalk paths per street context (one chunk's work), line and side. */
  private readonly pathCache = new WeakMap<StreetContext, WeakMap<PreparedLine, Record<number, (SidewalkPoint | null)[]>>>();
  /** Mapped pedestrian crossings by the street line they lie on: centre and unit vector along it. */
  private readonly mappedCrossings = new Map<PreparedLine, { x: number; z: number; ux: number; uz: number; kind: number }[]>();
  /** Quays, docks and bank props (`riverside.ts`). */
  readonly riverside = new Riverside(this);
  /** Fortifications: walls, towers, the buildings inside a fortress (`fortress.ts`). */
  readonly forts = new Fortifications(this);

  /**
   * @param ground natural ground height (route datum)
   * @param riddenDeck height of the ridden road where it crosses a bridge near (x, z), with its
   *   distance; mapped decks alongside take it, so a twin carriageway or rail deck sits level
   * @param ride height of the ridden road nearest (x, z), with its distance and half width (null when far)
   */
  constructor(readonly world: RouteWorld, private readonly ground: (x: number, z: number) => number, private readonly riddenDeck?: (x: number, z: number) => { y: number; d: number } | null, private readonly ride?: (x: number, z: number) => RideNear | null) {
    this.passages=new BuildingPassages(world.tunnels??[]);
    this.water = new PolygonIndex(world.water);
    this.standing = world.water.map(w => isStandingWater(w, world.bounds));
    world.water.forEach((w, i) => { if (this.standing[i]) { const b = ringBox(w.rings); this.ringBoxes.push(b.minX - RING, b.minZ - RING, b.maxX + RING, b.maxZ + RING); } });
    world.water.forEach((w, i) => { const b = ringBox(w.rings); this.waterGrid.add(i, b.minX, b.minZ, b.maxX, b.maxZ); });
    for (const area of world.areas) { const b = ringBox(area.rings); this.areaGrid.add(area, b.minX, b.minZ, b.maxX, b.maxZ); }
    for (const building of world.buildings) {
      if(ride&&buildingBlocksRide(building,ride))continue;
      const b = ringBox([building.ring]); this.buildingGrid.add(building, b.minX, b.minZ, b.maxX, b.maxZ);
    }
    let deckCount = 0;
    const prepare = (pts: number[], kind: number, width: number, bridge: boolean, unpaved: boolean, rail: boolean, sections?: number[], flags: { ride?: 1; synthetic?: 1; sidewalk?:1;approach?:[boolean,boolean] } = {}, aligned: Aligned | null = null) => {
      const mappedDeck = bridge;
      // Drawn along its alignment (`alignment.ts`): straights and fillets; its layout per segment
      // from the mapped segment beside it.
      let stations: number[] | null = null;
      if (!rail && !bridge && aligned) {
        const mapped = pts;
        stations = [];
        pts = sample(aligned.prims, stations);
        if (sections) { const from = mappedSegments(mapped, pts); sections = from.map(i => sections![i] ?? -1); }
      }
      // Densify to ≤4 m so ribbons follow the ground between mapped vertices.
      const xs: number[] = [], zs: number[] = [], sec: (StreetSection | undefined)[] = [], at: number[] = [];
      for (let i = 0; i < pts.length; i += 2) {
        if (i) {
          const px = pts[i - 2], pz = pts[i - 1], len = Math.hypot(pts[i] - px, pts[i + 1] - pz), steps = Math.max(1, Math.ceil(len / 4)), s = sections?.[i / 2 - 1] ?? -1;
          for (let k = 1; k < steps; k++) { xs.push(px + (pts[i] - px) * k / steps); zs.push(pz + (pts[i + 1] - pz) * k / steps); if (stations) at.push(stations[i / 2 - 1] + (stations[i / 2] - stations[i / 2 - 1]) * k / steps); }
          for (let k = 0; k < steps; k++) sec.push(s >= 0 ? world.sections?.[s] : undefined);
        }
        xs.push(pts[i]); zs.push(pts[i + 1]); if (stations) at.push(stations[i / 2]);
      }
      const n = xs.length, raw = xs.map((x, i) => this.safeGround(x, zs[i])), y = new Float32Array(n);
      // Smooth along the road (σ≈14 m); bridges span straight between their ends.
      const radius = 10;
      // Bridge ends take the ground smoothed along the approach, as the adjoining roads do.
      const approach = (i: number, j: number) => {
        const dx = xs[i] - xs[j], dz = zs[i] - zs[j], l = Math.hypot(dx, dz) || 1;
        let sum = 0, weight = 0;
        for (let k = 0; k <= 10; k++) { const w = Math.exp(-(k * k) / 24), h = this.safeGround(xs[i] + dx / l * k * 4, zs[i] + dz / l * k * 4); sum += h * w; weight += w; }
        return sum / weight;
      };
      let startY = bridge ? approach(0, Math.min(1, n - 1)) : 0, endY = bridge ? approach(n - 1, Math.max(0, n - 2)) : 0;
      // A deck ending out on the water is a pier or a gangway to a moored boat (or a span cut
      // at the edge of the map): it stays level with its bank instead of dropping to the river
      // bed, at least PIER_CLEARANCE above the water, and it does not arch.
      const wetStart = bridge ? this.waterLevelAt(xs[0], zs[0]) : undefined, wetEnd = bridge ? this.waterLevelAt(xs[n - 1], zs[n - 1]) : undefined;
      if (wetStart !== undefined || wetEnd !== undefined) {
        const dry = wetStart === undefined ? startY : wetEnd === undefined ? endY : -Infinity;
        startY = endY = Math.max(dry, Math.max(wetStart ?? -Infinity, wetEnd ?? -Infinity) + PIER_CLEARANCE);
      }
      // A short bridge crossing the ridden road near its height is an overpass whose embankments
      // the elevation data lacks: its deck, parapets and piers would stand in the ridden lanes.
      // It is drawn as a street on the ground, so the crossing reads as a junction. (Beside a
      // ridden bridge the twin-deck rule below applies instead.)
      if (bridge && !flags.ride && !flags.approach && wetStart === undefined && wetEnd === undefined && this.ride) {
        let length = 0;
        for (let i = 1; i < n; i++) length += Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
        if (length < OVERPASS_MAX_LENGTH) for (let i = 0; i < n; i++) {
          const at = this.ride(xs[i], zs[i]), deck = startY + (endY - startY) * i / Math.max(1, n - 1);
          if (at && at.d < width / 2 + RIDE_REACH && Math.abs(deck - at.y) < OVERPASS_CLEARANCE && !this.riddenDeck?.(xs[i], zs[i])) { bridge = false; break; }
        }
      }
      const smoothed = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let sum = 0, weight = 0;
        for (let k = -radius; k <= radius; k++) { const j = i + k; if (j < 0 || j >= n) continue; const w = Math.exp(-(k * k) / 24); sum += raw[j] * w; weight += w; }
        smoothed[i] = sum / weight;
        y[i] = bridge ? startY + (endY - startY) * i / Math.max(1, n - 1) : smoothed[i];
      }
      if (bridge && wetStart === undefined && wetEnd === undefined) {
        // Rivers need clearance under the deck.
        let arch = 0;
        for (let i = 1; i < n - 1; i++) { const t = i / (n - 1), shape = 4 * t * (1 - t), level = this.waterLevelAt(xs[i], zs[i]); if (level !== undefined && shape > .15) arch = Math.max(arch, (level + 5 - y[i]) / shape); }
        if (arch > 0) for (let i = 0; i < n; i++) { const t = i / Math.max(1, n - 1); y[i] += arch * 4 * t * (1 - t); }
      }
      // Beside a ridden bridge, one structure: the mapped deck follows the ridden deck. Where the
      // ridden deck ends first (the ride leaves by a ramp, the carriageway runs on) the
      // correction eases out along the line over TWIN_FEATHER (Most slobode's carriageway
      // stepped 10 m there); the line's ends then meet the ground by the seam rule (seamDeck).
      // A deck crossing the ridden one well above or below it is a flyover and keeps its own height.
      if (bridge && this.riddenDeck) {
        const delta = new Float32Array(n), known: number[] = [], st = new Float32Array(n);
        let nearest = Infinity, gap = 0;
        for (let i = 0; i < n; i++) {
          if (i) st[i] = st[i - 1] + Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
          const deck = this.riddenDeck(xs[i], zs[i]);
          if (!deck || deck.d >= RIDDEN_DECK_REACH) continue;
          delta[i] = (deck.y - y[i]) * (1 - smooth((deck.d - TWIN_DECK_REACH) / (RIDDEN_DECK_REACH - TWIN_DECK_REACH))); known.push(i);
          if (deck.d < nearest) { nearest = deck.d; gap = Math.abs(deck.y - y[i]); }
        }
        if (nearest < TWIN_CROSSING && gap > OVERPASS_CLEARANCE) known.length = 0;
        for (let i = 0, k = 0; known.length && i < n; i++) {
          while (k < known.length && known[k] < i) k++;
          if (known[k] === i) continue;
          const before = known[k - 1], after = known[k];
          if (before !== undefined && after !== undefined) delta[i] = delta[before] + (delta[after] - delta[before]) * (st[i] - st[before]) / Math.max(1e-6, st[after] - st[before]);
          else if (before !== undefined) delta[i] = delta[before] * (1 - smooth((st[i] - st[before]) / TWIN_FEATHER));
          else delta[i] = delta[after] * (1 - smooth((st[after] - st[i]) / TWIN_FEATHER));
        }
        if (known.length) for (let i = 0; i < n; i++) y[i] += delta[i];
      }
      // A bridge that never rises clear of the ground under it (no water beneath, the deck within
      // LOW_DECK of the ground all along) is a flyover or ramp whose embankments the elevation
      // data lacks: a deck with parapets at ground level reads as walls across the streets. It is
      // drawn as a street on the ground instead. (A ridden bridge is the ride's: Bridge.tsx.)
      if (bridge && !flags.ride && !flags.approach) {
        let gap = -Infinity, water = false;
        for (let i = 0; i < n; i++) { gap = Math.max(gap, y[i] - raw[i]); water ||= this.waterLevelAt(xs[i], zs[i]) !== undefined; }
        if (!water && gap < LOW_DECK) { bridge = false; y.set(smoothed); }
      }
      // A footway deck ending out on the water is a landing stage: drawn as a timber dock.
      const pier = bridge && !rail && kind >= RoadKind.Path && (wetStart !== undefined || wetEnd !== undefined) ? wetStart !== undefined && wetEnd !== undefined ? 2 : wetEnd !== undefined ? 1 : 0 : undefined;
      const line: PreparedLine = { ...(flags.ride ? { ride: true } as const : {}), ...(flags.synthetic ? { synthetic: true } as const : {}), ...(flags.sidewalk?{sidewalk:true} as const:{}), ...(flags.approach?{approach:flags.approach}:{}), ...(mappedDeck && !bridge ? { flat: true } as const : {}), kind, width, bridge, unpaved, rail, ...(pier !== undefined ? { pier } : {}), x: new Float32Array(xs), z: new Float32Array(zs), y, box: ringBox([pts]) };
      if (stations && aligned && !bridge) { line.align = aligned.prims; line.half = Float32Array.from(at, s => aligned.half(s)); line.at = Float32Array.from(at); }
      // The carriageway is the same along a sectioned road: its lanes, lines and cycle lanes.
      const mapped = sec.find(v => v);
      if (mapped) {
        line.sec = sec;
        if (mapped.lanes) { line.lanes = mapped.lanes; line.backward = mapped.backward; line.oneway = !!mapped.oneway; }
        if (mapped.cycle || mapped.park) line.edge = [(mapped.cycle?.[0] ?? 0) + (mapped.park?.[0] ?? 0), (mapped.cycle?.[1] ?? 0) + (mapped.park?.[1] ?? 0)];
        if (mapped.cycle) line.cycle = mapped.cycle;
        if (mapped.track) line.track = mapped.track;
      }
      if (bridge && !flags.ride) {
        let length = 0;
        for (let i = 1; i < n; i++) length += Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
        line.depth = length > DEEP_DECK_LENGTH ? DEEP_DECK : DECK_DEPTH; line.deck = deckCount++;
      }
      this.lineIndex.set(line, this.lines.length); this.lines.push(line);
      const pad = width + 2;
      this.lineGrid.add(line, line.box.minX - pad, line.box.minZ - pad, line.box.maxX + pad, line.box.maxZ + pad);
      for (let i = 1; i < n; i++) {
        this.clearance.add(xs[i - 1], zs[i - 1], y[i - 1], xs[i], zs[i], y[i], width / 2 + (rail ? 1.2 : .4), rail ? 1 : 0);
        if (!bridge && (rail || kind < RoadKind.Path)) this.carriageways.add(xs[i - 1], zs[i - 1], 0, xs[i], zs[i], 0, rail ? 1.8 : line.half ? Math.max(line.half[i - 1], line.half[i]) : width / 2, rail ? 1 : 0);
        // At the width each is painted (`roadMask`, `streamMask`), so the quay's promenade meets it edge to edge.
        if (!bridge && !rail && !unpaved && kind === RoadKind.Cycleway) this.cycleTracks.add(xs[i - 1], zs[i - 1], 0, xs[i], zs[i], 0, Math.max(width / 2, CYCLE_HALF_MIN), 0);
        if (!bridge && !rail && (unpaved || kind >= RoadKind.Path)) this.paths.add(xs[i - 1], zs[i - 1], 0, xs[i], zs[i], 0, Math.max(width / 2, unpaved ? PATH_HALF_MIN : kind === RoadKind.Cycleway ? CYCLE_HALF_MIN : kind === RoadKind.Footway || kind === RoadKind.Path ? FOOTPATH_HALF : PATH_HALF_MIN), 0);
        else if (!bridge && !rail && SIDEWALK_WIDTH[kind as RoadKind]) this.walks.add(xs[i - 1], zs[i - 1], 0, xs[i], zs[i], 0, width / 2 + SIDEWALK_WIDTH[kind as RoadKind]!, 0);
      }
    };
    // One network (version 3): the ride's own bridge decks are drawn by the ride (Bridge.tsx), and a
    // way duplicating a street's centre line (`dup`) is not drawn. Separately mapped
    // sidewalks retain their alignment; only fully covered kerbside twins are absorbed.
    for (const road of world.roads) if (road.ride && road.bridge) this.rideDeckEnds.push(road.pts[0], road.pts[1], road.pts[road.pts.length - 2], road.pts[road.pts.length - 1]);
    const drawn = (road: WorldRoad) => !(road.ride && road.bridge) && !road.dup, widthOf = (road: WorldRoad) => road.width === LEGACY_WIDTH[road.kind] ? roadWidth(road.kind) : road.width;
    const roads=bridgeApproaches(world.roads,ground,riddenDeck);
    const alignments = alignRoads(roads.map(road => ({ pts: road.pts, kind: road.kind, width: widthOf(road), layer: road.layer })), (_, i) => !drawn(roads[i]) || !!roads[i].bridge);
    roads.forEach((road, i) => { if (drawn(road)) prepare(road.pts, road.kind, widthOf(road), !!road.bridge, !!road.unpaved, false, road.sec, road, alignments[i]); });
    for (const rail of world.rails) prepare(rail.pts, 0, 3.2, !!rail.bridge, false, true);
    // Levels (`embankment.ts`): decks clear what passes under them, roads climb to the decks and the
    // raised ride they meet; then the ground indices take the final heights.
    const levels: LevelWorld = { lines: this.lines, near: (x0, z0, x1, z1) => this.lineGrid.query(x0, z0, x1, z1), ride: this.ride, riddenDeck: this.riddenDeck };
    clearDecks(levels);
    const { fills, raised } = EMBANKMENTS ? raiseApproaches(levels) : { fills: new FillGrid(), raised: new Map<PreparedLine, Float32Array>() };
    this.fills = fills;
    for (const line of this.lines) for (let i = 1, n = line.x.length, y = line.y, xs = line.x, zs = line.z, lift = raised.get(line); i < n; i++) {
      if (line.bridge) { if (line.deck !== undefined) this.decks.add(xs[i - 1], zs[i - 1], y[i - 1], xs[i], zs[i], y[i], line.width / 2, line.deck); continue; }
      if(!line.unpaved&&line.sidewalk)this.sidewalkPaths.add(xs[i-1],zs[i-1],0,xs[i],zs[i],0,line.width/2,this.sidewalkPaths.ax.length);
      // A raised segment's ground is its fill (`fills`), which ends square at a deck.
      const half = line.width / 2 + (line.rail ? 1.4 : .6), up = !!lift && (lift[i - 1] > .05 || lift[i] > .05);
      if (up) continue;
      this.conform.add(xs[i - 1], zs[i - 1], y[i - 1], xs[i], zs[i], y[i], half, line.rail ? 1 : 0);
      if (!line.ride && !line.synthetic) this.beds.add(xs[i - 1], zs[i - 1], y[i - 1], xs[i], zs[i], y[i], half, this.lineIndex.get(line)!);
    }
    world.waterways.forEach((line, i) => {
      const xs: number[] = [], zs: number[] = [];
      for (let k = 0; k < line.pts.length; k += 2) { xs.push(line.pts[k]); zs.push(line.pts[k + 1]); }
      const box = ringBox([line.pts]);
      this.streams.push({ width: line.width, x: new Float32Array(xs), z: new Float32Array(zs), box });
      for (let k = 1; k < xs.length; k++) this.streamClearance.add(xs[k - 1], zs[k - 1], 0, xs[k], zs[k], 0, Math.max(line.width / 2, PATH_HALF_MIN), 0);
      this.streamGrid.add(i, box.minX - 10, box.minZ - 10, box.maxX + 10, box.maxZ + 10);
    });
    // Street chains: pieces continuing one another at a shared end.
    this.linkChains();
    // The mapped crossings on the street they lie on.
    const crossings = world.crossings ?? [];
    for (let c = 0; c + 2 < crossings.length; c += 3) {
      const x = crossings[c], z = crossings[c + 1];
      let best: { line: PreparedLine; d: number; px: number; pz: number; ux: number; uz: number } | null = null;
      for (const line of this.lineGrid.query(x - 2, z - 2, x + 2, z + 2)) {
        if (line.bridge || line.rail || line.kind > RoadKind.Service) continue;
        for (let i = 1; i < line.x.length; i++) {
          const ax = line.x[i - 1], az = line.z[i - 1], dx = line.x[i] - ax, dz = line.z[i] - az, l2 = dx * dx + dz * dz;
          if (l2 < 1e-6) continue;
          const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)), px = ax + dx * t, pz = az + dz * t, d = Math.hypot(px - x, pz - z), l = Math.sqrt(l2);
          if (d <= line.width / 2 + 1.5 && (!best || d < best.d)) best = { line, d, px, pz, ux: dx / l, uz: dz / l };
        }
      }
      if (!best) continue;
      let list = this.mappedCrossings.get(best.line);
      if (!list) this.mappedCrossings.set(best.line, list = []);
      list.push({ x: best.px, z: best.pz, ux: best.ux, uz: best.uz, kind: crossings[c + 2] });
    }
  }

  /** Links street pieces that continue one another (an end within CHAIN_JOIN of another's end, the
   *  same class, level and deck, straight on) into chains, and sets each piece's arc-length phase. */
  private linkChains() {
    const ends = new Map<string, { line: PreparedLine; end: 0 | 1; dx: number; dz: number }[]>(), key = (x: number, z: number) => `${Math.round(x / CHAIN_JOIN)},${Math.round(z / CHAIN_JOIN)}`;
    const streets = this.lines.filter(l => !l.rail && l.kind < RoadKind.Path && l.x.length >= 2);
    for (const line of streets) for (const end of [0, 1] as const) {
      const n = line.x.length, i = end ? n - 1 : 0;
      // Direction leaving the end, from a point a few metres along.
      let j = end ? n - 2 : 1; while (j > 0 && j < n - 1 && Math.hypot(line.x[j] - line.x[i], line.z[j] - line.z[i]) < 3) j += end ? -1 : 1;
      const dx = line.x[j] - line.x[i], dz = line.z[j] - line.z[i], l = Math.hypot(dx, dz) || 1, k = key(line.x[i], line.z[i]);
      let list = ends.get(k); if (!list) ends.set(k, list = []); list.push({ line, end, dx: dx / l, dz: dz / l });
    }
    const next = new Map<PreparedLine, [PreparedLine | null, PreparedLine | null]>(), quiet = new Map<PreparedLine, [boolean, boolean]>();
    for (const line of streets) next.set(line, [null, null]);
    for (const list of ends.values()) {
      const pairs: [number, number, number][] = [];
      for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
        const A = list[a], B = list[b], dot = A.dx * B.dx + A.dz * B.dz;
        const ai = A.end ? A.line.x.length - 1 : 0, bi = B.end ? B.line.x.length - 1 : 0;
        if (A.line === B.line || A.line.kind !== B.line.kind || A.line.bridge !== B.line.bridge || dot > -CHAIN_STRAIGHT || Math.hypot(A.line.x[ai] - B.line.x[bi], A.line.z[ai] - B.line.z[bi]) > CHAIN_JOIN) continue;
        pairs.push([dot, a, b]);
      }
      pairs.sort((x, y) => x[0] - y[0]);
      const used = new Set<number>();
      for (const [, a, b] of pairs) if (!used.has(a) && !used.has(b)) {
        used.add(a); used.add(b); next.get(list[a].line)![list[a].end] = list[b].line; next.get(list[b].line)![list[b].end] = list[a].line;
        // No junction for the markings where nothing but drives and paths meet it there.
        if (list.every((o, i) => i === a || i === b || o.line.kind >= RoadKind.Service)) for (const i of [a, b]) { const q = quiet.get(list[i].line) ?? [false, false]; q[list[i].end] = true; quiet.set(list[i].line, q); }
      }
    }
    for (const line of streets) line.link = next.get(line);
    // Clearance of the markings at each end: none where only drives and paths meet it, a side
    // street's half width and a return where only lower-class streets do, else LINE_CLEAR_END.
    for (const list of ends.values()) for (const e of list) {
      const partner = next.get(e.line)![e.end], others = list.filter(o => o.line !== e.line && o.line !== partner && o.line.kind < RoadKind.Path);
      if (!others.length) continue;
      const side = others.filter(o => o.line.kind < RoadKind.Service), clear = !side.length ? 0 : side.every(o => o.line.kind > e.line.kind) ? Math.max(...side.map(o => o.line.width / 2)) + SIDE_STREET_CLEAR : LINE_CLEAR_END;
      const c = e.line.clear ?? [LINE_CLEAR_END, LINE_CLEAR_END]; c[e.end] = Math.min(c[e.end], clear); e.line.clear = c;
    }
    // Chains from an open end (or anywhere round a loop): arc length runs on through each piece.
    let chain = 0;
    const walk = (start: PreparedLine, fromEnd: 0 | 1) => {
      let line: PreparedLine | null = start, entry = fromEnd, s = 0;
      while (line && line.chain === undefined) {
        const n = line.x.length, [a, b]: [PreparedLine | null, PreparedLine | null] = next.get(line)!;
        let len = 0; for (let i = 1; i < n; i++) len += Math.hypot(line.x[i] - line.x[i - 1], line.z[i] - line.z[i - 1]);
        const q = quiet.get(line);
        line.chain = chain; line.through = [!!a && !!q?.[0], !!b && !!q?.[1]];
        if (entry === 0) { line.phase = s; line.dir = 1; } else { line.phase = s + len; line.dir = -1; }
        s += len;
        const out: PreparedLine | null = entry === 0 ? b : a;
        if (!out) break;
        const back = next.get(out)!;
        entry = back[0] === line ? 0 : 1;
        line = out;
      }
      chain++;
    };
    for (const line of streets) if (line.chain === undefined && !next.get(line)![0]) walk(line, 0);
    for (const line of streets) if (line.chain === undefined && !next.get(line)![1]) walk(line, 1);
    for (const line of streets) if (line.chain === undefined) walk(line, 0);
  }

  /** A street's sidewalk band on one side (as `mappedWalk`) as offsets from its centre line, or
   *  null for none: the mapped layout where it has a word on it, else in town the class rule (a
   *  band from the kerb). `kerb` is the carriageway half width there. */
  private walkBand(sec: StreetSection | undefined, side: number, kerb: number, classWidth: number, town: boolean): [number, number] | null {
    const mapped = mappedWalk(sec, side);
    if (mapped) return mapped[1] > mapped[0] ? [kerb + mapped[0], kerb + mapped[1]] : null;
    return town && classWidth > 0 ? [kerb, kerb + classWidth] : null;
  }

  /** True inside a mapped building footprint. */
  inBuilding(x: number, z: number): boolean { return this.buildingGrid.find(x, z, b => insideFootprint(b, x, z)) !== null; }

  /**
   * Street lamps along mapped town streets in a chunk: every LAMP_SPACING metres on the
   * pavement, both sides (staggered) on main roads, one side on minor streets. Returns
   * x, z, yaw triples; yaw turns the lamp arm toward the carriageway.
   */
  streetLamps(cx: number, cz: number, size: number, urban: (x: number, z: number) => number, clear: (x: number, z: number) => boolean): number[] {
    const x0 = cx * size, z0 = cz * size, x1 = x0 + size, z1 = z0 + size, out: number[] = [];
    for (const line of this.lineGrid.query(x0, z0, x1, z1)) {
      if (line.rail || line.bridge || line.unpaved || line.kind > RoadKind.Minor) continue;
      const both = line.kind <= RoadKind.Secondary, offset = line.width / 2 + 1.4;
      let next = hash(Math.round(line.x[0] * 3), Math.round(line.z[0] * 3)) * LAMP_SPACING, d = 0, k = 0;
      for (let i = 1; i < line.x.length; i++) {
        const dx = line.x[i] - line.x[i - 1], dz = line.z[i] - line.z[i - 1], len = Math.hypot(dx, dz);
        if (len < 1e-6) continue;
        while (next <= d + len) {
          const t = (next - d) / len, px = line.x[i - 1] + dx * t, pz = line.z[i - 1] + dz * t, side = both && k % 2 ? -1 : 1;
          const nx = -dz / len * side, nz = dx / len * side, x = px + nx * offset, z = pz + nz * offset;
          next += LAMP_SPACING; k++;
          // Main streets are lit through town; side streets only in dense blocks.
          if (x < x0 || x >= x1 || z < z0 || z >= z1 || urban(x, z) < (both ? .35 : .55)) continue;
          // On the pavement: clear of every carriageway, the ridden road and buildings.
          if (this.roadEdge(x, z, 3) < .6 || !clear(x, z) || this.inBuilding(x, z)) continue;
          out.push(x, z, Math.atan2(nz, -nx));
        }
        d += len;
      }
    }
    return out;
  }

  /** Whether (x, z) is mapped commercial land (offices, shops). */
  commercialAt(x: number, z: number): boolean {
    return this.areaGrid.find(x, z, area => area.kind === AreaKind.Commercial && insideRings(area.rings, x, z)) !== null;
  }

  /** Town ground (for sidewalks): mapped town land cover, or ground among dense buildings. */
  townAt(x: number, z: number, urban?: (x: number, z: number) => number): boolean {
    if (this.areaGrid.find(x, z, area => TOWN_COVER.has(area.kind) && insideRings(area.rings, x, z))) return true;
    return !!urban && urban(x, z) > .5;
  }

  /** Mapped land cover at a point as seen from far away (sRGB bytes), or null where nothing is mapped. */
  farColor(x: number, z: number): [number, number, number] | null {
    if (this.water.inside(x, z) >= 0) return FAR_WATER;
    let best: WorldArea | null = null, rank = -1;
    for (const area of this.areaGrid.query(x, z, x, z)) {
      const r = PAINT_ORDER.indexOf(area.kind);
      if (r > rank && insideRings(area.rings, x, z)) { best = area; rank = r; }
    }
    if (!best) return null;
    if (best.kind === AreaKind.Farmland) return CROPS[best.seed % CROPS.length];
    if (best.kind === AreaKind.Residential || best.kind === AreaKind.Commercial || best.kind === AreaKind.Industrial) return FAR_TOWN;
    return COVER[best.kind] ?? null;
  }

  /** The mapped land cover at a point: the area painted on top there (AreaKind.None: none). */
  coverAt(x: number, z: number): AreaKind {
    let best: AreaKind = AreaKind.None, rank = -1;
    for (const area of this.areaGrid.query(x, z, x, z)) { const r = PAINT_ORDER.indexOf(area.kind); if (r > rank && insideRings(area.rings, x, z)) { best = area.kind; rank = r; } }
    return best;
  }

  private safeGround(x: number, z: number) { const h = this.ground(x, z); return Number.isFinite(h) ? h : 0; }

  /** Indices of water bodies whose bounds overlap a box. */
  watersNear(x0: number, z0: number, x1: number, z1: number): number[] { return this.waterGrid.query(x0, z0, x1, z1); }

  waterLevelAt(x: number, z: number): number | undefined {
    const p = this.water.inside(x, z);
    return p >= 0 ? this.world.water[p].level ?? 0 : undefined;
  }

  /** Distance in from the shore (capped at `reach`) inside mapped water; undefined on land. */
  shoreDistance(x: number, z: number, reach: number): number | undefined {
    return this.water.inside(x, z) >= 0 ? this.water.edgeDistance(x, z, reach) : undefined;
  }

  /** Mapped ground before the ridden road is fitted: river beds and banks, road beds, fill under raised roads. */
  shape(x: number, z: number, natural: number): number {
    const y = this.shapeBase(x, z, natural), fill = this.fillAt(x, z, y);
    return fill > y ? fill : y;
  }

  /**
   * Fill under raised roads at (x, z) (`embankment.ts`), where it stands above ground `y`; never
   * over a road bed on the ground nor in water: it falls BED_DROP steep at a bed's edge.
   * -Infinity where there is none.
   */
  fillAt(x: number, z: number, y: number): number {
    if (!this.fills.size) return -Infinity;
    const fill = this.fills.height(x, z);
    if (!(fill > y) || this.water.inside(x, z) >= 0) return -Infinity;
    return Math.min(fill, this.bedCap(x, z));
  }

  /** The highest ground may stand beside the beds of mapped roads on the ground near (x, z) (not
   *  the ride's, not raised ones): the nearest bed's level (into `level`), rising BED_DROP per
   *  metre beyond it; Infinity where none is near. */
  bedCap(x: number, z: number, level?: { y: number }): number {
    const bed = this.beds.nearest(x, z, BED_REACH, this.probe);
    if (bed.tag < 0) return Infinity;
    if (level) level.y = bed.y - .07;
    return bed.y - .07 + Math.max(0, bed.edge - BED_FLAT) * BED_DROP;
  }

  private readonly underBeds = new SegmentGrid(40);
  private readonly underLines = new Set<PreparedLine>();
  /** Ground roads crossing under a ridden deck keep their beds, including beside its abutment.
   *  Select whole lines so the protection does not end abruptly at the deck's footprint. */
  markUnderpasses(under: (x: number, z: number, y: number) => boolean) {
    const g = this.beds, lines = new Set<number>();
    for (let s = 0; s < g.ax.length; s++) {
      if (lines.has(g.tag[s])) continue;
      const steps = Math.max(1, Math.ceil(Math.hypot(g.bx[s] - g.ax[s], g.bz[s] - g.az[s]) / 2));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        if (under(g.ax[s] + (g.bx[s] - g.ax[s]) * t, g.az[s] + (g.bz[s] - g.az[s]) * t, g.ay[s] + (g.by[s] - g.ay[s]) * t)) { lines.add(g.tag[s]); break; }
      }
    }
    for (const id of lines) this.underLines.add(this.lines[id]);
    for (let s = 0; s < g.ax.length; s++) if (lines.has(g.tag[s])) this.underBeds.add(g.ax[s], g.az[s], g.ay[s], g.bx[s], g.bz[s], g.by[s], g.half[s], g.tag[s]);
  }

  /** Continuous upper bound: a terrain cell of flat verge, then a 1:2 bank.
   *  Taking the minimum of every bed's cap avoids nearest-road height switches. */
  underpassCap(x: number, z: number, ceiling: number): number {
    const g = this.underBeds;
    if (!g.ax.length) return Infinity;
    let cap = Infinity;
    g.each(x - 32, z - 32, x + 32, z + 32, s => {
      const dx = g.bx[s] - g.ax[s], dz = g.bz[s] - g.az[s], l2 = dx * dx + dz * dz;
      const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((x - g.ax[s]) * dx + (z - g.az[s]) * dz) / l2)) : 0;
      const edge = Math.hypot(g.ax[s] + dx * t - x, g.az[s] + dz * t - z) - g.half[s];
      if (edge < 32) {
        const bed = g.ay[s] + (g.by[s] - g.ay[s]) * t - .07 + Math.max(0, edge - 8) * .5;
        // Fade the constraint out before its search boundary, never end it as a step.
        cap = Math.min(cap, bed + (ceiling - bed) * smooth((edge - 24) / 8));
      }
    });
    return cap;
  }

  /**
   * Standing water settles on the finished ground (`surface`, before bank rings): each pond's level
   * drops toward its low shore (`settledLevel`), sampled every SHORE_STEP along its shoreline,
   * SHORE_OUT outside it; where the shore is ground that cannot rise (`fixed`: the ride's own bed),
   * the water comes down to it whatever the drop. Run once per worker, before any chunk, as `seamDecks`.
   */
  settleWater(surface: (x: number, z: number) => number, fixed?: (x: number, z: number) => boolean) {
    this.settling = true;
    try {
      this.world.water.forEach((w, p) => {
        if (!this.standing[p] || w.level === undefined) return;
        const ring = w.rings[0], shore: number[] = [];
        let floor = Infinity;
        for (let i = 0, n = ring.length / 2; i < n; i++) {
          const j = (i + 1) % n, ax = ring[i * 2], az = ring[i * 2 + 1], dx = ring[j * 2] - ax, dz = ring[j * 2 + 1] - az, len = Math.hypot(dx, dz);
          if (len < 1e-6) continue;
          for (let t = 0; t < len; t += SHORE_STEP) for (const side of [1, -1]) {
            const x = ax + dx * t / len + dz / len * SHORE_OUT * side, z = az + dz * t / len - dx / len * SHORE_OUT * side;
            if (this.water.inside(x, z) >= 0) continue;
            const h = surface(x, z);
            if (Number.isFinite(h)) { shore.push(h); if (fixed?.(x, z)) floor = Math.min(floor, h); }
            break;
          }
        }
        w.level = Math.round(Math.min(settledLevel(w.level, shore), floor - SHORE_FREEBOARD) * 100) / 100;
      });
    } finally { this.settling = false; }
  }

  /** Ground `y` at (x, z) raised into the bank ring of standing water it lies beside (`bankRing`). */
  bankRing(x: number, z: number, y: number): number {
    let near = false;
    for (let k = 0, b = this.ringBoxes; k < b.length && !near; k += 4) near = x >= b[k] && z >= b[k + 1] && x <= b[k + 2] && z <= b[k + 3];
    if (!near) return y;
    const edge = this.water.nearestEdge(x, z, RING, this.shoreProbe), w = edge.owner >= 0 ? this.world.water[edge.owner] : undefined;
    if (!w || w.level === undefined || !this.standing[edge.owner] || this.water.inside(x, z) >= 0) return y;
    return bankRing(y, w.level, edge.d);
  }

  /** Mapped ground without fill (see `shape`). */
  shapeBase(x: number, z: number, natural: number): number {
    let y = natural;
    const p = this.water.inside(x, z);
    if (p >= 0) {
      const level = this.world.water[p].level ?? natural, shore = this.water.edgeDistance(x, z, 24);
      y = Math.min(y, level - (.45 + shore * .11));
    } else {
      // Banks: ground the elevation data puts below the water level beside a lake or river
      // rises to just above it, so the water never floats as a slab over lower land.
      const edge = this.settling ? { owner: -1, d: 0 } : this.water.nearestEdge(x, z, BANK, this.shoreProbe), level = edge.owner >= 0 ? this.world.water[edge.owner].level : undefined;
      if (level !== undefined && y < level + BANK_RISE && level + BANK_RISE - y < BANK_MAX_LIFT) y += (level + BANK_RISE - y) * (1 - smooth((edge.d - BANK_TOP) / (BANK - BANK_TOP)));
    }
    // Streams and ditches run in a channel: the bed a little below the ground, banks sloping
    // back out over CHANNEL_BANK metres, so the painted water lies in the ground, not on it.
    const stream = this.streamClearance.nearest(x, z, CHANNEL_BANK + 1, this.probe);
    if (stream.tag >= 0 && stream.edge < CHANNEL_BANK) {
      const depth = Math.min(CHANNEL_MAX_DEPTH, Math.max(CHANNEL_MIN_DEPTH, stream.half * .3));
      const inside = stream.edge < 0 ? .75 + .25 * smooth(-stream.edge / Math.max(.4, stream.half)) : .75 * (1 - smooth(stream.edge / CHANNEL_BANK));
      y -= depth * inside;
    }
    const hit = this.conform.nearest(x, z, 14, this.probe);
    if (hit.tag >= 0 && hit.edge < 12) {
      const bed = this.conform.bedHeight(x, z, hit.edge) - .07;
      y = hit.edge <= .8 ? bed : bed + (y - bed) * smooth((hit.edge - .8) / 11.2);
    }
    return y;
  }

  /** Freeze the finished centre-line grade before fitting the full street section.
   * The ride's terrain feather must not bank a neighbouring carriageway/sidewalk. */
  /** The streets' grade: every street's centre line on `height` (the ground as it stood before
   *  the streets), as level beds for the ground around them. Graded where it is asked for, a
   *  region at a time: the whole route's streets took seconds on a long route before the first
   *  chunk, most of them never near the rider. A region's grid holds every street that can reach
   *  into it, added in the network's order, so each lookup sees the very segments, in the very
   *  order, one grid of the whole network gave it: the same grade to the bit. */
  gradeStreets(height:(x:number,z:number)=>number,cell:number){
    // How far a street's graded segments reach past its box in the line grid (filed with width + 2
    // round it; a segment's cells take its half width, sidewalk and terrain cell, plus 2).
    let beyond=0;
    for(const line of this.lines){
      if(line.bridge||line.rail||line.unpaved||line.kind===RoadKind.Steps)continue;
      let widest=line.width/2,side=SIDEWALK_WIDTH[line.kind as RoadKind]??0;
      if(line.half)for(const h of line.half)widest=Math.max(widest,h);
      if(line.sec)for(const s of line.sec){const walk=s?.walk;if(walk)side=Math.max(side,walk[1],walk[3]);}
      beyond=Math.max(beyond,widest+side+cell-line.width);
    }
    this.streetGrading={height,cell,reach:STREET_LOOKUP_REACH+Math.max(0,beyond)+1};this.streetRegions.clear();this.streetY.clear();this.streetLast=NaN;
  }
  private streetGrading:{height:(x:number,z:number)=>number;cell:number;reach:number}|null=null;
  private readonly streetRegions=new Map<number,{grid:SegmentGrid;lower:SegmentGrid}>();
  /** The region asked last: it is the map's newest (most lookups ask the region before them). */
  private streetLast=NaN;
  /** Each street's graded centre line, a vertex at a time as regions need it (NaN: not yet): each
   *  vertex's height stands alone, and a long road reaches into many regions. */
  private readonly streetY=new Map<PreparedLine,Float64Array>();
  private streetRegion(x:number,z:number){
    const rx=Math.floor(x/STREET_REGION),rz=Math.floor(z/STREET_REGION),key=(rx+32768)*65536+(rz+32768);
    let region=this.streetRegions.get(key);
    if(region){if(key!==this.streetLast){this.streetRegions.delete(key);this.streetRegions.set(key,region);this.streetLast=key;}return region;}
    const {height,cell,reach:m}=this.streetGrading!,grid=new SegmentGrid(40),lower=new SegmentGrid(40),near=new Set<PreparedLine>();
    const x0=rx*STREET_REGION,z0=rz*STREET_REGION,x1=x0+STREET_REGION,z1=z0+STREET_REGION;
    this.lineGrid.each(x0-m,z0-m,x1+m,z1+m,line=>near.add(line));
    // In the network's order: the grid's segment order is what a lookup's ties resolve by.
    for(const line of [...near].sort((a,b)=>this.lineIndex.get(a)!-this.lineIndex.get(b)!)){
      if(line.bridge||line.rail||line.unpaved||line.kind===RoadKind.Steps)continue;
      let y=this.streetY.get(line);
      if(!y){y=new Float64Array(line.x.length).fill(NaN);this.streetY.set(line,y);}
      for(let i=1;i<line.x.length;i++){
        const walk=line.sec?.[i-1]?.walk,side=walk?Math.max(0,walk[1],walk[3]):SIDEWALK_WIDTH[line.kind as RoadKind]??0;
        const half=Math.max(line.half?.[i-1]??line.width/2,line.half?.[i]??line.width/2)+side+cell;
        // A segment that can't reach a lookup in the region adds nothing to it.
        const r=STREET_LOOKUP_REACH+half,ax=line.x[i-1],az=line.z[i-1],bx=line.x[i],bz=line.z[i];
        if(Math.min(ax,bx)>x1+r||Math.max(ax,bx)<x0-r||Math.min(az,bz)>z1+r||Math.max(az,bz)<z0-r)continue;
        if(Number.isNaN(y[i-1]))y[i-1]=height(ax,az);
        if(Number.isNaN(y[i]))y[i]=height(bx,bz);
        const deck=this.riddenDeck?.((line.x[i-1]+line.x[i])/2,(line.z[i-1]+line.z[i])/2);
        if(deck&&Math.abs(deck.y-(y[i-1]+y[i])/2)<2)continue;
        grid.add(line.x[i-1],line.z[i-1],y[i-1],line.x[i],line.z[i],y[i],half,grid.ax.length);
        if(this.underLines.has(line))lower.add(line.x[i-1],line.z[i-1],y[i-1],line.x[i],line.z[i],y[i],half,lower.ax.length);
      }
    }
    region={grid,lower};this.streetRegions.set(key,region);this.streetLast=key;
    if(this.streetRegions.size>STREET_REGIONS_KEPT)this.streetRegions.delete(this.streetRegions.keys().next().value!);
    return region;
  }

  streetGround(x:number,z:number,y:number):number{
    if(!this.streetGrading)return y;
    const {grid,lower}=this.streetRegion(x,z);
    const hit=grid.nearest(x,z,12,this.probe);if(hit.tag<0)return y;
    const level=grid.bedHeight(x,z,hit.edge,true,hit.tag),weight=1-smooth(Math.max(0,hit.edge)/12);
    const fitted=y+(level-y)*weight;
    if(!lower.ax.length)return fitted;
    const under=lower.nearest(x,z,12,this.probe);if(under.tag<0)return fitted;
    // The lower crossing owns its full triangulated bed, not just its centre.
    // Reuse its finished grade: the earlier natural-ground cap has a different
    // datum and blending upper approach cuts back in banks its sidewalk again.
    const floor=lower.bedHeight(x,z,under.edge,true,under.tag),fade=1-smooth(Math.max(0,under.edge)/12);
    const cut=Math.min(0,floor+Math.max(0,under.edge)*.5-fitted),fill=Math.max(0,floor-fitted)*fade;
    return fitted+(cut+fill)*fade;
  }

  /** Land-cover class raster and colours for one chunk. `normalY` gives terrain slope. */
  paint(cx: number, cz: number, size: number, normalY: (x: number, z: number) => number, grass: [number, number, number], urban?: (x: number, z: number) => number, blocks?: (x: number, z: number) => number, ground?: (x: number, z: number) => number, made?: (x: number, z: number) => boolean): { classes: Uint8Array; texture: Uint8Array } {
    const N = TEXTURE, cell = size / N, x0 = cx * size, z0 = cz * size;
    const classes = new Uint8Array(N * N), seeds = new Uint32Array(N * N);
    const fill = (rings: readonly number[][], kind: AreaKind, seed: number) => {
      const b = ringBox(rings);
      const j0 = Math.max(0, Math.floor((b.minZ - z0) / cell - .5)), j1 = Math.min(N - 1, Math.ceil((b.maxZ - z0) / cell - .5));
      const xs: number[] = [];
      for (let j = j0; j <= j1; j++) {
        const z = z0 + (j + .5) * cell; xs.length = 0;
        for (const ring of rings) for (let i = 0, n = ring.length / 2; i < n; i++) {
          const k = (i + 1) % n, za = ring[i * 2 + 1], zb = ring[k * 2 + 1];
          if ((za > z) === (zb > z)) continue;
          xs.push(ring[i * 2] + (ring[k * 2] - ring[i * 2]) * (z - za) / (zb - za));
        }
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const i0 = Math.max(0, Math.ceil((xs[k] - x0) / cell - .5)), i1 = Math.min(N - 1, Math.floor((xs[k + 1] - x0) / cell - .5));
          for (let i = i0; i <= i1; i++) { classes[j * N + i] = kind; seeds[j * N + i] = seed; }
        }
      }
    };
    const areas = this.areaGrid.query(x0, z0, x0 + size, z0 + size);
    for (const kind of PAINT_ORDER) for (const area of areas) if (area.kind === kind) fill(area.rings, kind, area.seed);
    for (const i of this.waterGrid.query(x0, z0, x0 + size, z0 + size)) fill(this.world.water[i].rings, AreaKind.Water, 0);
    for (const b of this.buildingGrid.query(x0, z0, x0 + size, z0 + size)) fill([b.ring], AreaKind.Building, b.seed);
    const texture = new Uint8Array(N * N * 4);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const k = j * N + i, x = x0 + (i + .5) * cell, z = z0 + (j + .5) * cell, seed = seeds[k];
      // Unmapped ground among dense buildings is town ground: yards and pavements.
      let kind = classes[k] as AreaKind;
      // Mapped water whose ground stands above the water level here is bank (a dike or an
      // embankment the outline overlaps): painted as land, not as a teal smear on the slope.
      if (kind === AreaKind.Water && ground) { const w = this.water.inside(x, z), level = w >= 0 ? this.world.water[w].level : undefined; if (level !== undefined && ground(x, z) > level + .15) { kind = AreaKind.None; classes[k] = AreaKind.None; } }
      if (kind === AreaKind.None && urban && urban(x, z) > .5) kind = AreaKind.Residential;
      let c: [number, number, number] = kind === AreaKind.None ? grass : kind === AreaKind.Farmland ? CROPS[seed % CROPS.length] : COVER[kind] ?? grass;
      // Low-frequency variation keeps large areas from reading as flat paint.
      const n1 = valueNoise(x, z, 23) - .5, n2 = valueNoise(x, z, 7, 999) - .5;
      let k2 = 1 + n1 * .1 + n2 * .06;
      if (kind === AreaKind.Farmland) { const a = (seed >>> 8) % 180 * Math.PI / 180; k2 *= 1 + .035 * Math.sin((x * Math.cos(a) + z * Math.sin(a)) * Math.PI / 5); }
      // Fields: alpha 1–18 carries the crop-row direction (10° steps) for the ground shader.
      const rows = kind === AreaKind.Farmland || kind === AreaKind.Vineyard ? 1 + ((seed >>> 8) % 180 / 10 | 0) : 0;
      if (kind === AreaKind.Residential) { const garden = valueNoise(x, z - 341, 11, 77); if (garden > .5) c = [c[0] * .9, c[1] * 1.01, c[2] * .86]; }
      const town = kind === AreaKind.Residential || kind === AreaKind.Commercial || kind === AreaKind.Industrial;
      // City blocks are courtyards and pavements; village gardens stay green.
      const dense = town && blocks ? blocks(x, z) : 0;
      if (dense > 0) c = mix(c, COVER[AreaKind.Paved], dense * .85);
      // Alpha: strength of the close-up ground detail (see applyGroundDetail).
      let detail = Math.round((DETAIL[kind] ?? 255) * (1 - dense * .6));
      // Town sidewalks are painted crisply with the streets (`roadMask`).
      if (kind === AreaKind.Forest) k2 *= .92 + (valueNoise(x, z + 15, 5) - .5) * .18;
      // Steep ground shows rock and earth whatever the land cover.
      const ny = normalY(x, z);
      // Towns: retaining walls and ramps, so concrete grey rather than earth. Made ground (fill at
      // a bridge's end, beside a ramp): its 1:1.5 slopes stay grass, a steeper face where it
      // stops at a road or under a deck is the concrete of an abutment or retaining wall.
      if (kind !== AreaKind.Water && kind !== AreaKind.Building && ny < .86) c = ny < MADE_FACE && made?.(x, z) ? mix(c, RETAINING_FACE, smooth((MADE_FACE - ny) / .12))
        : mix(c, town || kind === AreaKind.Paved ? [124, 122, 116] : ny < .7 ? [128, 122, 110] : [132, 118, 92], smooth((.86 - ny) / .24));
      texture[k * 4] = Math.max(0, Math.min(255, c[0] * k2)); texture[k * 4 + 1] = Math.max(0, Math.min(255, c[1] * k2)); texture[k * 4 + 2] = Math.max(0, Math.min(255, c[2] * k2)); texture[k * 4 + 3] = rows || Math.max(ROW_CODES + 1, detail);
    }
    return { classes, texture };
  }

  /**
   * Streets and paths painted into the ground, so crossings and overlaps merge into one surface
   * that lies exactly on the terrain: no strips floating over it, cutting under it or fighting
   * each other. Per texel (MASK² over the chunk), the signed distance to the nearest edge of
   * R asphalt streets, G paved paths, B unpaved tracks and paths (encoded 128 + d × MASK_SCALE),
   * and in A the street coverage, which stays meaningful when mipmaps average the distances away.
   * Unpaved tracks and paths are narrow: B holds the first of their two fields (`paintStrip`),
   * `lines` (MASK² RGBA, when given) the second in R and their coverage in A; `streamMask` adds the
   * cycle lanes' and footpaths' (G, B). Far away, where mipmaps average every distance away, the
   * coverages draw them as A draws the streets: a lane or a track runs on as far as the street
   * beside it. Bridges and rails keep their meshes.
   */
  roadMask(cx: number, cz: number, size: number, town?: (x: number, z: number) => boolean, lines?: Uint8Array, nearRide?: (x:number,z:number,margin:number)=>boolean): Uint8Array {
    const N = MASK, cell = size / N, x0 = cx * size, z0 = cz * size, reach = MASK_RANGE + 16;
    const dist = [0, 1, 2].map(() => new Float32Array(N * N).fill(MASK_RANGE));
    const dirt1 = new Float32Array(N * N).fill(MASK_RANGE), dirt2 = new Float32Array(N * N).fill(MASK_RANGE);
    for (const line of this.lineGrid.query(x0 - reach, z0 - reach, x0 + size + reach, z0 + size + reach)) {
      if (line.bridge || line.rail || isCycleway(line)) continue;
      const channel = line.unpaved ? 2 : line.kind >= RoadKind.Path ? 1 : 0, field = dist[channel];
      const half = channel ? Math.max(line.width / 2, PATH_HALF_MIN) : line.width / 2, padLine = half + MASK_RANGE;
      if (channel === 2) { this.paintStrip(line.x, line.z, [[-half, half]], null, null, field, dirt1, dirt2, x0, z0, cell); continue; }
      // The whole carriageway is asphalt, parking strips too (there are no cars); painted cycle lanes
      // are red over it (see `streamMask`).
      const asphaltL0 = half, asphaltR0 = half, sided0 = false, taper = channel === 0 ? line.half : undefined;
      const bands: ([number, number] | null)[][] = [], kerbs: number[] = [];
      let banded = false;
      for (let s = 1; s < line.x.length; s++) {
        const ax = line.x[s - 1], az = line.z[s - 1], dx = line.x[s] - ax, dz = line.z[s] - az, inv = 1 / Math.max(1e-9, dx * dx + dz * dz);
        // A paved path alongside a street's sidewalk is that sidewalk (mapped as its own way), already
        // painted as a clean band: drawn again it would be a second, wobbly strip beside the first.
        if (channel === 1 && town && this.sidewalkTwin(line, s, town)) continue;
        // Other paved footways and paths are grey asphalt footpaths (`streamMask`); along town water
        // the quay's raised promenade (riverside.ts) is the paving, out to the footpath's edge.
        if (channel === 1 && isFootpath(line)) continue;
        const pad = padLine, asphaltL = asphaltL0, asphaltR = asphaltR0, sided = sided0;
        // A paved sidewalk runs along the street (decided per segment, so it ends cleanly) where the
        // street layout maps one, at its offset (a verge between stays ground); unmapped, in town, as
        // wide as the class gives (main streets wide, side streets narrow, service roads none).
        if (channel === 0) {
          const sec = line.sec?.[s - 1], inTown = !!town && town(ax + dx / 2, az + dz / 2), classWidth = SIDEWALK_WIDTH[line.kind as RoadKind] ?? 0;
          // Nearby paving is the clipped network mesh. Painting the original, untrimmed
          // bands underneath it leaves scallops and overlapping pavement at every junction.
          const raised=nearRide?.(Math.floor((ax+dx/2)/16)*16+8,Math.floor((az+dz/2)/16)*16+8,NETWORK_REACH);
          const pair = raised ? [null,null] : [this.walkBand(sec, -1, half, classWidth, inTown), this.walkBand(sec, 1, half, classWidth, inTown)];
          bands.push(pair); kerbs.push(half); banded ||= !!(pair[0] || pair[1]);
        }
        if(channel===0&&town&&line.kind<RoadKind.Path)continue;
        const i0 = Math.max(0, Math.floor((Math.min(ax, ax + dx) - pad - x0) / cell)), i1 = Math.min(N - 1, Math.ceil((Math.max(ax, ax + dx) + pad - x0) / cell));
        const j0 = Math.max(0, Math.floor((Math.min(az, az + dz) - pad - z0) / cell)), j1 = Math.min(N - 1, Math.ceil((Math.max(az, az + dz) + pad - z0) / cell));
        for (let j = j0; j <= j1; j++) {
          const pz = z0 + (j + .5) * cell;
          for (let i = i0; i <= i1; i++) {
            const px = x0 + (i + .5) * cell, t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) * inv));
            // Left of the direction (x east, z south): (dz, -dx).
            const r = Math.hypot(ax + dx * t - px, az + dz * t - pz), k = j * N + i, d = r - (taper ? taper[s - 1] + (taper[s] - taper[s - 1]) * t : sided && (px - ax) * dz - (pz - az) * dx > 0 ? asphaltL : asphaltR);
            if (d < field[k]) field[k] = d;
          }
        }
      }
      // A band from the kerb also covers the carriageway (asphalt paints over it).
      if (banded) this.paintBands(line.x, line.z, bands, kerbs, true, dist[1], x0, z0, cell);
    }
    // Junctions: the asphalt reaches every rounded kerb return of the street network.
    if (town) {
      const network=this.streetNetwork(cx,cz,size,town);
      this.paintReturns({...network,returns:[...network.surfaces,...network.returns]},dist[0],x0,z0,cell);
    }
    const out = new Uint8Array(N * N * 4), encode = (d: number) => Math.max(0, Math.min(255, Math.round(128 + d * MASK_SCALE)));
    for (let k = 0; k < N * N; k++) {
      out[k * 4] = encode(dist[0][k]); out[k * 4 + 1] = encode(dist[1][k]); out[k * 4 + 2] = encode(dirt1[k]);
      out[k * 4 + 3] = maskCoverage(dist[0][k], cell);
    }
    if (lines) for (let k = 0; k < N * N; k++) { lines[k * 4] = encode(dirt2[k]); lines[k * 4 + 3] = maskCoverage(Math.max(dirt1[k], dirt2[k]), cell); }
    return out;
  }

  /**
   * Sidewalk bands along a line into the paths channel: `bands[s - 1]` holds segment s's [left,
   * right] bands as offsets from the centre ([from, to] or null), `kerbs[s - 1]` its kerb. Each texel
   * takes the band of the segment nearest to it (every segment counts, banded or not): measured per
   * segment, a band beyond a verge would ring every vertex and pave the verge. With `cover`, a band
   * starting at the kerb also covers the carriageway.
   */
  private paintBands(xs: ArrayLike<number>, zs: ArrayLike<number>, bands: ([number, number] | null)[][], kerbs: number[], cover: boolean, field: Float32Array, x0: number, z0: number, cell: number, open = false) {
    const N = MASK, near = this.nearR, seg = this.nearSeg, left = this.nearLeft, touched = this.touched;
    let reach = 0;
    for (const pair of bands) for (const b of pair) if (b) reach = Math.max(reach, b[1]);
    reach += MASK_RANGE;
    for (let s = 1; s < xs.length && s - 1 < bands.length; s++) {
      const ax = xs[s - 1], az = zs[s - 1], dx = xs[s] - ax, dz = zs[s] - az, inv = 1 / Math.max(1e-9, dx * dx + dz * dz);
      const i0 = Math.max(0, Math.floor((Math.min(ax, ax + dx) - reach - x0) / cell)), i1 = Math.min(N - 1, Math.ceil((Math.max(ax, ax + dx) + reach - x0) / cell));
      const j0 = Math.max(0, Math.floor((Math.min(az, az + dz) - reach - z0) / cell)), j1 = Math.min(N - 1, Math.ceil((Math.max(az, az + dz) + reach - z0) / cell));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const px = x0 + (i + .5) * cell, pz = z0 + (j + .5) * cell, t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) * inv));
        const r = Math.hypot(ax + dx * t - px, az + dz * t - pz), k = j * N + i;
        if (r >= near[k]) continue;
        if (near[k] === Infinity) touched.push(k);
        // Left of the direction (x east, z south): (dz, -dx). (`open`: round the line's first and
        // last point nothing is painted, a lane stops square at the line's ends.)
        near[k] = r; seg[k] = open && ((s === 1 && t <= 0) || (s === xs.length - 1 && t >= 1)) ? -1 : s - 1; left[k] = (px - ax) * dz - (pz - az) * dx > 0 ? 1 : 0;
      }
    }
    for (const k of touched) {
      const r = near[k], band = seg[k] < 0 ? null : bands[seg[k]][left[k] ? 0 : 1];
      near[k] = Infinity;
      if (!band) continue;
      const d = cover && band[0] <= kerbs[seg[k]] + .01 ? r - band[1] : Math.max(band[0] - r, r - band[1]);
      if (d < field[k]) field[k] = d;
    }
    touched.length = 0;
  }

  /**
   * Bands along a line too narrow for one distance field (paths, painted cycle lanes) into a
   * two-field mask: per texel the band nearest it as F1 = lo − o and F2 = o − hi (o the offset
   * from the line's nearest segment, left positive; inside where both are negative). Each is linear
   * across the line, so bilinear filtering keeps both edges exact however narrow the band; the
   * distance to the nearest edge alone (|o| − half) kinks on the centre line, and a band under
   * ~3 m (1.5 texels) came out ragged, a lane a string of blobs. Round a vertex (the outside of a
   * bend, and a round end) the edges on the texel's side take the distance to the vertex.
   * A texel more than STRIP_LINEAR from a band's far edge holds no field of that edge (0): no
   * filtered sample of that edge uses it, and between two bands that meet a negative value there
   * would paint the gap. `cut(band, station)` (m along the line, before its start negative;
   * positive where nothing is painted) ends the bands (square) and breaks them; with it the ends
   * are square, without it round. `clip(x, z)` (positive where nothing is painted) is asked where
   * the band is within a metre. Each texel keeps the band (of any line) it lies deepest in or
   * nearest to (`best`, the plain distance).
   */
  private paintStrip(xs: ArrayLike<number>, zs: ArrayLike<number>, bands: readonly (readonly [number, number])[], cut: ((band: number, s: number) => number) | null, clip: ((x: number, z: number) => number) | null, best: Float32Array, f1: Float32Array, f2: Float32Array, x0: number, z0: number, cell: number) {
    const N = MASK, near = this.nearR, seg = this.nearSeg, touched = this.touched, n = xs.length;
    if (n < 2 || !bands.length) return;
    let reach = 0;
    for (const b of bands) reach = Math.max(reach, Math.abs(b[0]), Math.abs(b[1]));
    reach += MASK_RANGE;
    for (let s = 1; s < n; s++) {
      const ax = xs[s - 1], az = zs[s - 1], dx = xs[s] - ax, dz = zs[s] - az, inv = 1 / Math.max(1e-9, dx * dx + dz * dz);
      const i0 = Math.max(0, Math.floor((Math.min(ax, ax + dx) - reach - x0) / cell)), i1 = Math.min(N - 1, Math.ceil((Math.max(ax, ax + dx) + reach - x0) / cell));
      const j0 = Math.max(0, Math.floor((Math.min(az, az + dz) - reach - z0) / cell)), j1 = Math.min(N - 1, Math.ceil((Math.max(az, az + dz) + reach - z0) / cell));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const px = x0 + (i + .5) * cell, pz = z0 + (j + .5) * cell, t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) * inv));
        const r = Math.hypot(ax + dx * t - px, az + dz * t - pz), k = j * N + i;
        if (r >= near[k]) continue;
        if (near[k] === Infinity) touched.push(k);
        near[k] = r; seg[k] = s;
      }
    }
    let st: Float64Array | null = null;
    if (cut) { st = new Float64Array(n); for (let i = 1; i < n; i++) st[i] = st[i - 1] + Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]); }
    for (const k of touched) {
      const s = seg[k], r = near[k];
      near[k] = Infinity;
      if (r > reach) continue;
      const ax = xs[s - 1], az = zs[s - 1], dx = xs[s] - ax, dz = zs[s] - az, len = Math.hypot(dx, dz) || 1e-9;
      const px = x0 + (k % N + .5) * cell, pz = z0 + (Math.floor(k / N) + .5) * cell;
      const along = ((px - ax) * dx + (pz - az) * dz) / len, o = ((px - ax) * dz - (pz - az) * dx) / len;
      // Round a vertex: the outside of a bend, or (without `cut`) past an end.
      const beyond = along < 0 ? s > 1 || !cut : along > len ? s < n - 1 || !cut : false, side = o >= 0 ? 1 : -1, radial = side * r;
      const sAt = st ? st[s - 1] + (beyond ? Math.max(0, Math.min(len, along)) : along) : 0;
      let bestT = Infinity, b1 = 0, b2 = 0;
      for (let b = 0; b < bands.length; b++) {
        const lo = bands[b][0], hi = bands[b][1];
        let a1 = lo - (beyond && lo * side > 0 ? radial : o), a2 = (beyond && hi * side > 0 ? radial : o) - hi, tent = Math.max(a1, a2);
        if (cut) { const c = cut(b, sAt); if (c > tent) tent = c; if (c > a1) a1 = c; if (c > a2) a2 = c; }
        if (clip && tent < 1) { const c = clip(px, pz); if (c > tent) tent = c; if (c > a1) a1 = c; if (c > a2) a2 = c; }
        if (tent >= bestT) continue;
        // Far outside one edge, no field of the other (see above).
        const w = hi - lo;
        if (a2 > 0 && w + a2 > STRIP_LINEAR && a1 < 0) a1 = 0;
        if (a1 > 0 && w + a1 > STRIP_LINEAR && a2 < 0) a2 = 0;
        bestT = tent; b1 = a1; b2 = a2;
      }
      if (bestT < best[k]) { best[k] = bestT; f1[k] = b1; f2[k] = b2; }
    }
    touched.length = 0;
  }
  /** Scratch for `paintBands`: per texel the nearest segment of the line being painted. */
  private readonly nearR = new Float32Array(MASK * MASK).fill(Infinity);
  private readonly nearSeg = new Int32Array(MASK * MASK);
  private readonly nearLeft = new Uint8Array(MASK * MASK);
  private readonly touched: number[] = [];

  /** Per paved path, which of its segments run along a town street's sidewalk (computed once). */
  private readonly sidewalkTwins = new WeakMap<PreparedLine, Uint8Array>();
  /**
   * Whether segment `s` of a paved path runs alongside a street carriageway (the ridden one too),
   * within the widest sidewalk plus SIDEWALK_TWIN of its edge and roughly parallel to it (both ends
   * about equally far from the edge), in town: that street's sidewalk, mapped as its own way, which
   * the street's band already paints. Rails do not count: a path beside a railway stays.
   */
  private sidewalkTwin(line: PreparedLine, s: number, town: (x: number, z: number) => boolean): boolean {
    // The ride needs its own mapped surface; a pedestrian street is not a sidewalk either.
    if (line.ride || line.kind === RoadKind.Pedestrian) return false;
    let flags = this.sidewalkTwins.get(line);
    if (!flags) {
      flags = new Uint8Array(line.x.length);
      if(line.sidewalk){
        for(let k=1;k<line.x.length;k++){
          const x=(line.x[k-1]+line.x[k])/2,z=(line.z[k-1]+line.z[k])/2,h=pathHalf(line);
          for(const road of this.lineGrid.query(x-16,z-16,x+16,z+16)){
            if(road.bridge||road.rail||road.unpaved||road.kind>=RoadKind.Path)continue;
            for(let j=1;j<road.x.length;j++){
              const ax=road.x[j-1],az=road.z[j-1],dx=road.x[j]-ax,dz=road.z[j]-az,len=Math.hypot(dx,dz)||1,t=((x-ax)*dx+(z-az)*dz)/(len*len);
              if(t<0||t>1)continue;
              const o=((x-ax)*dz-(z-az)*dx)/len,half=road.half?road.half[j-1]+(road.half[j]-road.half[j-1])*t:road.width/2;
              const band=this.walkBand(road.sec?.[j-1],o>0?-1:1,half,SIDEWALK_WIDTH[road.kind as RoadKind]??0,town(x,z));
              if(band&&band[0]<=half+.3&&Math.abs(o)-h>=band[0]-.3&&Math.abs(o)+h<=band[1]+.1)flags[k]=1;
            }
          }
        }
        if(flags.subarray(1).some(v=>!v))flags.fill(0);
        this.sidewalkTwins.set(line,flags);return flags[s]===1;
      }
      // Distance outside the nearest carriageway edge.
      const band = SIDEWALK_WIDTH[RoadKind.Primary]! + SIDEWALK_TWIN, edge = (x: number, z: number) => {
        const hit = this.carriageways.nearest(x, z, band + 12, this.probe);
        if (hit.tag !== 0) return Infinity;
        // A footway beyond a cycle track is its own path. The street's sidewalk stops at the
        // track, so absorbing that footway would leave stubs wherever its distance varies.
        const e = hit.edge, dx = hit.x! - x, dz = hit.z! - z, d = Math.hypot(dx, dz);
        if (d > 0 && this.rayCycleTrack(x, z, dx / d, dz / d, d) < d) return Infinity;
        return e;
      };
      for (let k = 1; k < line.x.length; k++) {
        const ax = line.x[k - 1], az = line.z[k - 1], bx = line.x[k], bz = line.z[k], len = Math.hypot(bx - ax, bz - az), mx = (ax + bx) / 2, mz = (az + bz) / 2;
        if (len < 1 || !town(mx, mz)) continue;
        const ea = edge(ax, az), eb = edge(bx, bz), em = edge(mx, mz);
        if (Math.min(ea, eb, em) > .3 && Math.max(ea, eb, em) <= band && Math.abs(ea - eb) <= .35 * len + .5) flags[k] = 1;
      }
      // A connector that leaves the sidewalk must stay connected. Absorbing isolated
      // segments by proximity produced disconnected, round-ended pieces in the verge.
      if(flags.subarray(1).some(v=>!v))flags.fill(0);
      this.sidewalkTwins.set(line, flags);
    }
    return flags[s] === 1;
  }

  // ─── street network: kerbs, raised sidewalks, rounded returns (streetNetwork.ts) ───

  /** The last chunk's network, with the town test it was built for (a chunk's meshes and road
   *  mask ask for the same one). */
  private lastNetwork: { key: string; town: (x: number, z: number) => boolean; network: StreetNetwork } | null = null;
  /**
    * The kerbed network round a chunk: paved streets and drives on the ground, the
   * ridden ones among them, with the mapped or class rule's sidewalk on each side in town.
   */
  streetNetwork(cx: number, cz: number, size: number, townAt: (x: number, z: number) => boolean): StreetNetwork {
    const key = `${cx},${cz},${size}`;
    if (this.lastNetwork?.key === key && this.lastNetwork.town === townAt) return this.lastNetwork.network;
    // Town or not, per 8 m cell (asked for every segment of every street).
    const townCells = new Map<number, boolean>(), town = (x: number, z: number) => {
      const key = (Math.floor(x / 8) + 32768) * 65536 + Math.floor(z / 8) + 32768;
      let v = townCells.get(key);
      if (v === undefined) townCells.set(key, v = townAt(Math.floor(x / 8) * 8 + 4, Math.floor(z / 8) * 8 + 4));
      return v;
    };
    const x0 = cx * size, z0 = cz * size, window = { minX: x0 - NETWORK_MARGIN, minZ: z0 - NETWORK_MARGIN, maxX: x0 + size + NETWORK_MARGIN, maxZ: z0 + size + NETWORK_MARGIN };
    const lines: NetworkLine[] = [];
    // The band on one side: the mapped layout's sidewalk (at its offset, a verge before it) and
    // cycle track, else the class rule in town.
    // A town street side mapped without a sidewalk still has its kerb stone.
    const band = (sec: StreetSection | undefined, side: number, classWidth: number, inTown: boolean): Band | null => {
      const walk = this.walkBand(sec, side, 0, classWidth, inTown), track = sec?.track?.[side > 0 ? 1 : 0] ?? 0;
      if (!walk) return track > 0 ? { to: track, track, verge: 0 } : inTown && classWidth > 0 ? { to: KERB_STRIP, track: 0, verge: 0 } : null;
      return mappedWalk(sec, side) ? { to: Math.max(walk[1], track), track, verge: walk[0] } : { to: track + walk[1], track, verge: track };
    };
    // The paving stops at a cycle track running along the street (mapped as its own way): the
    // track keeps its own surface, the kerb and any verge before it stay. Asked at the middle of
    // each segment, from the kerb there (left: (dz, -dx), right: (-dz, dx)).
    const clipped = (b: Band | null, mx: number, mz: number, ux: number, uz: number, half: number): Band | null => {
      if (!b || b.to <= KERB_STRIP) return b;
      // A separately mapped sidewalk owns its actual alignment. Reconstructing
      // it from changing offsets of the road made zigzags and duplicate strips.
      if(b.verge>=.8){
        const d=half+(b.verge+b.to)/2,hit=this.sidewalkPaths.nearest(mx+ux*d,mz+uz*d,3,this.probe);
        if(hit.tag>=0&&hit.edge<2){
          const g=this.sidewalkPaths,s=hit.tag,dx=g.bx[s]-g.ax[s],dz=g.bz[s]-g.az[s];
          if(Math.abs(dx*uz-dz*ux)>.8*Math.hypot(dx,dz))return {to:Math.max(KERB_STRIP,b.track),track:b.track,verge:0};
        }
        // So does a way the route follows along the street beyond its verge: the ride is drawn on
        // its own alignment (`sidewalkTwin`), the band keeps its kerb. (A ride only crossing the
        // band leaves it; there the band lies flush.)
        const along=(t:number)=>{const r=this.ride?.(mx+ux*d-uz*t,mz+uz*d+ux*t);return !!r&&r.d<(r.half??0)+.3;};
        if(along(-1.5)&&along(1.5))return {to:Math.max(KERB_STRIP,b.track),track:b.track,verge:0};
      }
      const start = Math.max(b.verge, b.track), d = this.rayCycleTrack(mx + ux * (half + start), mz + uz * (half + start), ux, uz, b.to - start + .1);
      if (d >= b.to - start) return b;
      return start + d >= BAND_CLIP ? { to: start + d, track: Math.min(b.track, start + d), verge: Math.min(b.verge, start + d) } : { to: KERB_STRIP, track: 0, verge: 0 };
    };
    for (const line of this.lineGrid.query(window.minX, window.minZ, window.maxX, window.maxZ)) {
      if (line.bridge || line.rail || line.unpaved || line.kind >= RoadKind.Path) continue;
      const walk = SIDEWALK_WIDTH[line.kind as RoadKind] ?? 0, x = Array.from(line.x), z = Array.from(line.z), bands: (Band | null)[] = [], halves = line.half ? Array.from(line.half) : x.map(() => line.width / 2);
      for (let i = 1; i < line.x.length; i++) {
        const mx = (line.x[i - 1] + line.x[i]) / 2, mz = (line.z[i - 1] + line.z[i]) / 2, dx = line.x[i] - line.x[i - 1], dz = line.z[i] - line.z[i - 1], l = Math.hypot(dx, dz) || 1, half = (halves[i - 1] + halves[i]) / 2;
        // Urban land often stops at the street boundary. Its carriageway and
        // median inherit the frontage's street style, rather than losing kerbs.
        const frontage=half+walk;
        const inTown = walk > 0 && (town(mx,mz)||town(mx+dz/l*frontage,mz-dx/l*frontage)||town(mx-dz/l*frontage,mz+dx/l*frontage)), sec = line.sec?.[i - 1];
        // The bridge's approach slab owns this part of the ridden street. Its
        // ground can be a lower street; draping an upper sidewalk onto it makes a chute.
        let apron=false;
        if(line.ride)for(let k=0;k<this.rideDeckEnds.length;k+=2)if(Math.hypot(mx-this.rideDeckEnds[k],mz-this.rideDeckEnds[k+1])<12){apron=true;break;}
        if(apron){bands.push(null,null);continue;}
        bands.push(clipped(band(sec, -1, walk, inTown), mx, mz, dz / l, -dx / l, half), clipped(band(sec, 1, walk, inTown), mx, mz, -dz / l, dx / l, half));
      }
      // The street's arc length at each vertex (its chain's, the same in every chunk): the paving
      // runs on across its pieces.
      const at: number[] = [];
      for (let i = 0, s = 0; i < x.length; i++) { if (i) s += Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]); at.push((line.phase ?? 0) + (line.dir ?? 1) * s); }
      if (x.length >= 2) lines.push({ x, z, half: halves, kind: line.kind as RoadKind, bands, at });
    }
    // A street ending where a bridge deck, a service road or a track carries on is no dead end.
    const continued = (x: number, z: number) => {
      // Structure stations are sampled (~9 m apart); the prepared street ends may lie up to
      // half a sample plus the endpoint weld away from the portal station.
      if(this.tunnelEnds.some(p=>Math.hypot(p.x-x,p.z-z)<6))return true;
      for (let k = 0; k < this.rideDeckEnds.length; k += 2) if (Math.hypot(this.rideDeckEnds[k] - x, this.rideDeckEnds[k + 1] - z) < 1.5) return true;
      for (const other of this.lineGrid.query(x - 2, z - 2, x + 2, z + 2)) {
        if (other.rail || !(other.bridge || other.unpaved || other.kind > RoadKind.Minor)) continue;
        const n = other.x.length;
        if (Math.hypot(other.x[0] - x, other.z[0] - z) < 1.5 || Math.hypot(other.x[n - 1] - x, other.z[n - 1] - z) < 1.5) return true;
      }
      return false;
    };
    const network = buildNetworkIn(lines, window, continued);
    // Kerbs drop at the mapped crossings. (Drives and paths meeting a street keep its sidewalk at
    // its level across their mouth; a path climbs onto it from behind, see streetNetwork.ts.)
    for (const line of this.lineGrid.query(window.minX, window.minZ, window.maxX, window.maxZ)) for (const c of this.mappedCrossings.get(line) ?? []) network.drops.push(c);
    this.lastNetwork = { key, town: townAt, network };
    return network;
  }

  /** Per chunk (its street context): where its raised sidewalks stand. */
  private readonly raised = new WeakMap<StreetContext, (x: number, z: number) => boolean>();
  /** Height of the raised sidewalk over the ground at (x, z) in the chunk of `street` (0 off it):
   *  what stands on a sidewalk stands on its top. */
  sidewalkLift(x: number, z: number, street: StreetContext): number { return this.raised.get(street)?.(x, z) ? KERB_HEIGHT : 0; }

  /** Raised geometry of the chunk's network, within NETWORK_REACH of the ride. */
  private networkMeshes(cx: number, cz: number, size: number, street: StreetContext, height: (x: number, z: number) => number, gradient: (x: number, z: number) => [number, number, number], nearRide: (x: number, z: number, margin: number) => boolean, inChunk: (x: number, z: number) => boolean, out: MeshBuilder) {
    const network = this.streetNetwork(cx, cz, size, street.town), x0 = cx * size, z0 = cz * size;
    // Ways at ground level that meet the sidewalks: paths, cycleways, drives and tracks.
    const paths = this.lineGrid.query(x0 - NETWORK_MARGIN, z0 - NETWORK_MARGIN, x0 + size + NETWORK_MARGIN, z0 + size + NETWORK_MARGIN)
      .filter(l => !l.bridge && !l.rail && l.kind >= RoadKind.Service).map(l => ({ x: l.x, z: l.z, half: Math.max(l.width / 2, isFootpath(l) ? FOOTPATH_HALF : isCycleway(l) ? CYCLE_HALF_MIN : PATH_HALF_MIN) }));
    const stats = emitNetwork(network, {
      ground: height, normal: gradient, owns: inChunk,
      obstacle: (x, z, nx, nz, reach) => Math.min(this.rayObstacle(x, z, nx, nz, reach),this.rayCycleTrack(x,z,nx,nz,reach)),
      raised: (x, z) => nearRide(x, z, NETWORK_REACH),
      ridden: (x, z) => nearRide(x, z, -RIDDEN_IN) || !!street.rider?.(x, z),
      kerbed:street.town,
      paths,
    }, out);
    this.raised.set(street, raisedIndex(stats));
  }

  /** How far along the ray from (x, z) in direction (nx, nz) the first wall (a building's outline)
   *  or shore is, up to `reach`; Infinity when clear, 0 when (x, z) is in a building or water. */
  rayObstacle(x: number, z: number, nx: number, nz: number, reach: number): number {
    const ex = x + nx * reach, ez = z + nz * reach;
    let best = Infinity;
    // Crossing a building's outline (entering it, or leaving it when the ray starts inside: 0).
    this.buildingGrid.each(Math.min(x, ex), Math.min(z, ez), Math.max(x, ex), Math.max(z, ez), b => {
      const r = b.ring, n = r.length / 2;
      let crossings = 0;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const ax = r[j * 2], az = r[j * 2 + 1], dx = r[i * 2] - ax, dz = r[i * 2 + 1] - az;
        // Even-odd test of the start point, on the same pass.
        if ((az > z) !== (r[i * 2 + 1] > z) && x < ax + (z - az) * dx / dz) crossings++;
        const den = nx * dz - nz * dx;
        if (Math.abs(den) < 1e-9) continue;
        const t = ((ax - x) * dz - (az - z) * dx) / den, u = ((ax - x) * nz - (az - z) * nx) / den;
        if (t >= 0 && t <= reach && u >= 0 && u <= 1 && t < best) best = t;
      }
      if (crossings % 2) best = 0;
    });
    if (best === 0) return 0;
    // The shore: bisected where the ray's far end is wet.
    if (this.waterLevelAt(x, z) !== undefined) return 0;
    if (this.waterLevelAt(ex, ez) !== undefined) {
      let lo = 0, hi = reach;
      for (let k = 0; k < 7; k++) { const m = (lo + hi) / 2; if (this.waterLevelAt(x + nx * m, z + nz * m) !== undefined) hi = m; else lo = m; }
      best = Math.min(best, lo);
    }
    return best;
  }

  /**
   * How far along the ray from (x, z) in direction (nx, nz) a paved cycle track running across it
   * (along the kerb the ray leaves, at more than 60°) begins, up to `reach`; 0 inside one, Infinity
   * when clear. A track crossing the ray lengthwise is a path meeting the band, not an edge of it.
   */
  rayCycleTrack(x: number, z: number, nx: number, nz: number, reach: number): number {
    const ex = x + nx * reach, ez = z + nz * reach, g = this.cycleTracks;
    let best = Infinity;
    g.each(Math.min(x, ex), Math.min(z, ez), Math.max(x, ex), Math.max(z, ez), k => {
      const ax = g.ax[k], az = g.az[k], dx = g.bx[k] - ax, dz = g.bz[k] - az, l = Math.hypot(dx, dz), half = g.half[k];
      if (l < 1e-6) return;
      const ux = dx / l, uz = dz / l;
      if (Math.abs(ux * nx + uz * nz) > .5) return;
      // Signed distance of the ray's points from the track's centre line: s0 + rate · t.
      const s0 = (x - ax) * -uz + (z - az) * ux, rate = nx * -uz + nz * ux;
      let t = 0;
      if (Math.abs(s0) > half) { if (s0 * rate >= 0) return; t = (Math.abs(s0) - half) / Math.abs(rate); }
      if (t > reach || t >= best) return;
      // Beside the segment (a little past its ends, so a bend's joints leave no gap).
      const u = (x + nx * t - ax) * ux + (z + nz * t - az) * uz;
      if (u >= -.5 && u <= l + .5) best = t;
    });
    return best;
  }

  /** Kerb returns into the asphalt channel: each return's area (between its corner point and the
   *  curve) as a signed distance, grown RETURN_GROW under the raised kerb. */
  private paintReturns(network: StreetNetwork, field: Float32Array, x0: number, z0: number, cell: number) {
    const N = MASK;
    for (const poly of network.returns) {
      let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < poly.length; i += 2) { minX = Math.min(minX, poly[i]); maxX = Math.max(maxX, poly[i]); minZ = Math.min(minZ, poly[i + 1]); maxZ = Math.max(maxZ, poly[i + 1]); }
      const i0 = Math.max(0, Math.floor((minX - MASK_RANGE - x0) / cell)), i1 = Math.min(N - 1, Math.ceil((maxX + MASK_RANGE - x0) / cell));
      const j0 = Math.max(0, Math.floor((minZ - MASK_RANGE - z0) / cell)), j1 = Math.min(N - 1, Math.ceil((maxZ + MASK_RANGE - z0) / cell));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const px = x0 + (i + .5) * cell, pz = z0 + (j + .5) * cell;
        let d = Infinity;
        for (let a = 0, m = poly.length / 2, b = m - 1; a < m; b = a++) {
          const ax = poly[b * 2], az = poly[b * 2 + 1], dx = poly[a * 2] - ax, dz = poly[a * 2 + 1] - az, l2 = dx * dx + dz * dz || 1;
          const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
          d = Math.min(d, Math.hypot(ax + dx * t - px, az + dz * t - pz));
        }
        const signed = (insideRings([poly], px, pz) ? -d : d) - RETURN_GROW, k = j * N + i;
        if (signed < field[k]) field[k] = signed;
      }
    }
  }

  /** Streams and ditches painted into the ground like the streets: per texel (MASK² over the
   *  chunk) the signed distance to the water's edge (R), encoded as in `roadMask`. Streets painted
   *  on top cover them where they pass under (culverts), and bridges span them. Also red cycle
   *  lanes (G) and grey asphalt footpaths (B: paved footways and paths that are neither a street's
   *  sidewalk, see `roadMask`). With `lineMask` (RGBA, see `roadMask`) their coverage too: cycle
   *  lanes in G, footpaths in B. */
  streamMask(cx: number, cz: number, size: number, town?: (x: number, z: number) => boolean, lineMask?: Uint8Array): Uint8Array {
    const N = MASK, cell = size / N, x0 = cx * size, z0 = cz * size, water = new Float32Array(N * N).fill(MASK_RANGE), cycle = new Float32Array(N * N).fill(MASK_RANGE), foot = new Float32Array(N * N).fill(MASK_RANGE);
    const splat = (field: Float32Array, xs: ArrayLike<number>, zs: ArrayLike<number>, half: number) => {
      const pad = half + MASK_RANGE;
      for (let s = 1; s < xs.length; s++) {
        const ax = xs[s - 1], az = zs[s - 1], dx = xs[s] - ax, dz = zs[s] - az, inv = 1 / Math.max(1e-9, dx * dx + dz * dz);
        const i0 = Math.max(0, Math.floor((Math.min(ax, ax + dx) - pad - x0) / cell)), i1 = Math.min(N - 1, Math.ceil((Math.max(ax, ax + dx) + pad - x0) / cell));
        const j0 = Math.max(0, Math.floor((Math.min(az, az + dz) - pad - z0) / cell)), j1 = Math.min(N - 1, Math.ceil((Math.max(az, az + dz) + pad - z0) / cell));
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
          const px = x0 + (i + .5) * cell, pz = z0 + (j + .5) * cell, t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) * inv));
          const d = Math.hypot(ax + dx * t - px, az + dz * t - pz) - half, k = j * N + i;
          if (d < field[k]) field[k] = d;
        }
      }
    };
    for (const index of this.streamGrid.query(x0 - 12, z0 - 12, x0 + size + 12, z0 + size + 12)) { const stream = this.streams[index]; splat(water, stream.x, stream.z, Math.max(stream.width / 2, PATH_HALF_MIN)); }
    // Cycleways: red asphalt, at least CYCLE_HALF_MIN half wide, clipped at every carriageway's kerb:
    // where one crosses or runs onto a street, the street's asphalt wins (no red strip across it).
    const ways = new Float32Array(N * N).fill(MASK_RANGE), lines = this.lineGrid.query(x0 - 12, z0 - 12, x0 + size + 12, z0 + size + 12);
    for (const line of lines) if (!line.bridge && isCycleway(line)) splat(ways, line.x, line.z, Math.max(line.width / 2, CYCLE_HALF_MIN));
    const kerb = new Float32Array(N * N).fill(NaN), kerbAt = (k: number) => { let e = kerb[k]; if (e !== e) e = kerb[k] = this.carriagewayEdge(x0 + (k % N + .5) * cell, z0 + (Math.floor(k / N) + .5) * cell, MASK_RANGE); return e; };
    for (let k = 0; k < N * N; k++) if (ways[k] < 1) ways[k] = Math.max(ways[k], -kerbAt(k));
    // The red itself in two fields (`paintStrip`, G and A): a painted lane is narrower than a texel.
    const cycle2 = new Float32Array(N * N).fill(MASK_RANGE), cycleNear = new Float32Array(N * N).fill(MASK_RANGE);
    const kerbClip = (x: number, z: number) => -kerbAt(Math.min(N - 1, Math.max(0, Math.floor((z - z0) / cell))) * N + Math.min(N - 1, Math.max(0, Math.floor((x - x0) / cell))));
    for (const line of lines) if (!line.bridge && isCycleway(line)) { const h = Math.max(line.width / 2, CYCLE_HALF_MIN); this.paintStrip(line.x, line.z, [[-h, h]], null, kerbClip, cycleNear, cycle, cycle2, x0, z0, cell); }
    // Mapped cycle lanes inside a street's kerb and cycle tracks just outside it, on their side.
    for (const line of lines) {
      if (line.bridge || (!line.cycle && !line.track)) continue;
      const strip = this.laneStrip(line, x0, z0, size);
      if (strip) this.paintStrip(strip.x, strip.z, strip.bands, strip.cut, null, cycleNear, cycle, cycle2, x0, z0, cell);
    }
    // Footpaths, segment by segment (a stretch that is a street's sidewalk is painted with the street),
    // clipped at every carriageway's kerb and at a cycle track's edge: where they overlap, the
    // street's asphalt and the red track win, and the footpath's edge (and its white line) runs
    // along theirs.
    for (const line of this.lineGrid.query(x0 - 12, z0 - 12, x0 + size + 12, z0 + size + 12)) {
      if (!isFootpath(line)) continue;
      const half = Math.max(line.width / 2, FOOTPATH_HALF);
      for (let s = 1; s < line.x.length; s++) {
        if (town && this.sidewalkTwin(line, s, town)) continue;
        splat(foot, [line.x[s - 1], line.x[s]], [line.z[s - 1], line.z[s]], half);
      }
    }
    for (let k = 0; k < N * N; k++) {
      if (foot[k] >= MASK_RANGE) continue;
      const d = Math.max(Math.min(foot[k], Math.max(foot[k], ways[k]) - PATH_GAP), -ways[k] - PATH_UNDER);
      // (A carriageway only ever clips paint; texels a metre out stay unpainted either way.)
      foot[k] = d < 1 ? Math.max(d, -this.carriagewayEdge(x0 + (k % N + .5) * cell, z0 + (Math.floor(k / N) + .5) * cell, MASK_RANGE) - PATH_UNDER) : d;
    }
    const out = new Uint8Array(N * N * 4), encode = (d: number) => Math.max(0, Math.min(255, Math.round(128 + d * MASK_SCALE)));
    for (let k = 0; k < N * N; k++) { out[k * 4] = encode(water[k]); out[k * 4 + 1] = encode(cycle[k]); out[k * 4 + 2] = encode(foot[k]); out[k * 4 + 3] = encode(cycle2[k]); }
    if (lineMask) for (let k = 0; k < N * N; k++) { lineMask[k * 4 + 1] = maskCoverage(Math.max(cycle[k], cycle2[k]), cell); lineMask[k * 4 + 2] = maskCoverage(foot[k], cell); }
    return out;
  }

  /**
   * The chunk's drawn ground surfaces as exact primitives, packed for the ground shader
   * (`vectorRoads.ts`): what `roadMask` and `streamMask` paint, from the drawn alignments, and
   * the markings (lane lines, centre dashes, edge lines; a cycle lane's line on its inner side),
   * which run on through the pieces of a street and stop at junctions (as `paintLine` did).
   */
  vectorRoads(cx: number, cz: number, size: number, town: (x: number, z: number) => boolean): { data: Uint32Array; height: number; count: number; overflow: number; max: number } {
    const x0 = cx * size, z0 = cz * size, pack = new VectorPacker(size), margin = VEC_MARGIN;
    const win = { minX: x0 - margin, minZ: z0 - margin, maxX: x0 + size + margin, maxZ: z0 + size + margin };
    // A stroke along a line's alignment: from s0 to s1, `offset` left of it, half width `half(s)`;
    // arcs in pieces of at most VEC_ARC_PIECE metres and a quarter turn.
    const stroke = (line: PreparedLine, s0: number, s1: number, offset: number, half: (s: number) => number, surface: Surface, flags: number, u?: { phase: number; dir: number }) => {
      if (s1 - s0 < .05) return;
      const prims = slice(this.alignmentOf(line), s0, s1), inside = surface === Surface.Carriageway;
      prims.forEach((p, k) => {
        const f = flags & ~((k > 0 ? PrimFlag.SquareStart : 0) | (k < prims.length - 1 ? PrimFlag.SquareEnd : 0)) | (u && u.dir < 0 ? PrimFlag.DirBack : 0);
        if (!p.arc) {
          const dx = (p.bx - p.ax) / p.len, dz = (p.bz - p.az) / p.len, ox = dz * offset, oz = -dx * offset, h0 = half(p.s), h1 = half(p.s + p.len), reach = Math.max(h0, h1) + VEC_REACH;
          const ax = p.ax + ox - x0, az = p.az + oz - z0, bx = p.bx + ox - x0, bz = p.bz + oz - z0;
          if (Math.max(ax, bx) + reach < -margin || Math.min(ax, bx) - reach > size + margin || Math.max(az, bz) + reach < -margin || Math.min(az, bz) - reach > size + margin) return;
          const ex = bx - ax, ez = bz - az, l2 = ex * ex + ez * ez || 1;
          const near = (x: number, z: number) => { const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / l2)); return Math.hypot(ax + ex * t - x, az + ez * t - z); };
          pack.add({ type: PrimType.Straight, surface, flags: f, ax, az, bx, bz, h0, h1, u0: u ? u.phase + u.dir * p.s : 0 }, Math.min(ax, bx) - reach, Math.min(az, bz) - reach, Math.max(ax, bx) + reach, Math.max(az, bz) + reach, near, reach, inside ? { surface, depth: Math.min(h0, h1) } : undefined);
          return;
        }
        const sg = Math.sign(p.sweep), r = p.r + offset * sg, pieces = Math.max(1, Math.ceil(Math.max(p.len * r / p.r / VEC_ARC_PIECE, Math.abs(p.sweep) / (Math.PI / 2))));
        if (r <= .05) return;
        for (let q = 0; q < pieces; q++) {
          const a0 = p.a0 + p.sweep * q / pieces, a1 = p.a0 + p.sweep * (q + 1) / pieces, sA = p.s + p.len * q / pieces, sB = p.s + p.len * (q + 1) / pieces, h = half((sA + sB) / 2), reach = h + VEC_REACH;
          const ax = p.cx + Math.cos(a0) * r - x0, az = p.cz + Math.sin(a0) * r - z0, bx = p.cx + Math.cos(a1) * r - x0, bz = p.cz + Math.sin(a1) * r - z0, cx = p.cx - x0, cz = p.cz - z0;
          const mx = p.cx + Math.cos((a0 + a1) / 2) * r - x0, mz = p.cz + Math.sin((a0 + a1) / 2) * r - z0;
          const minX = Math.min(ax, bx, mx), maxX = Math.max(ax, bx, mx), minZ = Math.min(az, bz, mz), maxZ = Math.max(az, bz, mz);
          if (maxX + reach < -margin || minX - reach > size + margin || maxZ + reach < -margin || minZ - reach > size + margin) continue;
          // Nearly straight: a straight (its sagitta under a centimetre).
          const chord = Math.hypot(bx - ax, bz - az), sag = chord * chord / (8 * r);
          const qf = f & ~((q > 0 ? PrimFlag.SquareStart : 0) | (q < pieces - 1 ? PrimFlag.SquareEnd : 0));
          if (sag < .01) {
            const ex = bx - ax, ez = bz - az, l2 = ex * ex + ez * ez || 1;
            const near = (x: number, z: number) => { const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / l2)); return Math.hypot(ax + ex * t - x, az + ez * t - z); };
            pack.add({ type: PrimType.Straight, surface, flags: qf, ax, az, bx, bz, h0: h, h1: h, u0: u ? u.phase + u.dir * sA : 0 }, minX - reach, minZ - reach, maxX + reach, maxZ + reach, near, reach, inside ? { surface, depth: h } : undefined);
            continue;
          }
          const span = Math.abs(a1 - a0);
          const near = (x: number, z: number) => {
            const rel = ((((Math.atan2(z - cz, x - cx) - a0) * sg) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
            if (rel <= span) return Math.abs(Math.hypot(x - cx, z - cz) - r);
            return Math.min(Math.hypot(x - ax, z - az), Math.hypot(x - bx, z - bz));
          };
          pack.add({ type: PrimType.Arc, surface, flags: qf, ax, az, bx, bz, h0: h, h1: h, k: sg / r, u0: u ? u.phase + u.dir * sA : 0 }, minX - reach, minZ - reach, maxX + reach, maxZ + reach, near, reach, inside ? { surface, depth: h } : undefined);
        }
      });
    };
    for (const line of this.lineGrid.query(win.minX, win.minZ, win.maxX, win.maxZ)) {
      if (line.bridge || line.rail || line.x.length < 2) continue;
      const st = this.stationsOf(line), len = st[st.length - 1];
      if (!line.unpaved && line.kind < RoadKind.Path && !isCycleway(line)) {
        // (Its sidewalk bands stay the masks': painted from the kerb, their edges are exact there.)
        // Painted cycle lanes and tracks, square at their ends and where they break; a lane's
        // white line along its inner side.
        const bands = this.laneBands(line);
        bands.forEach((band, side) => {
          if (!band) return;
          const mid = (band[0] + band[1]) / 2, inner = side ? band[1] : band[0], lane = !!line.cycle?.[side];
          for (const [a, b] of this.clearRuns(line, st, mid, (x, z) => this.onOtherStreet(line, x, z, true, LANE_MOUTH), win)) {
            stroke(line, a, b, mid, () => (band[1] - band[0]) / 2, Surface.CycleLane, PrimFlag.SquareStart | PrimFlag.SquareEnd);
            if (lane) stroke(line, a, b, inner, () => EDGE_LINE_HALF, Surface.Paint, PrimFlag.SquareStart | PrimFlag.SquareEnd);
          }
        });
        // Lane lines and edge lines (main streets): offsets right of the centre (`laneMarks`).
        if (dashed(line)) {
          const through0 = !!line.through?.[0], through1 = !!line.through?.[1], clear0 = through0 ? 0 : line.clear?.[0] ?? LINE_CLEAR_END, clear1 = through1 ? 0 : line.clear?.[1] ?? LINE_CLEAR_END;
          for (const mark of laneMarks(line)) {
            const edge = Math.abs(mark.offset) > line.width / 2 - .6, offset = -mark.offset;
            const phase = { phase: (line.phase ?? 0) + (mark.dashed ? DASH_EVERY / 2 : 0), dir: line.dir ?? 1 };
            for (const [a, b] of this.clearRuns(line, st, offset, (x, z) => this.onOtherStreet(line, x, z, edge, edge ? LANE_MOUTH : .3), win)) {
              const a1 = Math.max(a, clear0), b1 = Math.min(b, len - clear1);
              if (b1 > a1) stroke(line, a1, b1, offset, () => edge ? EDGE_LINE_HALF : LINE_HALF, Surface.Paint, PrimFlag.SquareStart | PrimFlag.SquareEnd | (mark.dashed ? PrimFlag.Dashed : 0), phase);
            }
          }
        }
        continue;
      }
      const surface = line.unpaved ? Surface.Unpaved : isCycleway(line) ? Surface.Cycleway : isFootpath(line) ? Surface.Footpath : Surface.Paving, half = pathHalf(line);
      let flags = surface === Surface.Cycleway || surface === Surface.Footpath ? PrimFlag.EdgeLines : 0;
      if(isFootpath(line))for(const [i,flag]of [[0,PrimFlag.SquareStart],[line.x.length-1,PrimFlag.SquareEnd]]){
        const hit=this.carriageways.nearest(line.x[i],line.z[i],4,this.probe);
        if(hit.tag===0&&hit.edge<4&&town(line.x[i],line.z[i])||this.sidewalkPaths.edge(line.x[i],line.z[i],1)<.5)flags|=flag;
      }
      if (surface === Surface.Unpaved || surface === Surface.Cycleway) { stroke(line, 0, len, 0, () => half, surface, flags); continue; }
      // A paved path's stretches along a street's sidewalk are that sidewalk (`roadMask`).
      let from = -1;
      for (let k = 1; k <= line.x.length; k++) {
        const twin = k < line.x.length && this.sidewalkTwin(line, k, town);
        if (k < line.x.length && !twin) { if (from < 0) from = k - 1; continue; }
        if (from >= 0) { stroke(line, st[from], st[k - 1], 0, () => half, surface, flags|(from>0?PrimFlag.SquareStart:0)|(k<line.x.length?PrimFlag.SquareEnd:0)); from = -1; }
      }
    }
    // Junctions: the asphalt of every kerb return, and islands too small to keep.
    const net = this.streetNetwork(cx, cz, size, town);
    for(const poly of net.surfaces)addVectorPolygon(pack,poly.map((v,i)=>v-(i%2?z0:x0)),Surface.Carriageway,VEC_REACH);
    // Use the kerbs' actual outline. An ideal circle sector assumes straight arms;
    // curved approaches leave triangular grass seams between that sector and the road.
    // `returns` also contains the rejected islands added while emitting the network.
    // Filled islands join asphalt on every edge. Antialiasing their former
    // boundary as an exposed edge left thin green outlines through the junction.
    for (const q of net.returns) addVectorPolygon(pack, q.map((v, i) => v - (i % 2 ? z0 : x0)), Surface.Carriageway, VEC_REACH, net.joins?.includes(q)||net.fills?.includes(q) ? "all" : true);
    return { ...pack.pack(), count: pack.count };
  }

  /** A line's alignment: its drawn one, or straights between its vertices (a bridge drawn on the ground). */
  private alignmentOf(line: PreparedLine): Prim[] {
    if (line.align) return line.align;
    const out: Prim[] = [];
    for (let i = 1, s = 0; i < line.x.length; i++) { const len = Math.hypot(line.x[i] - line.x[i - 1], line.z[i] - line.z[i - 1]); if (len > 1e-6) out.push({ arc: false, ax: line.x[i - 1], az: line.z[i - 1], bx: line.x[i], bz: line.z[i], s, len }); s += len; }
    return (line.align = out);
  }
  /** Arc length at each vertex along the line (its alignment's). */
  private stationsOf(line: PreparedLine): Float32Array {
    if (line.at) return line.at;
    const st = new Float32Array(line.x.length);
    for (let i = 1; i < line.x.length; i++) st[i] = st[i - 1] + Math.hypot(line.x[i] - line.x[i - 1], line.z[i] - line.z[i - 1]);
    return (line.at = st);
  }
  /** Stretches (arc length) of a line where a point `offset` left of it is not blocked, sampled
   *  every LANE_PROBE metres, each boundary found by halving. */
  private clearRuns(line: PreparedLine, st: ArrayLike<number>, offset: number, blocked: (x: number, z: number) => boolean, win?: { minX: number; minZ: number; maxX: number; maxZ: number }): [number, number][] {
    const n = line.x.length, total = st[n - 1], out: [number, number][] = [];
    // Only the stretch within the window is looked at (the rest is drawn by other chunks).
    let lo = 0, hi = total;
    if (win) {
      let first = -1, last = -1;
      for (let i = 0; i < n; i++) if (line.x[i] > win.minX && line.x[i] < win.maxX && line.z[i] > win.minZ && line.z[i] < win.maxZ) { if (first < 0) first = i; last = i; }
      if (first < 0) return [];
      lo = st[Math.max(0, first - 1)]; hi = st[Math.min(n - 1, last + 1)];
    }
    let seg = 1;
    const at = (s: number) => {
      if (st[seg - 1] > s) seg = 1;
      while (seg < n - 1 && st[seg] < s) seg++;
      const l = st[seg] - st[seg - 1] || 1, t = Math.max(0, Math.min(1, (s - st[seg - 1]) / l)), dx = line.x[seg] - line.x[seg - 1], dz = line.z[seg] - line.z[seg - 1], dl = Math.hypot(dx, dz) || 1;
      return blocked(line.x[seg - 1] + dx * t + dz / dl * offset, line.z[seg - 1] + dz * t - dx / dl * offset);
    };
    const edge = (free: number, hit: number) => { for (let k = 0; k < 6; k++) { const m = (free + hit) / 2; if (at(m)) hit = m; else free = m; } return (free + hit) / 2; };
    const span = hi - lo, steps = Math.max(1, Math.ceil(span / LANE_PROBE)), sAt = (k: number) => lo + span * k / steps;
    let prev = at(lo), from = lo > 0 && !prev ? 0 : lo;
    for (let k = 1; k <= steps; k++) {
      const s = sAt(k), now = at(s);
      if (now && !prev) out.push([from, edge(sAt(k - 1), s)]);
      if (!now && prev) from = edge(s, sAt(k - 1));
      prev = now;
    }
    if (!prev) out.push([from, hi < total ? total : hi]);
    return out;
  }
  /** On another street's carriageway than this one's (its chain's pieces are itself): with `all`
   *  any, else only one of the same class or higher (a side street leaves the centre line running). */
  private onOtherStreet(line: PreparedLine, x: number, z: number, all: boolean, grow = .3): boolean {
    // Any street will do, so the cells are read as they come (a street in two cells is tried twice).
    let found = false;
    this.lineGrid.each(x - 1, z - 1, x + 1, z + 1, o => {
      if (found || o === line || o.bridge || o.rail || o.kind >= RoadKind.Path || (o.chain === line.chain && o.kind === line.kind) || !(all || o.kind <= line.kind)) return;
      const reach = this.widestHalf(o) + grow;
      if (outsideBox(o.box, x, z, reach + BOX_SLACK)) return;
      for (let i = 1; i < o.x.length; i++) {
        if (farFromSegment(o, i, x, z, reach)) continue;
        const ax = o.x[i - 1], az = o.z[i - 1], dx = o.x[i] - ax, dz = o.z[i] - az, l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
        if (Math.hypot(ax + dx * t - x, az + dz * t - z) <= reach) { found = true; return; }
      }
    });
    return found;
  }
  /** A street's widest half width (its mapped sections', else half its width), kept per street. */
  private readonly widest = new WeakMap<PreparedLine, number>();
  private widestHalf(o: PreparedLine): number {
    let w = this.widest.get(o);
    if (w === undefined) { w = o.half ? Math.max(...o.half) : o.width / 2; this.widest.set(o, w); }
    return w;
  }

  /** A street's painted cycle lanes and tracks (`cycle`, `track`, `edge`: the same along a line) as
   *  offsets from its centre line, left positive: [left, right], null for none. */
  private laneBands(line: StreetLine): ([number, number] | null)[] {
    const half = line.width / 2;
    return [0, 1].map(k => {
      const lane = line.cycle?.[k] ?? 0, track = line.track?.[k] ?? 0, parking = (line.edge?.[k] ?? 0) - lane;
      // A painted lane runs between the traffic lanes and any parking; a track from the kerb out.
      const band: [number, number] | null = lane ? [half - parking - lane, half - parking] : track ? [half, half + track] : null;
      return band && (k ? [-band[1], -band[0]] as [number, number] : band);
    });
  }

  /**
   * A street's lanes and tracks as `paintStrip` takes them. Where the street runs on into the next
   * piece of its chain with the same lanes, the line takes that piece's first segment along (the
   * joint is a bend like any other: the lane runs round it); elsewhere a lane ends square at the
   * line's end. It breaks, square, wherever it runs over another street's carriageway (a junction,
   * a side street's mouth: as its edge line, see `paintLine`). Null when none of it is near the chunk.
   */
  private laneStrip(line: PreparedLine, x0: number, z0: number, size: number): { x: number[]; z: number[]; bands: [number, number][]; cut: (band: number, s: number) => number } | null {
    const own = this.laneBands(line), bands = own.filter((b): b is [number, number] => !!b);
    if (!bands.length) return null;
    const n = line.x.length, xs = Array.from(line.x), zs = Array.from(line.z), same = (a: [number, number] | null, b: [number, number] | null) => !a === !b && (!a || (Math.abs(a[0] - b![0]) < .05 && Math.abs(a[1] - b![1]) < .05));
    for (const end of [0, 1] as const) {
      const other = line.link?.[end];
      if (!other || other.x.length < 2) continue;
      const i = end ? n - 1 : 0, m = other.x.length, atStart = Math.hypot(other.x[0] - line.x[i], other.z[0] - line.z[i]) <= Math.hypot(other.x[m - 1] - line.x[i], other.z[m - 1] - line.z[i]);
      // Run the same way (this line's end into the other's start, or its start from the other's end): the same sides.
      const theirs = this.laneBands(other), flip = (end === 1) !== atStart, mine = flip ? [theirs[1] && [-theirs[1][1], -theirs[1][0]] as [number, number], theirs[0] && [-theirs[0][1], -theirs[0][0]] as [number, number]] : theirs;
      if (!same(own[0], mine[0]) || !same(own[1], mine[1])) continue;
      const j = atStart ? 1 : m - 2;
      if (end) { xs.push(other.x[j]); zs.push(other.z[j]); } else { xs.unshift(other.x[j]); zs.unshift(other.z[j]); }
    }
    const st = [0];
    for (let i = 1; i < xs.length; i++) st.push(st[i - 1] + Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]));
    const total = st[st.length - 1], reach = Math.max(...bands.map(b => Math.max(Math.abs(b[0]), Math.abs(b[1])))) + MASK_RANGE + 2;
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < xs.length; i++) { minX = Math.min(minX, xs[i]); maxX = Math.max(maxX, xs[i]); minZ = Math.min(minZ, zs[i]); maxZ = Math.max(maxZ, zs[i]); }
    if (maxX < x0 - reach || minX > x0 + size + reach || maxZ < z0 - reach || minZ > z0 + size + reach) return null;
    // Other streets' carriageways it could run over (the pieces of its own chain are itself).
    const others = this.lineGrid.query(Math.max(minX, x0) - reach, Math.max(minZ, z0) - reach, Math.min(maxX, x0 + size) + reach, Math.min(maxZ, z0 + size) + reach)
      .filter(o => o !== line && !o.bridge && !o.rail && o.kind < RoadKind.Path && !(o.chain === line.chain && o.kind === line.kind));
    const onOther = (x: number, z: number) => others.some(o => {
      const r = o.width / 2 + .3;
      if (outsideBox(o.box, x, z, r + BOX_SLACK)) return false;
      for (let i = 1; i < o.x.length; i++) {
        if (farFromSegment(o, i, x, z, r)) continue;
        const ax = o.x[i - 1], az = o.z[i - 1], dx = o.x[i] - ax, dz = o.z[i] - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
        if (Math.hypot(ax + dx * t - x, az + dz * t - z) <= r) return true;
      }
      return false;
    });
    let seg = 1;
    const at = (s: number, offset: number) => {
      if (st[seg - 1] > s) seg = 1;
      while (seg < xs.length - 1 && st[seg] < s) seg++;
      const l = st[seg] - st[seg - 1] || 1, t = Math.max(0, Math.min(1, (s - st[seg - 1]) / l)), dx = (xs[seg] - xs[seg - 1]) / l, dz = (zs[seg] - zs[seg - 1]) / l;
      return [xs[seg - 1] + (xs[seg] - xs[seg - 1]) * t + dz * offset, zs[seg - 1] + (zs[seg] - zs[seg - 1]) * t - dx * offset];
    };
    const near = (p: number[]) => p[0] > x0 - reach && p[0] < x0 + size + reach && p[1] > z0 - reach && p[1] < z0 + size + reach;
    // Per band, the stretches (stations) over another carriageway, sampled along its middle every
    // LANE_PROBE metres and each boundary found by halving.
    const blocked = bands.map(b => {
      const mid = (b[0] + b[1]) / 2, out: [number, number][] = [], steps = Math.max(1, Math.ceil(total / LANE_PROBE));
      const test = (s: number) => { const p = at(s, mid); return near(p) && onOther(p[0], p[1]); };
      const edge = (inside: number, outside: number) => { for (let k = 0; k < 6; k++) { const h = (inside + outside) / 2; if (test(h)) inside = h; else outside = h; } return (inside + outside) / 2; };
      seg = 1;
      let prev = test(0), from = prev ? -Infinity : 0;
      for (let k = 1; k <= steps; k++) {
        const s = total * k / steps, now = test(s);
        if (now && !prev) { from = edge(s, total * (k - 1) / steps); seg = 1; }
        if (!now && prev) { out.push([from, edge(total * (k - 1) / steps, s)]); seg = 1; }
        prev = now;
      }
      if (prev) out.push([from, Infinity]);
      return out;
    });
    const cut = (band: number, s: number) => {
      let c = Math.max(-s, s - total);
      for (const [a, b] of blocked[band]) c = Math.max(c, Math.min(s - a, b - s));
      return c;
    };
    return { x: xs, z: zs, bands, cut };
  }

  /** Per-chunk meshes. `height` is the final terrain surface (with the ridden road fitted in). */
  meshes(cx: number, cz: number, size: number, height: (x: number, z: number) => number, gradient: (x: number, z: number) => [number, number, number], nearRide: (x: number, z: number, margin: number) => boolean, street?: StreetContext): Omit<ChunkWorldLayers, "texture" | "textureSize" | "roadMask" | "streamMask" | "lineMask" | "vectors"> {
    const x0 = cx * size, z0 = cz * size, x1 = x0 + size, z1 = z0 + size;
    const inChunk = (x: number, z: number) => x >= x0 && x < x1 && z >= z0 && z < z1;
    const roads = new MeshBuilder(), markings = new MeshBuilder(), structures = new MeshBuilder(), water = new MeshBuilder(), buildings = new MeshBuilder(true), sidewalks = new MeshBuilder(true), details = new MeshBuilder(true);
    const fortNear = new MeshBuilder(), fortFar = new MeshBuilder();
    this.tunnels?.build(structures,inChunk,height);

    // Quays first: a landing stage leaving the promenade starts at their wall.
    this.riverside.begin(x0, z0, x1, z1, height, street, nearRide);
    // Bridge decks and rails are meshes; streets and paths on the ground are painted into it
    // (`roadMask`), their lines drawn by the ground shader (`vectorRoads`).
    // (A ridden bridge is the ride's own: Bridge.tsx draws it.)
    for (const line of this.lineGrid.query(x0 - 20, z0 - 20, x1 + 20, z1 + 20)) {
      if (line.ride && line.bridge) continue;
      if (line.bridge) this.seamDeck(line, height);
      if (line.bridge || line.rail) this.ribbon(line, inChunk, height, gradient, roads, structures, nearRide);
      // Red cycle lanes: a white bicycle every 50 m (off streets they cross, walls, water). The
      // lines on the ground (lane lines, centre dashes, edge lines, a cycle lane's inner line, a
      // path's edges) are the ground shader's (`vectorRoads`).
      else if (isCycleway(line)) cycleSymbols(line.x, line.z, inChunk, (x, z) => this.carriagewayEdge(x, z, 4) >= 1.5 && !this.inBuilding(x, z) && this.waterLevelAt(x, z) === undefined, height, LINE_PAINT, markings);
      if (street) this.crossings(line, inChunk, height, markings, street);
    }
    // Kerbs and raised sidewalks near the ride (see streetNetwork.ts).
    if (street) this.networkMeshes(cx, cz, size, street, height, gradient, nearRide, inChunk, sidewalks);
    if (street) this.medians(x0, z0, x1, z1, height, details, street);
    if (street) this.riverside.quayWalls(x0, z0, x1, z1, height, details, sidewalks, street, nearRide);
    this.riverside.pierDecks(x0, z0, x1, z1, height, structures);
    // Fortifications (`fortress.ts`): walls on their mapped lines, near and far; parts mapped
    // without a building of the tiles.
    this.forts.build(x0, z0, x1, z1, height, fortNear, fortFar, buildings, details, nearRide);
    // Streams are painted into the ground (`streamMask`), in their carved beds.
    // Water bodies: a world-anchored lattice of triangles WATER_FACET across (low-poly water: the
    // shader moves its vertices and shades each facet flat). A triangle is kept when any corner
    // is in the water; its outside corners stay still and sink under the bank.
    for (const i of this.waterGrid.query(x0, z0, x1, z1)) this.waterLattice(i, x0, z0, x1, z1, water, height);
    // Buildings owned by this chunk (by footprint centre).
    const passages=this.passages;
    for (const b of this.buildingGrid.query(x0, z0, x1, z1)) {
      const box = ringBox([b.ring]);
      if (!inChunk((box.minX + box.maxX) / 2, (box.minZ + box.maxZ) / 2)) continue;
      const openings=passages.forBuilding(b,height),from=buildings.i.length,detailFrom=details.i.length;
      // Mapped places of worship: a church fitted to the footprint (`landmarks.ts`).
      // Mapped fortification parts (towers, clock towers, wall blocks) and the buildings inside a
      // fortress in its stone (`fortress.ts`).
      const landmark=b.worship&&buildChurch(this,b,height,buildings,details,nearRide)||b.fort&&this.forts.part(b,height,buildings,details);
      if(!landmark)this.building(this.forts.styled(b), height, buildings, details);
      passages.cut(buildings,from,openings);passages.cut(details,detailFrom,openings);passages.lining(structures,b,openings);
      // The tallest tower of a district: an antenna mast cluster on its crown (`landmarks.ts`).
      if(!landmark)towerMasts(this, b, height, details);
    }
    return { roads: roads.build(), markings: markings.build(), sidewalks: sidewalks.build(), buildingDetails: details.build(), structures: structures.build(), water: water.build(), buildings: buildings.build(), forts: fortNear.build(), fortsFar: fortFar.build() };
  }

  private waterLattice(index: number, x0: number, z0: number, x1: number, z1: number, out: MeshBuilder, height?: (x: number, z: number) => number) {
    const w = this.world.water[index], level = w.level ?? 0, box = ringBox(w.rings), S = WATER_FACET, H = S * Math.sqrt(3) / 2;
    const bx0 = Math.max(x0, box.minX) - S, bx1 = Math.min(x1, box.maxX) + S, bz0 = Math.max(z0, box.minZ) - S, bz1 = Math.min(z1, box.maxZ) + S;
    if (bx0 >= bx1 || bz0 >= bz1) return;
    const j0 = Math.floor(bz0 / H), j1 = Math.ceil(bz1 / H), ids = new Map<number, number>(), wet = new Map<number, boolean>();
    const key = (i: number, j: number) => i * 1048576 + j;
    const pos = (i: number, j: number) => [(i + j * .5) * S, j * H] as const;
    // Inside test by scanline: each lattice row's x-intervals inside the water body (even-odd over
    // its rings), computed once per row.
    const rowSpans = new Map<number, number[]>();
    const spans = (j: number) => {
      let list = rowSpans.get(j);
      if (list) return list;
      const z = j * H, xs: number[] = [];
      for (const ring of w.rings) for (let a = 0, m = ring.length / 2, b = m - 1; a < m; b = a++) {
        const za = ring[a * 2 + 1], zb = ring[b * 2 + 1];
        if ((za > z) !== (zb > z)) xs.push(ring[a * 2] + (ring[b * 2] - ring[a * 2]) * (z - za) / (zb - za));
      }
      list = xs.sort((p, q) => p - q); rowSpans.set(j, list); return list;
    };
    const isWet = (i: number, j: number) => {
      const k = key(i, j); let v = wet.get(k);
      if (v === undefined) { const [x] = pos(i, j), xs = spans(j); let n = 0; while (n < xs.length && xs[n] <= x) n++; v = n % 2 === 1; wet.set(k, v); }
      return v;
    };
    const vertex = (i: number, j: number) => {
      const k = key(i, j); let id = ids.get(k);
      // An outside corner sinks under the bank; where the ground there is lower still (a shore the
      // water level could not settle to), under that ground: the water never overhangs it.
      if (id === undefined) { const [x, z] = pos(i, j), inside = isWet(i, j), g = inside || !height ? Infinity : height(x, z); id = out.vertex(x, inside ? level : Math.min(level - .6, Number.isFinite(g) ? g - .3 : Infinity), z, 0, 1, 0, inside ? 1 : 0, 1, 1); ids.set(k, id); }
      return id;
    };
    for (let j = j0; j < j1; j++) {
      const i0 = Math.floor(bx0 / S - j * .5) - 1, i1 = Math.ceil(bx1 / S - j * .5) + 1;
      for (let i = i0; i < i1; i++) for (const tri of [[[i, j], [i + 1, j], [i, j + 1]], [[i + 1, j], [i + 1, j + 1], [i, j + 1]]] as [number, number][][]) {
        // Owned by the chunk holding the triangle's centroid; kept when any corner is wet.
        const cx = tri.reduce((a, [ti, tj]) => a + pos(ti, tj)[0], 0) / 3, cz = tri.reduce((a, [ti, tj]) => a + pos(ti, tj)[1], 0) / 3;
        if (cx < x0 || cx >= x1 || cz < z0 || cz >= z1) continue;
        if (!tri.some(([ti, tj]) => isWet(ti, tj))) continue;
        const [a, b, c] = tri.map(([ti, tj]) => vertex(ti, tj));
        out.tri(a, c, b);
      }
    }
  }

  /** Distance outside the paved ground painted into the terrain (negative on it), within `reach`:
   *  street carriageways, their sidewalk bands where `town`, and paths, tracks and cycle lanes at
   *  their painted widths (as `roadMask` and `streamMask` paint them), so a surface built beside
   *  the paint (the quay promenade) meets it edge to edge. */
  pavedEdge(x: number, z: number, reach = 8, town?: (x: number, z: number) => boolean): number {
    const edge = (grid: SegmentGrid) => { const hit = grid.nearest(x, z, reach, this.probe); return hit.tag === 0 ? hit.edge : Infinity; };
    return Math.min(edge(this.paths), edge(this.carriageways), town?.(x, z) ? edge(this.walks) : Infinity);
  }

  /** Distance outside the nearest street carriageway (negative on one), within `reach`. */
  carriagewayEdge(x: number, z: number, reach = 8): number { return this.carriageways.edge(x, z, reach); }

  /**
   * Where a town street's sidewalk runs, sample by sample on one side: inner (kerb) and outer
   * points, or null where there is none (out of town, across another street, over water, onto
   * another street's carriageway). Narrowed where a building stands closer than the full width.
   */
  private sidewalkPath(line: StreetLine, side: number, sx: Float32Array, sz: Float32Array, street: StreetContext): (SidewalkPoint | null)[] {
    // One chunk's street work asks for the same path several times (sidewalks, crossings, trees).
    let byLine = this.pathCache.get(street);
    if (!byLine) { byLine = new WeakMap(); this.pathCache.set(street, byLine); }
    let sides = byLine.get(line);
    if (!sides) { sides = {}; byLine.set(line, sides); }
    return sides[side] ??= this.computeSidewalkPath(line, side, sx, sz, street);
  }

  private computeSidewalkPath(line: StreetLine, side: number, sx: Float32Array, sz: Float32Array, street: StreetContext): (SidewalkPoint | null)[] {
    const classWidth = SIDEWALK_WIDTH[line.kind as RoadKind] ?? 0, out: (SidewalkPoint | null)[] = [], b = street.bounds, n = line.x.length;
    if (!classWidth && !line.sec) return Array(n).fill(null);
    for (let i = 0; i < n; i++) {
      const cx = line.x[i], cz = line.z[i];
      // Only the chunk's own stretch (and a margin) is ever drawn: skip the rest of a long street.
      if (b && (cx < b.minX - PATH_MARGIN || cx > b.maxX + PATH_MARGIN || cz < b.minZ - PATH_MARGIN || cz > b.maxZ + PATH_MARGIN)) { out.push(null); continue; }
      // The mapped layout where it has a word on this side (a sidewalk beyond a verge: the path runs
      // from the kerb over the verge to the sidewalk's back), else the class rule in town.
      const sec = line.sec?.[Math.min(i, n - 2)];
      const mapped = mappedWalk(sec, side), town = street.town(cx, cz);
      const band = mapped ? (mapped[1] > mapped[0] ? mapped : null) : town && classWidth ? [0, classWidth] : null;
      if (!band) { out.push(null); continue; }
      const inner = line.width / 2;
      const nx = sx[i] * side, nz = sz[i] * side, at = (d: number) => [cx + nx * d, cz + nz * d] as const, full = band[1], verge = band[0];
      let w = full;
      // A wall closer than the full width: the sidewalk runs up to it (down to SIDEWALK_MIN).
      while (w > verge + SIDEWALK_MIN && this.inBuilding(...at(inner + w - .1))) w -= .25;
      // A cycle track along the street: the sidewalk stops at it (as the raised band does).
      const unit = Math.hypot(nx, nz) || 1, track = this.rayCycleTrack(...at(inner + verge), nx / unit, nz / unit, (w - verge) * unit + .1) / unit;
      if (track < w - verge) w = verge + track;
      const [ax, az] = at(inner), [mx, mz] = at(inner + (verge + w) / 2), [kx, kz] = at(inner + verge + .3), [bx, bz] = at(inner + w);
      const clear = w >= verge + SIDEWALK_MIN && !this.inBuilding(...at(inner + w - .1)) && this.carriagewayEdge(kx, kz, 4) > .2 && this.carriagewayEdge(mx, mz, 4) > .2 && !this.inBuilding(mx, mz)
        && this.waterLevelAt(mx, mz) === undefined;
      out.push(clear ? { ax, az, bx, bz, w, f: full, v: verge } : null);
    }
    return out;
  }

  /**
   * Zebra crossings. With the street layout, only where the map has a marked crossing, on main
   * streets (tertiary and up): bars CROSSING_BAR wide every CROSSING_PITCH across the carriageway,
   * clear of both kerbs, CROSSING_LENGTH long (longer on secondary and up), none over another
   * carriageway (a junction's interior); at signals a stop line STOP_GAP before it on each
   * approach lane. Without the layout, on town streets at junctions where both sidewalks first
   * reach the junction. The ridden street's as every other's.
   */
  private crossings(line: PreparedLine, inChunk: (x: number, z: number) => boolean, height: (x: number, z: number) => number, out: MeshBuilder, street: StreetContext) {
    if (this.world.crossings) {
      if (line.kind > RoadKind.Tertiary) return;
      const half = line.width / 2, length = line.kind <= RoadKind.Secondary ? CROSSING_LENGTH_MAIN : CROSSING_LENGTH;
      for (const c of this.mappedCrossingSites(line)) {
        if (!inChunk(c.x, c.z)) continue;
        const vx = -c.uz, vz = c.ux, span = 2 * half - 2 * CROSSING_KERB_CLEAR, bars = Math.max(1, Math.floor((span + CROSSING_PITCH - CROSSING_BAR) / CROSSING_PITCH)), first = -((bars - 1) * CROSSING_PITCH) / 2;
        const patch = (a0: number, a1: number, b0: number, b1: number) => {
          const ids = [[a0, b0], [a1, b0], [a1, b1], [a0, b1]].map(([a, b]) => { const x = c.x + c.ux * a + vx * b, z = c.z + c.uz * a + vz * b; return out.vertex(x, height(x, z) + .03, z, 0, 1, 0, ...LINE_PAINT); });
          orientedQuad(out, ids[0], ids[1], ids[2], ids[3], [0, 1, 0]);
        };
        // Whole or not at all: a zebra reaching into a junction is left out.
        let whole = true;
        for (let k = 0; k < bars && whole; k++) for (const a of [-length / 2, 0, length / 2]) {
          const b = first + k * CROSSING_PITCH, x = c.x + c.ux * a + vx * b, z = c.z + c.uz * a + vz * b;
          if (this.crossStreetAt(x, z, line, c.ux, c.uz)) whole = false;
        }
        if (!whole) continue;
        for (let k = 0; k < bars; k++) { const b = first + k * CROSSING_PITCH; patch(-length / 2, length / 2, b - CROSSING_BAR / 2, b + CROSSING_BAR / 2); }
        // Signals: a stop line across each approach lane (traffic keeps right), before the crossing.
        if (c.kind === 2 && dashed(line)) for (const dir of [1, -1]) {
          const a = -dir * (length / 2 + STOP_GAP), x = c.x + c.ux * a + vx * half / 2 * dir, z = c.z + c.uz * a + vz * half / 2 * dir;
          if (this.crossStreetAt(x, z, line, c.ux, c.uz)) continue;
          const b0 = dir > 0 ? .12 : -(half - .3), b1 = dir > 0 ? half - .3 : -.12;
          patch(Math.min(a, a - dir * STOP_LINE), Math.max(a, a - dir * STOP_LINE), b0, b1);
        }
      }
      return;
    }
    for (const { x: cx, z: cz, ux, uz } of this.crossingSites(line, street)) {
      if (!inChunk(cx, cz)) continue;
      const vx = -uz, vz = ux, half = line.width / 2 - .3;
      for (let k = -half + .25; k + .25 <= half; k += 1) {
        const px = cx + vx * k, pz = cz + vz * k, y = height(px, pz) + .03;
        const corners = [[-1.5, -.25], [1.5, -.25], [1.5, .25], [-1.5, .25]].map(([a, b]) => out.vertex(px + ux * a + vx * b, y, pz + uz * a + vz * b, 0, 1, 0, ...LINE_PAINT));
        orientedQuad(out, corners[0], corners[1], corners[2], corners[3], [0, 1, 0]);
      }
    }
  }

  /**
   * Where a town street's zebra crossings lie: at each end that meets another street, across the
   * carriageway 1.8 m toward the junction from where both sidewalks start. Centre, and the unit
   * vector along the street toward the junction.
   */
  crossingSites(line: StreetLine, street: StreetContext): { x: number; z: number; ux: number; uz: number }[] {
    // With the street layout, the mapped crossings on main streets (tertiary and up) only.
    if (this.world.crossings) return line.kind > RoadKind.Tertiary ? [] : this.mappedCrossingSites(line);
    if (line.bridge || line.rail || line.unpaved || !SIDEWALK_WIDTH[line.kind as RoadKind] || line.x.length < 4) return [];
    const { sx, sz } = sideVectors(line), left = this.sidewalkPath(line, 1, sx, sz, street), right = this.sidewalkPath(line, -1, sx, sz, street), n = line.x.length, out: { x: number; z: number; ux: number; uz: number }[] = [];
    for (const end of [0, n - 1]) {
      const dir = end === 0 ? 1 : -1;
      // A junction with another street (not a dead end, nor just the next piece of the same road).
      if (!this.junctionAt(line, line.x[end], line.z[end])) continue;
      let i = end;
      while (i >= 0 && i < n && !(left[i] && right[i]) && Math.abs(i - end) < 12) i += dir;
      if (i < 0 || i >= n || !(left[i] && right[i]) || Math.abs(i - end) >= 12) continue;
      // Centre of the crossing: 1.8 m back toward the junction from where the sidewalks start.
      const tx = line.x[i - dir] - line.x[i], tz = line.z[i - dir] - line.z[i], tl = Math.hypot(tx, tz) || 1;
      const cx = line.x[i] + tx / tl * 1.8, cz = line.z[i] + tz / tl * 1.8;
      out.push({ x: cx, z: cz, ux: tx / tl, uz: tz / tl });
    }
    return out;
  }

  /** Mapped crossings on a street (from `RouteWorld.crossings`): centre on the street's line and
   *  unit vector along it; none on bridges. */
  mappedCrossingSites(line: Readonly<PreparedLine>): { x: number; z: number; ux: number; uz: number; kind: number }[] {
    if (line.bridge || line.rail || line.unpaved) return [];
    return this.mappedCrossings.get(line as PreparedLine) ?? [];
  }

  /** Another street (a carriageway, not this line) meets (x, z), and it is not simply this
   *  street continuing (same class, same direction). */
  private junctionAt(line: StreetLine, x: number, z: number): boolean {
    let count = 0, crossing = false;
    for (const other of this.lineGrid.query(x - 2, z - 2, x + 2, z + 2)) {
      if (other === line || other.bridge || other.rail || other.kind >= RoadKind.Path) continue;
      for (let i = 1; i < other.x.length; i++) {
        const ax = other.x[i - 1], az = other.z[i - 1], dx = other.x[i] - ax, dz = other.z[i] - az, l2 = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
        if (Math.hypot(ax + dx * t - x, az + dz * t - z) > other.width / 2 + .5) continue;
        count++;
        // Through-roads meet at an interior point; a lone continuation joins end to end in line.
        if (t > .02 && t < .98 || other.kind !== line.kind) crossing = true;
        break;
      }
    }
    return crossing || count >= 2;
  }

  /**
   * Boulevard medians: in town, where a main street runs beside another carriageway (the other
   * half of a dual carriageway) with 2.5–12 m of ground between them, the strip gets a clipped
   * box hedge along its middle, broken every MEDIAN_BREAK metres. Each median is planted once
   * (from the lower-indexed street).
   */
  private medians(x0: number, z0: number, x1: number, z1: number, height: (x: number, z: number) => number, out: MeshBuilder, street: StreetContext) {
    for (const line of this.lineGrid.query(x0, z0, x1, z1)) {
      if (line.bridge || line.rail || line.unpaved || line.kind > RoadKind.Secondary || line.x.length < 2) continue;
      const index = this.lines.indexOf(line), half = line.width / 2, { sx, sz } = sideVectors(line);
      for (const side of [1, -1]) {
        // Hedge points in continuous strips; a strip shorter than MEDIAN_RUN is a traffic island
        // at a junction mouth, which stays paved as real islands are.
        type Point = { x: number; z: number; y: number; w: number; s: number };
        const strips: Point[][] = [];
        let strip: Point[] = [], run = 0;
        const close = () => { if (strip.length > 1 && strip[strip.length - 1].s - strip[0].s >= MEDIAN_RUN) strips.push(strip); strip = []; };
        for (let i = 0; i < line.x.length; i++) {
          const step = i ? Math.hypot(line.x[i] - line.x[i - 1], line.z[i] - line.z[i - 1]) : 0;
          run += step;
          const cx = line.x[i], cz = line.z[i], l = Math.hypot(sx[i], sz[i]) || 1, ux = sx[i] / l * side, uz = sz[i] / l * side;
          // Only the chunk's stretch matters: a strip reaching in from further than MEDIAN_REACH is
          // long enough whatever lies beyond, so it is cut there. Out of town there is no median.
          if (cx < x0 - MEDIAN_REACH || cx > x1 + MEDIAN_REACH || cz < z0 - MEDIAN_REACH || cz > z1 + MEDIAN_REACH || !street.town(cx, cz)) { close(); continue; }
          // Walk out from the kerb until the next carriageway begins.
          let gap = -1, owner = -1;
          for (let d = half + .5; d <= half + MEDIAN_MAX + .5; d += .5) {
            const px = cx + ux * d, pz = cz + uz * d;
            if (this.carriagewayEdge(px, pz, 2) < 0) { gap = d - half; owner = this.lineAt(px, pz, line); break; }
            if (this.inBuilding(px, pz) || this.waterLevelAt(px, pz) !== undefined) break;
          }
          if (!(gap >= MEDIAN_MIN && owner > index)) { close(); continue; }
          const d = half + gap / 2, x = cx + ux * d, z = cz + uz * d;
          // (Its height is asked only where a hedge is drawn: off the chunk it is costly.)
          strip.push({ x, z, y: NaN, w: Math.min(1.4, gap - 1.2), s: run });
        }
        close();
        // Each strip: hedge segments, broken for a walk-through every MEDIAN_BREAK metres.
        for (const points of strips) for (let k = 1; k < points.length; k++) {
          const a = points[k - 1], b = points[k], mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
          if (Math.floor(a.s / MEDIAN_BREAK) !== Math.floor((b.s + 3) / MEDIAN_BREAK) || !(mx >= x0 && mx < x1 && mz >= z0 && mz < z1)) continue;
          if (Number.isNaN(a.y)) a.y = height(a.x, a.z);
          if (Number.isNaN(b.y)) b.y = height(b.x, b.z);
          addHedge(out, a.x, a.z, a.y, b.x, b.z, b.y, MEDIAN_HEDGE, Math.min(a.w, b.w) / 2, Math.round(mx * 3) ^ Math.round(mz * 5));
        }
      }
    }
  }

  /** Whether (x, z) lies on another street crossing this one (a junction's interior): a carriageway
   *  other than `not` running across (ux, uz), not the next piece of the same street. */
  private crossStreetAt(x: number, z: number, not: PreparedLine, ux: number, uz: number): boolean {
    for (const other of this.lineGrid.query(x - 1, z - 1, x + 1, z + 1)) {
      if (other === not || other.bridge || other.rail || other.kind >= RoadKind.Path) continue;
      const reach = other.width / 2 + .3 + 1e-6;
      if (outsideBox(other.box, x, z, reach + BOX_SLACK)) continue;
      for (let i = 1; i < other.x.length; i++) {
        if (farFromSegment(other, i, x, z, reach)) continue;
        const ax = other.x[i - 1], az = other.z[i - 1], dx = other.x[i] - ax, dz = other.z[i] - az, l2 = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
        if (Math.hypot(ax + dx * t - x, az + dz * t - z) <= other.width / 2 + .3 && Math.abs(dx * ux + dz * uz) < .8 * Math.sqrt(l2)) return true;
      }
    }
    return false;
  }

  /** Index of the street carriageway (other than `not`) at (x, z), or -1. */
  private lineAt(x: number, z: number, not: PreparedLine, candidates?: readonly PreparedLine[]): number {
    for (const other of candidates ?? this.lineGrid.query(x - 1, z - 1, x + 1, z + 1)) {
      if (other === not || other.bridge || other.rail || other.kind >= RoadKind.Path) continue;
      const reach = other.width / 2 + .3 + 1e-6;
      if (outsideBox(other.box, x, z, reach + BOX_SLACK)) continue;
      for (let i = 1; i < other.x.length; i++) {
        if (farFromSegment(other, i, x, z, reach)) continue;
        const ax = other.x[i - 1], az = other.z[i - 1], dx = other.x[i] - ax, dz = other.z[i] - az, l2 = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
        if (Math.hypot(ax + dx * t - x, az + dz * t - z) <= other.width / 2 + .3) return this.lineIndex.get(other) ?? -1;
      }
    }
    return -1;
  }

  /** The building a point stands in, if any. */
  buildingAt(x: number, z: number): WorldBuilding | null { return this.buildingGrid.find(x, z, b => insideFootprint(b, x, z)); }

  /**
   * Street trees for a chunk: along town streets whose sidewalk is wide enough, in the outer
   * part of the sidewalk, never at a junction corner, against a building, over water or in the
   * ride's lane.
   * Returns [x, z, yaw, scale] records.
   */
  streetTrees(cx: number, cz: number, size: number, street: StreetContext, nearRide?: (x: number, z: number, margin: number) => boolean): number[] {
    const x0 = cx * size, z0 = cz * size, x1 = x0 + size, z1 = z0 + size, out: number[] = [];
    for (const line of this.lineGrid.query(x0, z0, x1, z1)) {
      if (line.bridge || line.rail || line.unpaved || (SIDEWALK_WIDTH[line.kind as RoadKind] ?? 0) < TREE_SIDEWALK || line.x.length < 2) continue;
      const { sx, sz } = sideVectors(line), phase = hash(Math.round(line.x[0] * 5), Math.round(line.z[0] * 5)) * TREE_SPACING;
      for (const side of [1, -1]) {
        const path = this.sidewalkPath(line, side, sx, sz, street);
        for (let i = 1, d = 0, next = phase; i < line.x.length; i++) {
          const len = Math.hypot(line.x[i] - line.x[i - 1], line.z[i] - line.z[i - 1]);
          while (next <= d + len) {
            const a = path[i - 1], b = path[i]; next += TREE_SPACING;
            if (!a || !b || b.w < TREE_SIDEWALK - .01 || a.w < TREE_SIDEWALK - .01) continue;
            // In a wide verge where the sidewalk is mapped beyond one (clear of the kerb), else the outer part of the sidewalk.
            const t = (next - TREE_SPACING - d) / len, f = b.v >= VERGE_TREE ? Math.max(b.v / 2, 1.9) / b.w : TREE_KERB / b.w;
            const x = a.ax + (b.ax - a.ax) * t + ((a.bx - a.ax) + ((b.bx - b.ax) - (a.bx - a.ax)) * t) * f;
            const z = a.az + (b.az - a.az) * t + ((a.bz - a.az) + ((b.bz - b.az) - (a.bz - a.az)) * t) * f;
            if (x < x0 || x >= x1 || z < z0 || z >= z1) continue;
            // Clear of junction corners (another carriageway within TREE_CORNER along the street) and of walls.
            const ux = (line.x[i] - line.x[i - 1]) / len, uz = (line.z[i] - line.z[i - 1]) / len;
            let blocked = this.carriagewayEdge(x, z, 6) < TREE_KERB - .4 || this.carriagewayEdge(x + ux * TREE_CORNER, z + uz * TREE_CORNER, 6) < TREE_KERB - .4 || this.carriagewayEdge(x - ux * TREE_CORNER, z - uz * TREE_CORNER, 6) < TREE_KERB - .4;
            for (let k = 0; k < 6 && !blocked; k++) blocked = this.inBuilding(x + Math.cos(k * 1.047) * 1.8, z + Math.sin(k * 1.047) * 1.8);
            // Never in the ride's lane (a ride along a footway or track beside the street).
            blocked ||= !!nearRide?.(x, z, TREE_RIDE_CLEAR);
            if (blocked) continue;
            out.push(x, z, hash(Math.round(x * 3), Math.round(z * 3)) * Math.PI * 2, .9 + hash(Math.round(z * 3), Math.round(x * 3)) * .25);
          }
          d += len;
        }
      }
    }
    return out;
  }

  // ─── queries for street furniture (`streetFurniture.ts`) ───────────

  /** Mapped streets, paths and rails near a box (their boxes padded by their width). */
  streetsIn(minX: number, minZ: number, maxX: number, maxZ: number): StreetLine[] { return this.lineGrid.query(minX, minZ, maxX, maxZ); }
  /** Mapped water bodies (indices into `world.water`) whose box meets a box. */
  waterIn(minX: number, minZ: number, maxX: number, maxZ: number): number[] { return this.waterGrid.query(minX, minZ, maxX, maxZ); }
  /** Distance from (x, z) to the nearest shore of mapped water, capped at `reach`. */
  shoreEdge(x: number, z: number, reach: number): number { return this.water.nearestEdge(x, z, reach, this.shoreProbe).d; }
  /** A town street's sidewalks on both sides, sample by sample (null where there is none). */
  sidewalks(line: StreetLine, street: StreetContext) {
    const { sx, sz } = sideVectors(line);
    return { left: this.sidewalkPath(line, 1, sx, sz, street), right: this.sidewalkPath(line, -1, sx, sz, street) };
  }
  /** A block with shops on its ground floor (the rule `building` applies; the ridden street is a
   *  street as any other): the middle of its wall nearest a street, that wall's outward normal and
   *  length; null for any other building. */
  shopFront(b: WorldBuilding): { x: number; z: number; nx: number; nz: number; len: number } | null {
    if (b.kind !== BuildingKind.Block || b.worship || b.height < 7 || hash(b.seed, 7) >= SHOP_SHARE) return null;
    const ring = b.ring, m = ring.length / 2;
    // Offices have no shops (as `building` decides).
    const mapped = b.color !== undefined ? mappedWall(b.color) : undefined, brick = mapped ? mapped.brick : hash(b.seed, 19) < .22;
    if (!brick && !mapped && Math.floor(hash(b.seed, 23) * 10) < 7 && b.height >= OFFICE_MIN && b.height <= OFFICE_MAX && hash(b.seed, 61) < (this.commercialAt(...ringCentre(ring)) ? .55 : OFFICE_SHARE)) return null;
    // Within SHOP_STREET of a carriageway at some corner (as `streetFacing` measures it).
    const edge = (x: number, z: number, reach: number) => this.carriagewayEdge(x, z, reach);
    let near = Infinity;
    for (let i = 0; i < ring.length && near >= SHOP_STREET; i += 2) near = Math.min(near, edge(ring[i], ring[i + 1], SHOP_STREET + 8));
    if (near >= SHOP_STREET) return null;
    let signed = 0, best: { x: number; z: number; nx: number; nz: number; len: number } | null = null, bestD = SHOP_STREET + 1;
    for (let i = 0; i < m; i++) { const j = (i + 1) % m; signed += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1]; }
    const flip = signed > 0 ? 1 : -1;
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m, ax = ring[i * 2], az = ring[i * 2 + 1], bx = ring[j * 2], bz = ring[j * 2 + 1], len = Math.hypot(bx - ax, bz - az);
      if (len < 4) continue;
      const nx = (bz - az) / len * flip, nz = -(bx - ax) / len * flip, x = (ax + bx) / 2, z = (az + bz) / 2, d = edge(x + nx * .5, z + nz * .5, SHOP_STREET + 4);
      if (d < bestD) { bestD = d; best = { x, z, nx, nz, len }; }
    }
    return best;
  }

  private ribbon(line: PreparedLine, inChunk: (x: number, z: number) => boolean, height: (x: number, z: number) => number, gradient: (x: number, z: number) => [number, number, number], out: MeshBuilder, structures: MeshBuilder, nearRide: (x: number, z: number, margin: number) => boolean) {
    const n = line.x.length;
    if (n < 2) return;
    if (line.pier !== undefined) { this.riverside.dock(line, inChunk, height, structures); return; }
    const half = line.width / 2;
    const tint = line.rail ? BALLAST : line.unpaved ? (line.kind >= RoadKind.Path ? DIRT : GRAVEL) : line.kind >= RoadKind.Path ? (line.kind === RoadKind.Cycleway ? mix(PAVING, ASPHALT, .45) : PAVING) : line.kind === RoadKind.Service ? SERVICE : ASPHALT;
    const lift = line.rail ? .12 : line.kind >= RoadKind.Path ? .075 : .1;
    const { sx, sz } = sideVectors(line);
    // End caps extend by half a width so junctions close without gaps.
    const ext = (i: number) => {
      if (i !== 0 && i !== n - 1) return [line.x[i], line.z[i]];
      const j = i === 0 ? 1 : n - 2, dx = line.x[i] - line.x[j], dz = line.z[i] - line.z[j], l = Math.hypot(dx, dz) || 1, e = line.bridge ? 0 : Math.min(half, 3);
      return [line.x[i] + dx / l * e, line.z[i] + dz / l * e];
    };
    let prevL = -1, prevR = -1;
    for (let i = 0; i < n; i++) {
      const [cx, cz] = ext(i), lx = cx + sx[i] * half, lz = cz + sz[i] * half, rx = cx - sx[i] * half, rz = cz - sz[i] * half;
      const mx = (line.x[Math.max(0, i - 1)] + line.x[i]) / 2, mz = (line.z[Math.max(0, i - 1)] + line.z[i]) / 2;
      const keep = i > 0 && inChunk(mx, mz);
      const yl = line.bridge ? line.y[i] + .02 : height(lx, lz) + lift, yr = line.bridge ? line.y[i] + .02 : height(rx, rz) + lift;
      const nl = line.bridge ? [0, 1, 0] : gradient(lx, lz), nr = line.bridge ? [0, 1, 0] : gradient(rx, rz);
      const L = out.vertex(lx, yl, lz, nl[0], nl[1], nl[2], tint[0], tint[1], tint[2]);
      const R = out.vertex(rx, yr, rz, nr[0], nr[1], nr[2], tint[0], tint[1], tint[2]);
      if (keep && prevL >= 0) { out.tri(prevL, L, prevR); out.tri(prevR, L, R); }
      if (line.rail && i > 0 && keep) {
        // Two running rails on the ballast.
        for (const offset of [-.72, .72]) {
          const ax = line.x[i - 1] + sx[i - 1] * offset, az = line.z[i - 1] + sz[i - 1] * offset, bx = line.x[i] + sx[i] * offset, bz = line.z[i] + sz[i] * offset;
          const ay = (line.bridge ? line.y[i - 1] : height(ax, az) + lift) + .14, by = (line.bridge ? line.y[i] : height(bx, bz) + lift) + .14;
          const w = .045, a0 = out.vertex(ax + sx[i - 1] * w, ay, az + sz[i - 1] * w, 0, 1, 0, RAIL[0], RAIL[1], RAIL[2]), a1 = out.vertex(ax - sx[i - 1] * w, ay, az - sz[i - 1] * w, 0, 1, 0, RAIL[0], RAIL[1], RAIL[2]);
          const b0 = out.vertex(bx + sx[i] * w, by, bz + sz[i] * w, 0, 1, 0, RAIL[0], RAIL[1], RAIL[2]), b1 = out.vertex(bx - sx[i] * w, by, bz - sz[i] * w, 0, 1, 0, RAIL[0], RAIL[1], RAIL[2]);
          out.tri(a0, b0, a1); out.tri(a1, b0, b1);
        }
      }
      if (line.bridge && keep) this.bridgeSection(line, i, sx, sz, half, height, structures, nearRide, tint);
      prevL = L; prevR = R;
    }
    // Main roads carry a dashed centre line (as the ridden road does), clear of junction ends.
    if (dashed(line)) this.laneMarkings(line, inChunk, height, gradient, out, lift);
  }

  /**
   * Road markings: lane lines from the mapped lanes, else the carriageway width (see `laneMarks`),
   * the ridden street's as every other's; clear of junction ends and out of junctions (see
   * `paintLine`).
   */
  private laneMarkings(line: PreparedLine, inChunk: (x: number, z: number) => boolean, height: (x: number, z: number) => number, gradient: (x: number, z: number) => [number, number, number], out: MeshBuilder, lift: number) {
    for (const mark of laneMarks(line)) this.paintLine(line, mark.offset, mark.dashed, inChunk, height, gradient, out, lift);
  }

  private paintLine(line: PreparedLine, offset: number, dashed: boolean, inChunk: (x: number, z: number) => boolean, height: (x: number, z: number) => number, gradient: (x: number, z: number) => [number, number, number], out: MeshBuilder, lift: number) {
    const n = line.x.length, st = new Float64Array(n);
    for (let i = 1; i < n; i++) st[i] = st[i - 1] + Math.hypot(line.x[i] - line.x[i - 1], line.z[i] - line.z[i - 1]);
    const edge = Math.abs(offset) > line.width / 2 - .6, total = st[n - 1], w = edge ? EDGE_LINE_HALF : LINE_HALF;
    let seg = 0;
    const sample = (s: number) => {
      while (seg < n - 2 && st[seg + 1] < s) seg++;
      const t = Math.max(0, Math.min(1, (s - st[seg]) / Math.max(1e-6, st[seg + 1] - st[seg]))), dx = line.x[seg + 1] - line.x[seg], dz = line.z[seg + 1] - line.z[seg], l = Math.hypot(dx, dz) || 1;
      // The ground height is asked only for pieces that are drawn (see below): off the chunk it is
      // the neighbour's terrain, costly to evaluate.
      const x = line.x[seg] + dx * t - dz / l * offset, z = line.z[seg] + dz * t + dx / l * offset, y = line.bridge ? line.y[seg] + (line.y[seg + 1] - line.y[seg]) * t + .05 : NaN;
      return { x, z, y, px: -dz / l * w, pz: dx / l * w };
    };
    // The carriageways a dash could lie on (asked once for the whole line).
    const pad = offset < 0 ? -offset : offset, candidates = line.bridge ? [] : this.lineGrid.query(line.box.minX - pad - 2, line.box.minZ - pad - 2, line.box.maxX + pad + 2, line.box.maxZ + pad + 2);
    // Dashes: LINE_DASH_ON of every LINE_DASH_EVERY metres; solid lines: 2 m pieces joined up. In
    // the rhythm of the street's chain (its arc length), clear of its ends where it meets a junction
    // (an end that continues into the next piece of the street is no junction).
    const period = dashed ? LINE_DASH_EVERY : SOLID_STEP, on = dashed ? LINE_DASH_ON : SOLID_STEP;
    const phase = (line.phase ?? 0) + (dashed ? LINE_DASH_EVERY / 2 : 0), first = line.dir === -1 ? ((phase - on) % period + period) % period : ((-phase) % period + period) % period;
    const clear0 = line.through?.[0] ? 0 : line.clear?.[0] ?? LINE_CLEAR_END, clear1 = line.through?.[1] ? 0 : line.clear?.[1] ?? LINE_CLEAR_END;
    // Where an end runs on into the next piece, a dash across the joint is drawn in part on each.
    const through0 = !!line.through?.[0], through1 = !!line.through?.[1];
    const start = through0 ? first - period : first + Math.ceil((clear0 - first) / period - 1e-9) * period;
    for (let s0 = start; through1 ? s0 < total : s0 + on <= total - clear1 + 1e-6; s0 += period) {
      const a = Math.max(0, s0), b = Math.min(total, s0 + on);
      if (b - a < .05) continue;
      // Stations only increase, so the segment cursor in sample() only moves forward.
      const piece = [0, 1, 2, 3, 4].map(k => sample(a + (b - a) * k / 4));
      if (!inChunk(piece[2].x, piece[2].z)) continue;
      // Not across a junction: edge lines break at every street that joins; the centre line only
      // where it crosses a street of the same or a higher class (side streets leave it running).
      // (Its ends and middle: a 4 m dash reaches 2 m either way.)
      if (!line.bridge && [piece[0], piece[2], piece[4]].some(p => { const other = this.lineAt(p.x, p.z, line, candidates); return other >= 0 && !(this.lines[other].chain === line.chain && this.lines[other].kind === line.kind) && (edge || this.lines[other].kind <= line.kind); })) continue;
      if (!line.bridge) for (const p of piece) p.y = height(p.x, p.z) + lift + .02;
      let prevL = -1, prevR = -1;
      for (const p of piece) {
        const g = line.bridge ? [0, 1, 0] : gradient(p.x, p.z);
        const L = out.vertex(p.x + p.px, p.y, p.z + p.pz, g[0], g[1], g[2], LINE_PAINT[0], LINE_PAINT[1], LINE_PAINT[2]);
        const R = out.vertex(p.x - p.px, p.y, p.z - p.pz, g[0], g[1], g[2], LINE_PAINT[0], LINE_PAINT[1], LINE_PAINT[2]);
        if (prevL >= 0) { out.tri(prevL, L, prevR); out.tri(prevR, L, R); }
        prevL = L; prevR = R;
      }
    }
  }

  /**
   * Seam rule for mapped decks: the deck surface meets its approach with no step. A dry end
   * takes the finished ground height there, which already includes the ride's fitting, and the
   * difference eases out along the deck. Ends that are not on the ground keep their height: an
   * end on the water, a joint with another deck, a deck joining the ridden bridge (the twin rule
   * sets it). An end with water just beyond it (a moored boat in a hole of the mapped river,
   * whose ground reads river bed) is lifted to PIER_CLEARANCE above that water, as wet ends are. Landing stages (`pier` lines) keep riverside's rule: level with
   * their bank, drawn as docks. Run once per line, before any chunk draws it, with the finished ground function
   * (`seamDecks`; a chunk's own draped surface is the fallback).
   */
  seamDecks(surface: (x: number, z: number) => number) { for (const line of this.lines) if (line.bridge) this.seamDeck(line, surface); }

  private seamDeck(line: PreparedLine, height: (x: number, z: number) => number) {
    if (line.seamed || line.pier !== undefined) return;
    line.seamed = true;
    const n = line.x.length, st = new Float32Array(n);
    for (let i = 1; i < n; i++) st[i] = st[i - 1] + Math.hypot(line.x[i] - line.x[i - 1], line.z[i] - line.z[i - 1]);
    if(line.approach){
      const ends=[0,n-1].map((i,end)=>{
        const x=line.x[i],z=line.z[i];
        if(!line.approach![end])return height(x,z)+DECK_SEAM_LIFT-.02;
        for(const other of this.lineGrid.query(x-1,z-1,x+1,z+1))if(other.bridge&&!other.approach)for(const j of [0,other.x.length-1]){
          if(Math.hypot(x-other.x[j],z-other.z[j])<.2){this.seamDeck(other,height);return other.y[j];}
        }
        return line.y[i];
      });
      for(let i=0;i<n;i++)line.y[i]=ends[0]+(ends[1]-ends[0])*st[i]/Math.max(.001,st[n-1]);
      return;
    }
    const reach = Math.min(DECK_SEAM, st[n - 1] / 2), fix = (end: number) => {
      const x = line.x[end], z = line.z[end], j = end ? end - 1 : 1, l = Math.hypot(x - line.x[j], z - line.z[j]) || 1;
      const bx = x + (x - line.x[j]) / l * DECK_SEAM_BEYOND, bz = z + (z - line.z[j]) / l * DECK_SEAM_BEYOND;
      if (this.waterLevelAt(x, z) !== undefined || (this.riddenDeck?.(x, z)?.d ?? Infinity) < TWIN_DECK_REACH) return 0;
      const beyond = this.waterLevelAt(bx, bz);
      if (beyond !== undefined) return Math.max(0, beyond + PIER_CLEARANCE - line.y[end]);
      const other = this.decks.nearest(x, z, 1, this.probe);
      if (other.tag >= 0 && other.tag !== line.deck && other.edge < .5) return 0;
      // A deck end standing well above the ground there is on its abutment (its approach is
      // raised to it, or the ground drops away in front of the abutment): it keeps its height.
      const ground = height(x, z), fix = ground + DECK_SEAM_LIFT - .02 - line.y[end];
      return Number.isFinite(ground) && fix > -DECK_SEAM_MAX ? fix : 0;
    };
    const d0 = fix(0), d1 = fix(n - 1);
    for (let i = 0; i < n; i++) line.y[i] += d0 * (1 - smooth(st[i] / reach)) + d1 * (1 - smooth((st[n - 1] - st[i]) / reach));
  }

  /**
   * One 4 m piece of a mapped bridge: a light concrete edge beam on each free side carrying a
   * steel railing (a post at each vertex, a top rail), the soffit, and piers: two slim columns
   * on a cross-head (a footing at the waterline in water) about every PIER_STEP m. A side that
   * adjoins another deck (a twin carriageway, a footway, the ridden deck) has no railing: the
   * decks read as one structure. Decks beside a ridden bridge stand on its piers (Bridge.tsx).
   */
  private bridgeSection(line: PreparedLine, i: number, sx: Float32Array, sz: Float32Array, half: number, height: (x: number, z: number) => number, out: MeshBuilder, nearRide: (x: number, z: number, margin: number) => boolean, tint: [number, number, number]) {
    const a = i - 1, deck = line.depth ?? DECK_DEPTH, c = BRIDGE_CONCRETE, w = half + .35, ay = line.y[a], by = line.y[i];
    for (const side of [1, -1]) {
      const ax = line.x[a] + sx[a] * w * side, az = line.z[a] + sz[a] * w * side, bx = line.x[i] + sx[i] * w * side, bz = line.z[i] + sz[i] * w * side;
      const nx = sx[i] * side, nz = sz[i] * side, l = Math.hypot(nx, nz) || 1, ox = nx / l, oz = nz / l;
      // What lies just outside this edge: the ridden deck (at this deck's height) or another deck.
      const mx = (ax + bx) / 2, mz = (az + bz) / 2, px = mx + ox, pz = mz + oz, py = (ay + by) / 2;
      const level = (x: number, z: number) => { const r = this.ride?.(x, z); return !r || Math.abs(r.y - py) < 3; };
      const other = this.decks.nearest(px, pz, 0, this.probe);
      const joined = other.tag >= 0 && other.tag !== line.deck && other.edge < 0 && Math.abs(other.y - py) < 1.5;
      const free = !joined && !(nearRide(mx, mz, .3) && level(mx, mz)) && !(nearRide(px, pz, .6) && level(px, pz));
      // Girder face, up to the top of the edge beam on a free edge.
      const top = free ? DECK_EDGE_TOP : .02;
      quad(out, [ax, ay - deck, az], [bx, by - deck, bz], [bx, by + top, bz], [ax, ay + top, az], [ox, 0, oz], shade(c, .9));
      if (joined) {
        // Close the joint to the neighbouring deck: the deck surface runs on to the edge and half
        // way across the gap to the other deck's edge (which closes the other half).
        const gap = Math.min(1, Math.max(0, (1 + other.edge - (w - half)) / 2 + .02)), gx = ox * gap, gz = oz * gap;
        const hx = line.x[a] + sx[a] * half * side, hz = line.z[a] + sz[a] * half * side, jx = line.x[i] + sx[i] * half * side, jz = line.z[i] + sz[i] * half * side;
        quad(out, [hx, ay + .03, hz], [jx, by + .03, jz], [bx + gx, by + .03, bz + gz], [ax + gx, ay + .03, az + gz], [0, 1, 0], tint);
      }
      if (!free) continue;
      // Edge beam: top and inner face.
      const ix = -ox * DECK_EDGE, iz = -oz * DECK_EDGE;
      quad(out, [ax, ay + top, az], [bx, by + top, bz], [bx + ix, by + top, bz + iz], [ax + ix, ay + top, az + iz], [0, 1, 0], c);
      quad(out, [bx + ix, by + .02, bz + iz], [ax + ix, ay + .02, az + iz], [ax + ix, ay + top, az + iz], [bx + ix, by + top, bz + iz], [-ox, 0, -oz], shade(c, .82));
      // The beam is closed where the deck ends.
      const len = Math.hypot(bx - ax, bz - az) || 1, dx = (bx - ax) / len, dz = (bz - az) / len;
      if (a === 0) quad(out, [ax, ay - deck, az], [ax + ix, ay - deck, az + iz], [ax + ix, ay + top, az + iz], [ax, ay + top, az], [-dx, 0, -dz], shade(c, .9));
      if (i === line.x.length - 1) quad(out, [bx, by - deck, bz], [bx + ix, by - deck, bz + iz], [bx + ix, by + top, bz + iz], [bx, by + top, bz], [dx, 0, dz], shade(c, .9));
      // Steel railing (simpler than the ridden deck's): a post every other vertex (8 m) and at the
      // end, a flat top rail (both faces).
      const rx = -ox * DECK_RAIL_IN, rz = -oz * DECK_RAIL_IN, along = Math.atan2(sz[i], sx[i]);
      if (i % 2 === 0 || i === line.x.length - 1) box(out, bx + rx, bz + rz, by + top, by + DECK_RAIL, .04, .04, along, BRIDGE_STEEL);
      const r0 = [ax + rx - ox * .05, ay + DECK_RAIL - .08, az + rz - oz * .05], r1 = [bx + rx - ox * .05, by + DECK_RAIL - .08, bz + rz - oz * .05];
      const r2 = [bx + rx + ox * .05, by + DECK_RAIL - .08, bz + rz + oz * .05], r3 = [ax + rx + ox * .05, ay + DECK_RAIL - .08, az + rz + oz * .05];
      quad(out, r3, r2, [r2[0], r2[1] + .08, r2[2]], [r3[0], r3[1] + .08, r3[2]], [ox, 0, oz], BRIDGE_STEEL);
      quad(out, r0, r1, [r1[0], r1[1] + .08, r1[2]], [r0[0], r0[1] + .08, r0[2]], [-ox, 0, -oz], BRIDGE_STEEL);
    }
    // Deck soffit.
    quad(out, [line.x[a] - sx[a] * w, ay - deck, line.z[a] - sz[a] * w], [line.x[i] - sx[i] * w, by - deck, line.z[i] - sz[i] * w], [line.x[i] + sx[i] * w, by - deck, line.z[i] + sz[i] * w], [line.x[a] + sx[a] * w, ay - deck, line.z[a] + sz[a] * w], [0, -1, 0], shade(c, .78));
    if (a === 0) this.abutment(line, 0, sx, sz, w, deck, height, out);
    if (i === line.x.length - 1) this.abutment(line, i, sx, sz, w, deck, height, out);
    const station = Math.floor(i * 4 / PIER_STEP) !== Math.floor((i - 1) * 4 / PIER_STEP);
    if (!station || i <= 1 || i >= line.x.length - 2) return;
    const px = line.x[i], pz = line.z[i];
    // Beside a ridden bridge this deck is carried by the ridden bridge's piers.
    if ((this.riddenDeck?.(px, pz)?.d ?? Infinity) < TWIN_DECK_REACH) return;
    const top = by - deck, level = this.waterLevelAt(px, pz), groundY = Math.min(height(px, pz), level ?? Infinity) - 1.5;
    if (top - groundY < PIER_MIN_CLEAR) return;
    // Two slim columns under the deck edges on a cross-head (box: half length along, half width across).
    const across = Math.atan2(sz[i], sx[i]), l = Math.hypot(sx[i], sz[i]) || 1, off = Math.max(1, half - .9);
    for (const side of [1, -1]) box(out, px + sx[i] / l * off * side, pz + sz[i] / l * off * side, groundY, top - .6, .45, .45, across, shade(c, .92));
    box(out, px, pz, top - .6, top, .6, half + .1, across, shade(c, .88));
    if (level !== undefined) {
      box(out, px, pz, level - 1.5, level + .6, 1.4, half + .8, across, shade(c, .72));
      const ux = sx[i] / l * (half + .8), uz = sz[i] / l * (half + .8), vx = -sz[i] / l * 1.4, vz = sx[i] / l * 1.4, y = level + .6;
      quad(out, [px - ux - vx, y, pz - uz - vz], [px + ux - vx, y, pz + uz - vz], [px + ux + vx, y, pz + uz + vz], [px - ux + vx, y, pz - uz + vz], [0, 1, 0], shade(c, .8));
    }
  }



  /**
   * A dry deck end rests on an abutment: a light concrete end wall ABUTMENT long under the deck,
   * as wide as the deck, from its soffit down into the ground (under an end on its fill it is
   * buried; where the ground falls away in front of it, it faces the road below). None at an end
   * on the water, joined to another deck or carried by the ridden bridge.
   */
  private abutment(line: PreparedLine, end: number, sx: Float32Array, sz: Float32Array, w: number, depth: number, height: (x: number, z: number) => number, out: MeshBuilder) {
    const x = line.x[end], z = line.z[end], j = end ? end - 1 : 1, l = Math.hypot(line.x[j] - x, line.z[j] - z) || 1, ux = (line.x[j] - x) / l, uz = (line.z[j] - z) / l;
    if (this.waterLevelAt(x, z) !== undefined || (this.riddenDeck?.(x, z)?.d ?? Infinity) < TWIN_DECK_REACH) return;
    for(let k=0;k<this.rideDeckEnds.length;k+=2)if(Math.hypot(x-this.rideDeckEnds[k],z-this.rideDeckEnds[k+1])<TWIN_DECK_REACH)return;
    const other = this.decks.nearest(x, z, 1, this.probe);
    if (other.tag >= 0 && other.tag !== line.deck && other.edge < .5) return;
    const cx = x + ux * ABUTMENT / 2, cz = z + uz * ABUTMENT / 2, top = line.y[end] - depth;
    let ground = Infinity;
    for (const k of [-1, 0, 1]) for (const along of [0, ABUTMENT]) ground = Math.min(ground, height(x + ux * along + sx[end] * w * k, z + uz * along + sz[end] * w * k));
    if (!Number.isFinite(ground) || top - ground < .3) return;
    box(out, cx, cz, ground - .8, top, ABUTMENT / 2, w + .1, Math.atan2(sz[end], sx[end]), shade(BRIDGE_CONCRETE, .94));
  }

  private building(b: WorldBuilding, height: (x: number, z: number) => number, out: MeshBuilder, details?: MeshBuilder) {
    const ring = b.ring, n = ring.length / 2;
    const {min:gmin,floor:gmax}=buildingGround(ring,height,b.height);
    if (!Number.isFinite(gmin)) return;
    const base = gmin - .6, top = gmax + b.height;
    const palette = b.kind === BuildingKind.Industrial ? INDUSTRIAL_WALLS : b.kind === BuildingKind.Block ? BLOCK_WALLS : WALLS;
    const mapped = b.color !== undefined ? mappedWall(b.color) : undefined;
    let wall: [number, number, number] = mapped ? rgb(mapped.hex) : palette[b.seed % palette.length];
    // Blocks on a street have shops on the ground floor (style 4 in the facade shader).
    const street = this.streetFacing(ring);
    // Some houses and blocks are face brick (facade style + 10: the shader draws courses), and
    // every building mapped in a red or brown.
    const brick = mapped ? mapped.brick : b.kind === BuildingKind.Block ? hash(b.seed, 19) < .22 : b.kind === BuildingKind.House && hash(b.seed, 19) < .14;
    // Offices (the reference "office"): glass curtain walls in a white frame, for mid-rise blocks
    // on commercial land and a few elsewhere, never classic, brick or mapped-colour ones.
    const variant = Math.floor(hash(b.seed, 23) * 10), office = b.kind === BuildingKind.Block && !brick && !mapped && variant < 7 && b.height >= OFFICE_MIN && b.height <= OFFICE_MAX
      && hash(b.seed, 61) < (this.commercialAt(...ringCentre(ring)) ? .55 : OFFICE_SHARE);
    // Blocks on a street have shops on the ground floor (style 4 in the facade shader).
    const shops = !office && b.kind === BuildingKind.Block && b.height >= 7 && street.d < SHOP_STREET && hash(b.seed, 7) < SHOP_SHARE;
    if (office) wall = OFFICE_FRAME;
    if (details) this.buildingDetails(b, gmax, top, wall, street, details, brick, shops, office,height);
    if (brick) wall = BRICKS[(b.seed >>> 5) % BRICKS.length];
    else if (b.kind === BuildingKind.Block && b.color === undefined && variant >= 7) wall = CLASSIC_STONE[(b.seed >>> 5) % CLASSIC_STONE.length];
    // Facade style: kind, + 10 for face brick, + 0.1 × variant (shutters, colours in the shader),
    // + 20 × the wall height in whole metres (the shader leaves out a storey the roof would cut).
    const style = (b.kind === BuildingKind.Shed ? 0 : b.kind === BuildingKind.House ? 1 : b.kind === BuildingKind.Block ? (office ? 6 : shops ? 4 : b.height < 7 ? 5 : 2) : 3) + (brick ? 10 : 0) + variant / 10 + 20 * Math.floor(b.height);
    // Walls, with a facade coordinate for procedural windows: x counts window bays fitted to each
    // wall (`wallBays`), -1 along a wall too short for one; y is metres above the street.
    let cells = 0;
    const walls = (r: readonly number[], hole: boolean) => {
      let signed = 0; const m = r.length / 2;
      for (let i = 0; i < m; i++) { const j = (i + 1) % m; signed += r[i * 2] * r[j * 2 + 1] - r[j * 2] * r[i * 2 + 1]; }
      const flip = (signed > 0) !== hole ? 1 : -1;
      for (let i = 0; i < m; i++) {
        const j = (i + 1) % m, ax = r[i * 2], az = r[i * 2 + 1], bx = r[j * 2], bz = r[j * 2 + 1], len = Math.hypot(bx - ax, bz - az);
        if (len < .05) continue;
        const nx = (bz - az) / len * flip, nz = -(bx - ax) / len * flip;
        const tint = shade(wall, .94 + hash(b.seed, i) * .1), { n } = wallBays(len, b.kind), xa = n ? cells : -1, xb = n ? cells + n : -1;
        const v0 = out.vertex(ax, base, az, nx, 0, nz, ...tint, xa, base - gmax, style), v1 = out.vertex(bx, base, bz, nx, 0, nz, ...tint, xb, base - gmax, style);
        const v2 = out.vertex(bx, top, bz, nx, 0, nz, ...tint, xb, top - gmax, style), v3 = out.vertex(ax, top, az, nx, 0, nz, ...tint, xa, top - gmax, style);
        orientedQuad(out, v0, v1, v2, v3, [nx, 0, nz]);
        cells += n;
      }
    };
    walls(ring, false);
    for (const hole of b.holes ?? []) walls(hole, true);
    // Classic blocks of three to seven storeys with a simple footprint carry a mansard.
    if (b.roof === RoofShape.Flat && b.kind === BuildingKind.Block && Math.floor(hash(b.seed, 23) * 10) >= 7 && b.height >= MANSARD_MIN && b.height <= MANSARD_MAX
      && !b.holes?.length && rectangularity(ring) > .8 && this.mansard(b, top, wall, out, details)) return;
    // Low, simple blocks (two or three storeys, a near-rectangular footprint) carry a tiled hip
    // roof, as the long street-front buildings of these towns do; taller blocks stay flat.
    const roof = b.roof === RoofShape.Flat && b.kind === BuildingKind.Block && b.height <= LOW_BLOCK && !b.holes?.length && rectangularity(ring) > .85 ? RoofShape.Hip : b.roof;
    const roofTint = roof === RoofShape.Flat ? FLAT_ROOFS[(b.seed >>> 3) % FLAT_ROOFS.length] : TILE_ROOFS[(b.seed >>> 3) % TILE_ROOFS.length];
    if (roof !== RoofShape.Flat && this.pitched({ ...b, roof }, top, wall, roofTint, out, details)) return;
    // Flat roof with a slim parapet colour band.
    const flat = [...ring, ...(b.holes ?? []).flat()], holeIndex: number[] = [];
    let offset = n; for (const h of b.holes ?? []) { holeIndex.push(offset); offset += h.length / 2; }
    const tris = earcut(flat, holeIndex), start = out.p.length / 3;
    for (let k = 0; k < flat.length; k += 2) out.vertex(flat[k], top, flat[k + 1], 0, 1, 0, ...roofTint, 0, 0, 0);
    for (let t = 0; t < tris.length; t += 3) orientedTri(out, start + tris[t], start + tris[t + 1], start + tris[t + 2], [0, 1, 0]);
  }

  private mansard(b: WorldBuilding, eave: number, wall: [number, number, number], out: MeshBuilder, details?: MeshBuilder): boolean {
    const box = orientedBox(b.ring);
    if (!box || box.width < 7 || box.length < 7) return false;
    const c = Math.cos(box.angle), s = Math.sin(box.angle), L = box.length / 2 + .15, W = box.width / 2 + .15;
    const iL = L - MANSARD_INSET, iW = W - MANSARD_INSET, top = eave + MANSARD_RISE;
    const P = (u: number, v: number, y: number): [number, number, number] => [box.cx + u * c - v * s, y, box.cz + u * s + v * c];
    const face = (to: MeshBuilder, pts: [number, number, number][], color: [number, number, number]) => {
      const [a, bb, cc] = pts, ux = bb[0] - a[0], uy = bb[1] - a[1], uz = bb[2] - a[2], vx = cc[0] - a[0], vy = cc[1] - a[1], vz = cc[2] - a[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
      if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const ids = pts.map(p => to.vertex(p[0], p[1], p[2], nx, ny, nz, ...color, 0, 0, 0));
      for (let k = 1; k + 1 < ids.length; k++) orientedTri(to, ids[0], ids[k], ids[k + 1], [nx, ny, nz]);
    };
    const slate = MANSARDS[(b.seed >>> 7) % MANSARDS.length];
    const e = [P(-L, -W, eave), P(L, -W, eave), P(L, W, eave), P(-L, W, eave)], t = [P(-iL, -iW, top), P(iL, -iW, top), P(iL, iW, top), P(-iL, iW, top)];
    for (let k = 0; k < 4; k++) face(out, [e[k], e[(k + 1) % 4], t[(k + 1) % 4], t[k]], shade(slate, k % 2 ? .9 : 1));
    face(out, t, FLAT_ROOFS[(b.seed >>> 3) % FLAT_ROOFS.length]);
    if (!details) return true;
    // Dormers over the window bays of the long sides (the facade's fitted bays, so each stands
    // above a window column), clear of the hipped ends: a wall-coloured body with a white-framed
    // window and a small pitched slate cap.
    const { n, bay } = wallBays(box.length, BuildingKind.Block), body = shade(wall, .97);
    for (const side of [-1, 1]) for (let k = 0; k < n; k++) {
      const u = -box.length / 2 + (k + .5) * bay;
      if (Math.abs(u) + .75 > iL - .2) continue;
      const vf = side * (W - .55), y0 = eave + 1, y1 = eave + 2.6;
      const [bx, , bz] = P(u, vf - side * .65, 0);
      addBox(details, bx, bz, y0, y1, .7, .65, box.angle, body);
      const [fx, , fz] = P(u, vf + side * .03, 0), [gx, , gz] = P(u, vf + side * .06, 0);
      addBox(details, fx, fz, eave + 1.45, eave + 2.45, .5, .03, box.angle, DORMER_FRAME);
      addBox(details, gx, gz, eave + 1.55, eave + 2.35, .4, .02, box.angle, DORMER_GLASS);
      const r0 = P(u, vf + side * .12, y1 + .5), r1 = P(u, vf - side * 1.3, y1 + .5);
      const a0 = P(u - .82, vf + side * .12, y1 - .05), a1 = P(u - .82, vf - side * 1.3, y1 - .05), b0 = P(u + .82, vf + side * .12, y1 - .05), b1 = P(u + .82, vf - side * 1.3, y1 - .05);
      face(details, [a0, a1, r1, r0], slate);
      face(details, [b1, b0, r0, r1], shade(slate, .88));
      const g0 = P(u - .7, vf, y1), g1 = P(u + .7, vf, y1), gr = P(u, vf, y1 + .42), ids = [g0, g1, gr].map(p => details.vertex(p[0], p[1], p[2], -s * side, 0, c * side, ...body));
      orientedTri(details, ids[0], ids[1], ids[2], [-s * side, 0, c * side]);
    }
    return true;
  }

  private pitched(b: WorldBuilding, eave: number, wall: [number, number, number], roof: [number, number, number], out: MeshBuilder, details?: MeshBuilder): boolean {
    const box = orientedBox(b.ring);
    if (!box) return false;
    const c = Math.cos(box.angle), s = Math.sin(box.angle), L = box.length / 2 + .35, W = box.width / 2 + .35;
    const rise = Math.min(4.5, box.width / 2 * Math.tan(34 * Math.PI / 180));
    const P = (u: number, v: number, y: number): [number, number, number] => [box.cx + u * c - v * s, y, box.cz + u * s + v * c];
    const ridgeInset = b.roof === RoofShape.Hip ? Math.min(L - .5, W) : 0;
    const r0 = P(-L + ridgeInset, 0, eave + rise), r1 = P(L - ridgeInset, 0, eave + rise);
    const e = [P(-L, -W, eave), P(L, -W, eave), P(L, W, eave), P(-L, W, eave)];
    const face = (pts: [number, number, number][], color: [number, number, number]) => {
      const [a, bb, cc] = pts, ux = bb[0] - a[0], uy = bb[1] - a[1], uz = bb[2] - a[2], vx = cc[0] - a[0], vy = cc[1] - a[1], vz = cc[2] - a[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
      if (ny < 0 && pts.length > 2) { nx = -nx; ny = -ny; nz = -nz; }
      const ids = pts.map(p => out.vertex(p[0], p[1], p[2], nx, ny, nz, ...color, 0, 0, 0));
      for (let k = 1; k + 1 < ids.length; k++) orientedTri(out, ids[0], ids[k], ids[k + 1], [nx, ny, nz]);
    };
    const shadeA = shade(roof, 1), shadeB = shade(roof, .86);
    // Eaves fascia: a board round the overhang, so the roof reads as a solid shell, not a sheet.
    for (let k = 0; k < 4; k++) {
      const a = e[k], c = e[(k + 1) % 4], ox = (a[0] + c[0]) / 2 - box.cx, oz = (a[2] + c[2]) / 2 - box.cz, ol = Math.hypot(ox, oz) || 1;
      const ids = [[a[0], a[1] - FASCIA, a[2]], [c[0], c[1] - FASCIA, c[2]], [c[0], c[1], c[2]], [a[0], a[1], a[2]]].map(p => out.vertex(p[0], p[1], p[2], ox / ol, 0, oz / ol, ...FASCIA_TINT));
      orientedQuad(out, ids[0], ids[1], ids[2], ids[3], [ox / ol, 0, oz / ol]);
    }
    face([e[0], e[1], r1, r0], shadeA);
    face([e[2], e[3], r0, r1], shadeB);
    if (b.roof === RoofShape.Hip) { face([e[1], e[2], r1], shade(roof, .93)); face([e[3], e[0], r0], shade(roof, .93)); }
    else {
      // Gable ends in wall colour.
      const gable = (a: [number, number, number], bb: [number, number, number], r: [number, number, number]) => {
        const mx = (a[0] + bb[0]) / 2, mz = (a[2] + bb[2]) / 2, ox = mx - box.cx, oz = mz - box.cz, ol = Math.hypot(ox, oz) || 1;
        const ids = [a, bb, r].map(p => out.vertex(p[0], p[1], p[2], ox / ol, 0, oz / ol, ...shade(wall, .97), 0, 0, 0));
        orientedTri(out, ids[0], ids[1], ids[2], [ox / ol, 0, oz / ol]);
      };
      gable(e[1], e[2], r1); gable(e[3], e[0], r0);
    }
    // A chimney on most houses, a quarter along the ridge, rising clear of it.
    if (details && b.kind === BuildingKind.House && hash(b.seed, 11) < .7 && box.length > 5) {
      const u = (hash(b.seed, 12) < .5 ? -1 : 1) * box.length * .25, v = (hash(b.seed, 13) - .5) * W * .6;
      const [x, , z] = P(u, v, 0), ridge = eave + rise * (1 - Math.abs(v) / W);
      addBox(details, x, z, ridge - 1.2, ridge + .9, .32, .32, box.angle, shade(wall, .78));
      addBox(details, x, z, ridge + .9, ridge + 1.02, .4, .4, box.angle, shade(wall, .6));
    }
    return true;
  }

  /** How far a footprint is from the nearest street carriageway, and which way it lies. */
  private streetFacing(ring: readonly number[]): { d: number; x: number; z: number } {
    let best = { d: Infinity, x: 0, z: 0 };
    // (The ridden street is one of the carriageways: blocks along it get their shops as along any.)
    for (let i = 0; i < ring.length; i += 2) {
      const hit = this.carriageways.nearest(ring[i], ring[i + 1], SHOP_STREET + 8, this.probe);
      if (hit.tag >= 0 && hit.edge < best.d) best = { d: hit.edge, x: ring[i], z: ring[i + 1] };
    }
    // Direction from the footprint toward the street: the carriageway point nearest the corner.
    if (Number.isFinite(best.d)) {
      let bx = 0, bz = 0, bd = Infinity;
      for (let k = 0; k < 16; k++) {
        const a = k * Math.PI / 8, x = best.x + Math.cos(a) * (best.d + 1), z = best.z + Math.sin(a) * (best.d + 1), e = this.carriagewayEdge(x, z, 4);
        if (e < bd) { bd = e; bx = Math.cos(a); bz = Math.sin(a); }
      }
      return { d: best.d, x: bx, z: bz };
    }
    return best;
  }

  /**
   * Near-camera building details, on the walls that face a street: balconies on blocks, doors on
   * houses, a cornice round flat roofs, a lift housing on tall blocks.
   */
  private buildingDetails(b: WorldBuilding, gmax: number, top: number, wall: [number, number, number], street: { d: number; x: number; z: number }, out: MeshBuilder, brick = false, shops = false, office = false, height:(x:number,z:number)=>number=()=>gmax) {
    const ring = b.ring, m = ring.length / 2, flat = b.roof === RoofShape.Flat;
    let signed = 0;
    for (let i = 0; i < m; i++) { const j = (i + 1) % m; signed += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1]; }
    const flip = signed > 0 ? 1 : -1, facing = Number.isFinite(street.d) && street.d < 25;
    // Brick buildings get stone trim; rendered ones trim in a lighter tone of their render.
    const cornice = brick ? rgb(0xd2cdc2) : shade(wall, 1.08);
    // Upper storeys of a block, above its 4 m ground floor.
    const floors = b.kind === BuildingKind.Block ? Math.floor((b.height - GROUND_FLOOR) / 3) : Math.floor((b.height - .25) / 3);
    const awning = AWNINGS[b.seed % AWNINGS.length], awnings = shops && hash(b.seed, 41) < AWNING_SHARE;
    // Classic blocks (facade variants 7–9) have iron French balconies in the facade, not slabs.
    const classic = Math.floor(hash(b.seed, 23) * 10) >= 7;
    // Cornice: a projecting band round the top of flat-roofed buildings.
    if (flat && b.kind !== BuildingKind.Shed) addCornice(out, ring, flip, top - .32, top + .12, .34, .06, cornice);
    let doorPlaced = false;
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m, ax = ring[i * 2], az = ring[i * 2 + 1], bx = ring[j * 2], bz = ring[j * 2 + 1], len = Math.hypot(bx - ax, bz - az);
      if (len < .05) continue;
      const tx = (bx - ax) / len, tz = (bz - az) / len, nx = tz * flip, nz = -tx * flip, angle = Math.atan2(tz, tx);
      const onStreet = facing && nx * street.x + nz * street.z > .55;
      // Balconies (as the reference blocks): stacked in columns two window bays wide, every
      // fourth pair of bays on street walls, from the first upper floor: a light slab and a glass
      // balustrade (pale panel, dark top rail) on the front and both sides.
      const { n: bays, bay } = wallBays(len, b.kind);
      // Towers carry two balcony stacks on every long wall, one toward each end (as the
      // reference high rises), wherever they stand; other blocks on their street walls.
      const tower = b.height >= TOWER && !classic;
      const stacks = tower ? (len >= 12 && bays >= 5 ? [2 * bay, len - 2 * bay] : []) : [];
      if (!tower) for (let k = 1; k + 1 < bays; k += 4) stacks.push((k + 1) * bay);
      if (b.kind === BuildingKind.Block && !classic && !office && (onStreet || tower) && len >= 8 && floors >= 2) {
        for (const along of stacks) {
          const px = ax + tx * along + nx * BALCONY_DEPTH / 2, pz = az + tz * along + nz * BALCONY_DEPTH / 2, half = bay - .25;
          for (let f = 1; f < floors; f++) {
            const floor = gmax + GROUND_FLOOR + (f - 1) * 3;
            addBox(out, px, pz, floor - .22, floor, half, BALCONY_DEPTH / 2, angle, BALCONY_SLAB, true);
            const fx = px + nx * (BALCONY_DEPTH / 2 - .03), fz = pz + nz * (BALCONY_DEPTH / 2 - .03);
            addBox(out, fx, fz, floor, floor + .95, half, .025, angle, BALCONY_GLASS);
            addBox(out, fx, fz, floor + .95, floor + 1.02, half + .02, .04, angle, BALCONY_RAIL);
            for (const side of [-1, 1]) {
              const sx2 = px + tx * side * (half - .03), sz2 = pz + tz * side * (half - .03);
              addBox(out, sx2, sz2, floor, floor + .95, .025, BALCONY_DEPTH / 2, angle, BALCONY_GLASS);
              addBox(out, sx2, sz2, floor + .95, floor + 1.02, .04, BALCONY_DEPTH / 2, angle, BALCONY_RAIL);
            }
          }
        }
      }
      // Shopfronts: an awning over the glazing, bay pairs with a gap, and square concrete planters
      // with a clipped shrub beside the entrances.
      if (shops && onStreet && len >= 5) {
        for (let k = 0; k + 2 <= bays; k += 3) {
          const a0 = k * bay + .15, a1 = (k + 2) * bay - .15;
          const mid = (a0 + a1) / 2, px = ax + tx * mid, pz = az + tz * mid;
          if (awnings) {
            const y = gmax + 3.35;
            // A sloping canopy: two quads dropping 0.35 m over 1.3 m, with a valance at the front.
            const c0 = [px - tx * (a1 - a0) / 2, pz - tz * (a1 - a0) / 2], c1 = [px + tx * (a1 - a0) / 2, pz + tz * (a1 - a0) / 2];
            const v = [out.vertex(c0[0], y, c0[1], nx * .3, .95, nz * .3, ...awning), out.vertex(c1[0], y, c1[1], nx * .3, .95, nz * .3, ...awning),
              out.vertex(c1[0] + nx * 1.3, y - .35, c1[1] + nz * 1.3, nx * .3, .95, nz * .3, ...awning), out.vertex(c0[0] + nx * 1.3, y - .35, c0[1] + nz * 1.3, nx * .3, .95, nz * .3, ...awning)];
            orientedQuad(out, v[0], v[1], v[2], v[3], [nx * .3, .95, nz * .3]);
            orientedQuad(out, v[0], v[3], v[2], v[1], [-nx * .3, -.95, -nz * .3]);
            addBox(out, px + nx * 1.3, pz + nz * 1.3, y - .6, y - .35, (a1 - a0) / 2, .02, angle, shade(awning, .85));
          }
          if (k % 6 === 0) for (const off of [-1, 1]) {
            const qx = px + tx * off * ((a1 - a0) / 2 + .55) + nx * .7, qz = pz + tz * off * ((a1 - a0) / 2 + .55) + nz * .7;
            if (this.carriagewayEdge(qx, qz, 3) < .6) continue;
            const ground=height(qx,qz);
            addBox(out, qx, qz, ground - .1, ground + .55, .33, .33, angle, PLANTER);
            addShrub(out, qx, ground + .55, qz, .42, SHRUB, b.seed + k + off);
          }
        }
      }
      // Front door: houses, the middle of the longest-enough street wall, with a step.
      if (!doorPlaced && b.kind === BuildingKind.House && onStreet && len >= 3.5) {
        const px = (ax + bx) / 2 + nx * .03, pz = (az + bz) / 2 + nz * .03, ground = height(px+nx*.3,pz+nz*.3);
        addBox(out, px, pz, ground - .6, ground + 2.15, .55, .03, angle, rgb(DOORS[b.seed % DOORS.length]));
        addBox(out, px + nx * .25, pz + nz * .25, ground - .6, ground + .16, .7, .25, angle, rgb(0xb9b6ae));
        doorPlaced = true;
      }
    }
    // Roof: towers get a recessed crown storey with a cornice; other tall blocks a lift housing.
    if (flat && b.kind === BuildingKind.Block && b.height >= 12) {
      const box = orientedBox(ring);
      if (box && box.length > 10 && box.width > 8 && insideRings([ring], box.cx, box.cz)) {
        if (b.height >= TOWER && !office) {
          const hx = box.length * .32, hz = box.width * .32;
          addBox(out, box.cx, box.cz, top, top + 3.2, hx, hz, box.angle, shade(wall, .92));
          addBox(out, box.cx, box.cz, top + 3.2, top + 3.45, hx + .25, hz + .25, box.angle, cornice, true);
        } else addBox(out, box.cx, box.cz, top, top + 2.6, 2, 1.6, box.angle, shade(wall, .95));
      }
    }
  }

  /** Vegetation clearance: distance beyond mapped road/rail edges (negative inside). */
  roadEdge(x: number, z: number, reach = 8): number { return this.clearance.edge(x, z, reach); }
  /** Distance outside the nearest stream's water (negative in it), within `reach`. */
  streamEdge(x: number, z: number, reach = 8): number { return this.streamClearance.edge(x, z, reach); }
}

export function quad(out: MeshBuilder, a: number[], b: number[], c: number[], d: number[], normal: number[], color: [number, number, number]) {
  const ids = [a, b, c, d].map(p => out.vertex(p[0], p[1], p[2], normal[0], normal[1], normal[2], color[0], color[1], color[2]));
  orientedQuad(out, ids[0], ids[1], ids[2], ids[3], normal);
}
function box(out: MeshBuilder, x: number, z: number, y0: number, y1: number, halfLength: number, halfWidth: number, angle: number, color: [number, number, number]) {
  const c = Math.cos(angle), s = Math.sin(angle), P = (u: number, v: number, y: number) => [x + u * c - v * s, y, z + u * s + v * c];
  const corners: [number, number][] = [[-halfWidth, -halfLength], [halfWidth, -halfLength], [halfWidth, halfLength], [-halfWidth, halfLength]];
  for (let k = 0; k < 4; k++) {
    const [u0, v0] = corners[k], [u1, v1] = corners[(k + 1) % 4], mu = (u0 + u1) / 2, mv = (v0 + v1) / 2, l = Math.hypot(mu, mv) || 1;
    const n = [(mu * c - mv * s) / l, 0, (mu * s + mv * c) / l];
    quad(out, P(u0, v0, y0), P(u1, v1, y0), P(u1, v1, y1), P(u0, v0, y1), n, color);
  }
}
export function orientedQuad(out: MeshBuilder, a: number, b: number, c: number, d: number, normal: number[]) { orientedTri(out, a, b, c, normal); orientedTri(out, a, c, d, normal); }
export function orientedTri(out: MeshBuilder, a: number, b: number, c: number, normal: number[]) {
  const p = out.p, ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
  const ux = p[b * 3] - ax, uy = p[b * 3 + 1] - ay, uz = p[b * 3 + 2] - az, vx = p[c * 3] - ax, vy = p[c * 3 + 1] - ay, vz = p[c * 3 + 2] - az;
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  if (nx * normal[0] + ny * normal[1] + nz * normal[2] >= 0) out.tri(a, b, c); else out.tri(a, c, b);
}
export function orientedBox(ring: readonly number[]) {
  const n = ring.length / 2;
  let best: { area: number; angle: number; length: number; width: number; cx: number; cz: number } | null = null;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, dx = ring[j * 2] - ring[i * 2], dz = ring[j * 2 + 1] - ring[i * 2 + 1];
    if (Math.hypot(dx, dz) < .5) continue;
    const angle = Math.atan2(dz, dx), c = Math.cos(angle), s = Math.sin(angle);
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (let k = 0; k < n; k++) { const u = ring[k * 2] * c + ring[k * 2 + 1] * s, v = -ring[k * 2] * s + ring[k * 2 + 1] * c; minU = Math.min(minU, u); maxU = Math.max(maxU, u); minV = Math.min(minV, v); maxV = Math.max(maxV, v); }
    const area = (maxU - minU) * (maxV - minV);
    if (!best || area < best.area) {
      const cu = (minU + maxU) / 2, cv = (minV + maxV) / 2, du = maxU - minU, dv = maxV - minV, along = du >= dv;
      best = { area, angle: along ? angle : angle + Math.PI / 2, length: Math.max(du, dv), width: Math.min(du, dv), cx: cu * c - cv * s, cz: cu * s + cv * c };
    }
  }
  return best;
}

/** Built-up share around each point from mapped building footprints (0 open land … 1 dense town). */
/** Built-up weight in [0, 1]: 1 from about 18 % building cover (villages count as town). With
 *  `blocks`, 1 only from about 40 % (city blocks, where the ground between buildings is paved). */
export function urbanWeight(world: RouteWorld, cell = 40, blocks = false): (x: number, z: number) => number {
  const b = world.bounds, nx = Math.max(1, Math.ceil((b.maxX - b.minX) / cell)), nz = Math.max(1, Math.ceil((b.maxZ - b.minZ) / cell));
  const cover = new Float32Array(nx * nz);
  for (const building of world.buildings) {
    const r = building.ring; let area = 0, cx = 0, cz = 0;
    for (let i = 0, n = r.length / 2; i < n; i++) { const j = (i + 1) % n; area += r[i * 2] * r[j * 2 + 1] - r[j * 2] * r[i * 2 + 1]; cx += r[i * 2]; cz += r[i * 2 + 1]; }
    cx /= r.length / 2; cz /= r.length / 2;
    const i = Math.floor((cx - b.minX) / cell), j = Math.floor((cz - b.minZ) / cell);
    if (i >= 0 && j >= 0 && i < nx && j < nz) cover[j * nx + i] += Math.abs(area) / 2 / (cell * cell);
  }
  // Two box passes spread the share over neighbouring blocks and streets.
  let grid = cover;
  for (let pass = 0; pass < 2; pass++) {
    const out = new Float32Array(nx * nz);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      let sum = 0, count = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const a = i + di, c = j + dj; if (a < 0 || c < 0 || a >= nx || c >= nz) continue; sum += grid[c * nx + a]; count++; }
      out[j * nx + i] = sum / count;
    }
    grid = out;
  }
  // (Outside the closure: it runs for every land-cover texel.)
  const at = (a: number, c: number) => a < 0 || c < 0 || a >= nx || c >= nz ? 0 : grid[c * nx + a];
  return (x, z) => {
    const gx = (x - b.minX) / cell - .5, gz = (z - b.minZ) / cell - .5, i = Math.floor(gx), j = Math.floor(gz), fx = gx - i, fz = gz - j;
    const v = (at(i, j) * (1 - fx) + at(i + 1, j) * fx) * (1 - fz) + (at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx) * fz;
    return blocks ? smooth((v - .2) / .2) : smooth((v - .04) / .14);
  };
}

/** The wall and roof tones `building` gives a footprint (before the facade shader's windows), for
 *  its far silhouette on the skyline (`skyline.ts`); `commercial`: it stands on commercial land. */
export function buildingTones(b: WorldBuilding, commercial: boolean): { wall: [number, number, number]; roof: [number, number, number] } {
  const palette = b.kind === BuildingKind.Industrial ? INDUSTRIAL_WALLS : b.kind === BuildingKind.Block ? BLOCK_WALLS : WALLS;
  const mapped = b.color !== undefined ? mappedWall(b.color) : undefined;
  let wall: [number, number, number] = mapped ? rgb(mapped.hex) : palette[b.seed % palette.length];
  const brick = mapped ? mapped.brick : b.kind === BuildingKind.Block ? hash(b.seed, 19) < .22 : b.kind === BuildingKind.House && hash(b.seed, 19) < .14;
  const variant = Math.floor(hash(b.seed, 23) * 10), office = b.kind === BuildingKind.Block && !brick && !mapped && variant < 7 && b.height >= OFFICE_MIN && b.height <= OFFICE_MAX && hash(b.seed, 61) < (commercial ? .55 : OFFICE_SHARE);
  if (office) wall = OFFICE_FRAME;
  if (brick) wall = BRICKS[(b.seed >>> 5) % BRICKS.length];
  else if (b.kind === BuildingKind.Block && b.color === undefined && variant >= 7) wall = CLASSIC_STONE[(b.seed >>> 5) % CLASSIC_STONE.length];
  return { wall, roof: b.roof === RoofShape.Flat ? FLAT_ROOFS[(b.seed >>> 3) % FLAT_ROOFS.length] : TILE_ROOFS[(b.seed >>> 3) % TILE_ROOFS.length] };
}
