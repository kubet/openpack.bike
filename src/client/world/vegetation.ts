// Planting for real-world chunks, by rules a real town and farmland follow (reference TREES,
// HEDGES / PLANTERS and GRASS / PLANTS rows; the target shots' clean lawns with trees in them):
// - street trees: one species per street (main streets and the ridden street keep the round
//   street tree; side streets take it or a slimmer, deeper-green one by district);
// - house fronts: a shrub or a garden thuja at the ends of the street wall of houses set back
//   behind a front garden (the door stays in the middle, clear);
// - park paths: now and then a small bed beside the path (shrubs with grass clumps in front, or a
//   strip of clumps), never at a junction; grass clumps round some park and garden tree bases;
// - farmland: tree lines along some stream banks and field edges (poplar windbreaks, broadleaf
//   rows, hedgerows of bushes with a tree now and then), stable by stretch and edge.
// Nothing stands on a carriageway, path, sidewalk, the ride, water or in a building.
import { AreaKind, BuildingKind, RoadKind, type RouteWorld, type WorldArea, type WorldBuilding } from "@shared/routeWorld";
import { pathHalf, type WorldField } from "./worldField";
import { SCATTER_STRIDE, type WorldAssetKind, type WorldScatterPlan } from "../../terrain/scatter/worldScatter";
import {sampleVectors} from "./vectorRoads";
import { ROUNDED, THUJA, type Variant } from "../../terrain/scatter/species";

/** Scatter records per kind: x, y, z, yaw, sx, sy, sz, tint (SCATTER_STRIDE 8). */
export type Planting = Partial<Record<WorldAssetKind, number[]>>;

/** All placement passes respect the finished road union, including corner returns and rejected
 * islands. Centre-line clearance alone misses those added asphalt polygons. */
export function clearRoadScatter(plan:WorldScatterPlan,vectors:Uint32Array,x0:number,z0:number,fallback:(x:number,z:number)=>number,blocked?:(x:number,z:number,y:number)=>boolean,size=512){
  for(const kind of Object.keys(plan.batches) as WorldAssetKind[]){
    const records=plan.batches[kind]!;let kept=0;
    for(let i=0;i<records.length;i+=SCATTER_STRIDE){
      const x=records[i],z=records[i+2],surface=sampleVectors(vectors,x-x0,z-z0,.01,size);
      const edge=surface?Math.min(surface.car,surface.way,surface.lane,surface.foot):fallback(x,z);
      if(edge<.35||blocked?.(x,z,records[i+1]))continue;
      if(kept!==i)records.copyWithin(kept,i,i+SCATTER_STRIDE);kept+=SCATTER_STRIDE;
    }
    plan.instances-=(records.length-kept)/SCATTER_STRIDE;
    plan.batches[kind]=records.subarray(0,kept);
  }
}
/** What the planting rules need about a chunk. */
export interface PlantingContext {
  x0: number; z0: number; size: number;
  /** Land-cover classes over the chunk (N² cells, `WorldField.paint`). */
  classes: Uint8Array;
  /** Surface height and up-normal at a point of the chunk (its rendered triangles). */
  surface: (x: number, z: number) => { y: number; ny: number };
  /** Distance beyond the ridden asphalt's edge (Infinity beyond `reach`): the ridden street is not
   *  among the mapped lines, so gardens along it and its sidewalks are measured from this. */
  rideEdge: (x: number, z: number, reach: number) => number;
  /** Town weight 0–1 (`urbanWeight`). */
  urban?: (x: number, z: number) => number;
  /** The ridden road's points: small planting (shrubs, beds, clumps) only goes where it can be seen from it. */
  ride: readonly { x: number; z: number }[];
}

// ─── street trees ───────────────────────────────────────────────────

/** Side streets choose their street tree by district (a square of this many metres). */
const STREET_DISTRICT = 400, STREET_SLIM_SHARE = .38;
/** Beside the ride within this much of its asphalt, a tree belongs to the ridden street (m). */
const RIDE_STREET = 8;
/** The street tree species at a street tree spot, true for the slimmer one (`species.ts`
 *  SLIM_STREET): the mapped street it stands along decides, so a street keeps one species. Main
 *  streets and the ridden street keep the round street tree. */
export function slimStreetTree(field: WorldField, x: number, z: number, nearRide: (x: number, z: number, margin: number) => boolean): boolean {
  if (nearRide(x, z, RIDE_STREET)) return false;
  let best: { kind: number; box: { minX: number; minZ: number; maxX: number; maxZ: number } } | null = null, bestD = Infinity;
  for (const line of field.streetsIn(x - 8, z - 8, x + 8, z + 8)) {
    if (line.rail || line.bridge || line.kind >= RoadKind.Service) continue;
    for (let i = 1; i < line.x.length; i++) {
      const ax = line.x[i - 1], az = line.z[i - 1], dx = line.x[i] - ax, dz = line.z[i] - az, l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)), d = Math.hypot(ax + dx * t - x, az + dz * t - z) - line.width / 2;
      if (d < bestD) { bestD = d; best = line; }
    }
  }
  if (!best || best.kind <= RoadKind.Secondary) return false;
  const cx = (best.box.minX + best.box.maxX) / 2, cz = (best.box.minZ + best.box.maxZ) / 2;
  return hash(Math.floor(cx / STREET_DISTRICT), Math.floor(cz / STREET_DISTRICT), 0x51ee7) < STREET_SLIM_SHARE;
}

// ─── shared helpers ─────────────────────────────────────────────────

function hash(a: number, b: number, seed = 0): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x2f6b3c1d);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}
const TOWN_COVER = new Set<number>([AreaKind.Residential, AreaKind.Commercial, AreaKind.Industrial, AreaKind.Paved]);
/** Open country where tree lines stand: unmapped, fields, grass, scrub, wetland, orchards, vineyards. */
const OPEN_COVER = new Set<number>([AreaKind.None, AreaKind.Farmland, AreaKind.Grass, AreaKind.Scrub, AreaKind.Wetland, AreaKind.Orchard, AreaKind.Vineyard]);
/** Every street's sidewalk band counts as paving (in the country: its mown verge). */
const EVERYWHERE = () => true;
/** Ground already taken (trees, shrubs): discs in a hashed grid. */
class Room {
  private readonly cells = new Map<number, number[]>();
  private widest = 0;
  private key(i: number, j: number) { return (i + 32768) * 65536 + (j + 32768); }
  add(x: number, z: number, r: number) {
    const k = this.key(Math.floor(x / 8), Math.floor(z / 8));
    let list = this.cells.get(k); if (!list) this.cells.set(k, list = []);
    list.push(x, z, r); this.widest = Math.max(this.widest, r);
  }
  free(x: number, z: number, r: number): boolean {
    const reach = r + this.widest;
    for (let i = Math.floor((x - reach) / 8); i <= Math.floor((x + reach) / 8); i++) for (let j = Math.floor((z - reach) / 8); j <= Math.floor((z + reach) / 8); j++) {
      const list = this.cells.get(this.key(i, j));
      if (list) for (let k = 0; k < list.length; k += 3) if (Math.hypot(list[k] - x, list[k + 1] - z) < r + list[k + 2]) return false;
    }
    return true;
  }
}
/** Houses, waterways and fields per 256 m cell, built once per route world. */
const INDEX_CELL = 256;
interface WorldIndex { houses: Map<number, WorldBuilding[]>; waterways: Map<number, number[]>; fields: Map<number, WorldArea[]> }
const indexes = new WeakMap<RouteWorld, WorldIndex>();
const cellKey = (i: number, j: number) => (i + 32768) * 65536 + (j + 32768);
function worldIndex(world: RouteWorld): WorldIndex {
  let index = indexes.get(world);
  if (index) return index;
  index = { houses: new Map(), waterways: new Map(), fields: new Map() };
  const add = <T>(map: Map<number, T[]>, item: T, pts: readonly number[], pad: number) => {
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < pts.length; i += 2) { minX = Math.min(minX, pts[i]); maxX = Math.max(maxX, pts[i]); minZ = Math.min(minZ, pts[i + 1]); maxZ = Math.max(maxZ, pts[i + 1]); }
    for (let i = Math.floor((minX - pad) / INDEX_CELL); i <= Math.floor((maxX + pad) / INDEX_CELL); i++) for (let j = Math.floor((minZ - pad) / INDEX_CELL); j <= Math.floor((maxZ + pad) / INDEX_CELL); j++) {
      const k = cellKey(i, j); let list = map.get(k); if (!list) map.set(k, list = []); list.push(item);
    }
  };
  for (const b of world.buildings) if (b.kind === BuildingKind.House) add(index.houses, b, b.ring, 4);
  world.waterways.forEach((w, i) => add(index.waterways, i, w.pts, 12));
  for (const a of world.areas) if (a.kind === AreaKind.Farmland && a.rings[0]) add(index.fields, a, a.rings[0], 4);
  indexes.set(world, index);
  return index;
}
/** Items of an index over a box, each once. */
function query<T>(map: Map<number, T[]>, x0: number, z0: number, x1: number, z1: number): T[] {
  const out = new Set<T>();
  for (let i = Math.floor(x0 / INDEX_CELL); i <= Math.floor(x1 / INDEX_CELL); i++) for (let j = Math.floor(z0 / INDEX_CELL); j <= Math.floor(z1 / INDEX_CELL); j++) for (const item of map.get(cellKey(i, j)) ?? []) out.add(item);
  return [...out];
}

// ─── the chunk ──────────────────────────────────────────────────────

/** Shrubs, beds and clumps are planted within this distance of the ride only (m): beyond it they
 *  are a pixel or two, and the chunk work stays small. */
const SMALL_REACH = 220, REACH_CELL = 16;
/** The ridden street's sidewalk (not among the mapped ones) is kept clear by this much (m). */
const RIDE_SIDEWALK = 3.3;
/** House fronts: gardens this deep between the kerb and the wall get planting (m). */
const GARDEN_DEPTH = 6, GARDEN_REACH = 17;
/** Front planting per house: none, a shrub at each end of the street wall, or a thuja and a shrub. */
const GARDEN_NONE = .4, GARDEN_SHRUBS = .8;
/** Park paths: a bed every PATH_BED metres (jittered, half of them left out), BED_OFFSET beyond the path edge. */
const PATH_BED = 28, BED_OFFSET = 1.25;
/** Tree bases in parks (and less often in gardens) get a couple of grass clumps. */
const TREE_BASE_PARK = .3, TREE_BASE_GARDEN = .12;
/** Stream banks: stretches of this length, a share of them lined, trees every STREAM_SPACING. */
const STREAM_STRETCH = 160, STREAM_SHARE = .42, STREAM_SPACING = 8.5, STREAM_OFFSET = 2.4;
/** Field edges at least FIELD_EDGE long; a share of them lined (windbreak, row or hedgerow). */
const FIELD_EDGE = 70, FIELD_EDGE_SHARE = .16;
/** Trees that already stand, and the room each takes (m, times its scale). */
const TREE_ROOM: [WorldAssetKind, number][] = [["broadleaf", 1.6], ["pine", 1.3], ["poplar", 1], ["autumnTree", 1.4], ["blossomTree", 1.6], ["streetTree", 1.2], ["bush", .7]];
/** Scatter kinds that are park and garden trees (tree-base clumps). */
const BASE_TREES: WorldAssetKind[] = ["broadleaf", "autumnTree", "blossomTree", "poplar"];

/**
 * Rule-based planting for a real-world chunk: house fronts, park path beds, tree bases, stream
 * banks and field edges. `existing` is the chunk's scatter so far (land-cover trees, bushes).
 */
export function plantChunk(field: WorldField, ctx: PlantingContext, existing: Partial<Record<WorldAssetKind, ArrayLike<number>>>): Planting {
  const { x0, z0, size, classes } = ctx, x1 = x0 + size, z1 = z0 + size, N = Math.round(Math.sqrt(classes.length)), cell = size / N;
  const cover = (x: number, z: number) => classes[Math.min(N - 1, Math.max(0, Math.floor((z - z0) / cell))) * N + Math.min(N - 1, Math.max(0, Math.floor((x - x0) / cell)))];
  const inChunk = (x: number, z: number) => x >= x0 && x < x1 && z >= z0 && z < z1;
  const town = (x: number, z: number) => TOWN_COVER.has(cover(x, z)) || (ctx.urban?.(x, z) ?? 0) > .5;
  const room = new Room(), out: Planting = {};
  // Where the ride passes within SMALL_REACH: a coarse mask over the chunk.
  const M = Math.ceil(size / REACH_CELL), seen = new Uint8Array(M * M), cells = Math.ceil(SMALL_REACH / REACH_CELL);
  let lastX = Infinity, lastZ = Infinity;
  for (const p of ctx.ride) {
    if (p.x < x0 - SMALL_REACH || p.x > x1 + SMALL_REACH || p.z < z0 - SMALL_REACH || p.z > z1 + SMALL_REACH || Math.hypot(p.x - lastX, p.z - lastZ) < REACH_CELL) continue;
    lastX = p.x; lastZ = p.z;
    const ci = Math.floor((p.x - x0) / REACH_CELL), cj = Math.floor((p.z - z0) / REACH_CELL);
    for (let j = Math.max(0, cj - cells); j <= Math.min(M - 1, cj + cells); j++) for (let i = Math.max(0, ci - cells); i <= Math.min(M - 1, ci + cells); i++)
      if ((i - ci) ** 2 + (j - cj) ** 2 <= cells * cells) seen[j * M + i] = 1;
  }
  const visible = (x: number, z: number) => seen[Math.min(M - 1, Math.max(0, Math.floor((z - z0) / REACH_CELL))) * M + Math.min(M - 1, Math.max(0, Math.floor((x - x0) / REACH_CELL)))] === 1;
  for (const [kind, r] of TREE_ROOM) { const rec = existing[kind]; if (rec) for (let i = 0; i < rec.length; i += 8) room.add(rec[i], rec[i + 2], r * rec[i + 4]); }
  /** Ground a plant may take: in the chunk, not paved (streets, paths, sidewalks), not the ride,
   *  not in a building or water, not on a stream, level enough; `clear` metres from paving. */
  const open = (x: number, z: number, clear: number, rideMargin = RIDE_SIDEWALK + clear) => inChunk(x, z) && cover(x, z) !== AreaKind.Water
    && ctx.rideEdge(x, z, rideMargin + 1) >= rideMargin && field.pavedEdge(x, z, clear + 2, EVERYWHERE) >= clear && field.roadEdge(x, z, clear + 2) >= Math.min(clear, .5)
    && field.streamEdge(x, z, 3) >= 1 && !field.inBuilding(x, z) && field.waterLevelAt(x, z) === undefined;
  /** Distance from a point to the kerb of the nearest street, the ridden one included. */
  const kerb = (x: number, z: number, reach: number) => Math.min(field.carriagewayEdge(x, z, reach), ctx.rideEdge(x, z, reach));
  /** A plant of a kind, or of a species drawn as a variant of one, seated on the chunk's surface. */
  const put = (species: WorldAssetKind | Variant, x: number, z: number, scale: number, r: number, embed = .04) => {
    const s = ctx.surface(x, z);
    if (s.ny < .8) return false;
    const v = typeof species === "string" ? null : species, kind = v ? v.kind : species as WorldAssetKind, w = scale * (v?.w ?? 1);
    const h = hash(Math.round(x * 3), Math.round(z * 3), 0x9a7);
    (out[kind] ??= []).push(x, s.y - embed, z, h * Math.PI * 2, w, scale * (v?.h ?? 1) * (.92 + hash(Math.round(z * 3), Math.round(x * 3), 7) * .16), w, (.9 + hash(Math.round(x * 5), Math.round(z * 5), 11) * .2) * (v?.tone ?? 1));
    room.add(x, z, r * w); return true;
  };

  // House fronts: planting at both ends of the street wall of a house behind a front garden.
  for (const b of query(worldIndex(field.world).houses, x0, z0, x1, z1)) {
    const r = b.ring, m = r.length / 2;
    let cx = 0, cz = 0, signed = 0;
    for (let i = 0; i < m; i++) { const j = (i + 1) % m; cx += r[i * 2]; cz += r[i * 2 + 1]; signed += r[i * 2] * r[j * 2 + 1] - r[j * 2] * r[i * 2 + 1]; }
    cx /= m; cz /= m;
    const pick = hash(b.seed, 71);
    if (!inChunk(cx, cz) || pick < GARDEN_NONE || !visible(cx, cz)) continue;
    // The street wall: the longest-enough wall whose outward side comes closer to a carriageway.
    const flip = signed > 0 ? 1 : -1;
    let front: { ax: number; az: number; tx: number; tz: number; nx: number; nz: number; len: number; d: number } | null = null;
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m, ax = r[i * 2], az = r[i * 2 + 1], len = Math.hypot(r[j * 2] - ax, r[j * 2 + 1] - az);
      if (len < 4.5) continue;
      const tx = (r[j * 2] - ax) / len, tz = (r[j * 2 + 1] - az) / len, nx = tz * flip, nz = -tx * flip, mx = ax + tx * len / 2, mz = az + tz * len / 2;
      const d = kerb(mx, mz, GARDEN_REACH + .5);
      if (d < GARDEN_DEPTH || d > GARDEN_REACH || kerb(mx + nx * 2.5, mz + nz * 2.5, GARDEN_REACH) > d - 1.8) continue;
      if (!front || d < front.d) front = { ax, az, tx, tz, nx, nz, len, d };
    }
    if (!front) continue;
    const { ax, az, tx, tz, nx, nz, len } = front;
    for (const end of [0, 1]) {
      const along = end ? len - .85 : .85, thuja = pick >= GARDEN_SHRUBS && end === (b.seed & 1), gap = thuja ? 1.05 : .8;
      const x = ax + tx * along + nx * gap, z = az + tz * along + nz * gap, scale = thuja ? .75 + hash(b.seed, 73) * .3 : .8 + hash(b.seed, 74 + end) * .35;
      if (!open(x, z, 1.2) || field.inBuilding(x - nx * .45, z - nz * .45) || !room.free(x, z, .5)) continue;
      put(thuja ? THUJA : "bush", x, z, scale, thuja ? 1.1 : .7);
    }
  }

  // Park paths: a small bed beside the path now and then, clear of junctions and other paving.
  for (const line of field.streetsIn(x0, z0, x1, z1)) {
    if (line.rail || line.bridge || line.kind < RoadKind.Path || line.kind === RoadKind.Steps || line.x.length < 2) continue;
    // The path's painted edge (footpaths 3 m, cycle tracks 3 m), so the bed stands beside the paint.
    const half = pathHalf(line), seed = hash(Math.round(line.x[0] * 5), Math.round(line.z[0] * 5), 0xbed);
    for (let i = 1, d = 0, next = PATH_BED * (.5 + seed); i < line.x.length; i++) {
      const ax = line.x[i - 1], az = line.z[i - 1], len = Math.hypot(line.x[i] - ax, line.z[i] - az);
      if (len < 1e-6) continue;
      const tx = (line.x[i] - ax) / len, tz = (line.z[i] - az) / len;
      for (; next <= d + len; next += PATH_BED * (.8 + hash(Math.round(next), i, 0xbee) * .4)) {
        const t = next - d, k = Math.round(next), roll = hash(k, Math.round(seed * 1e6), 0xb0d);
        if (roll > .5) continue;
        const side = roll < .25 ? 1 : -1, nx = -tz * side, nz = tx * side, px = ax + tx * t, pz = az + tz * t;
        const bx = px + nx * (half + BED_OFFSET), bz = pz + nz * (half + BED_OFFSET), c = cover(bx, bz);
        if (!inChunk(bx, bz) || !visible(bx, bz)) continue;
        if (c !== AreaKind.Park && c !== AreaKind.Cemetery && !(c === AreaKind.Grass && town(bx, bz))) continue;
        // The bed's ends and back must be as clear: nothing else paved near (no junction), nothing standing.
        if (!open(bx, bz, BED_OFFSET - .15) || !open(bx + tx * 1.2, bz + tz * 1.2, BED_OFFSET - .15) || !open(bx - tx * 1.2, bz - tz * 1.2, BED_OFFSET - .15) || !room.free(bx, bz, 1.4)) continue;
        const style = hash(k, 5, 0xb1d);
        if (style < .55) {
          // Two or three shrubs in a row, plants in front of them.
          const count = style < .3 ? 3 : 2;
          for (let s = 0; s < count; s++) { const o = (s - (count - 1) / 2) * .95; put("bush", bx + tx * o + nx * .15, bz + tz * o + nz * .15, .62 + hash(k, s, 3) * .25, .45); }
          for (let s = 0; s < count - 1; s++) { const o = (s - (count - 2) / 2) * .95; put("grass", bx + tx * o - nx * .5, bz + tz * o - nz * .5, 1 + hash(k, s, 4) * .5, .2, .03); }
        } else for (let s = 0; s < 3; s++) {
          // A strip of clumps along the path edge.
          const o = (s - 1) * .8 + (hash(k, s, 6) - .5) * .3;
          put("grass", bx + tx * o - nx * .35, bz + tz * o - nz * .35, .9 + hash(k, s, 8) * .5, .2, .03);
        }
      }
      d += len;
    }
  }

  // Tree bases: a couple of clumps round some park and garden trees.
  for (const kind of BASE_TREES) {
    const rec = existing[kind];
    if (rec) for (let i = 0; i < rec.length; i += 8) {
      const x = rec[i], z = rec[i + 2], c = cover(x, z), roll = hash(Math.round(x * 3), Math.round(z * 3), 0xba5e);
      if (!visible(x, z) || roll > (c === AreaKind.Park || c === AreaKind.Cemetery ? TREE_BASE_PARK : c === AreaKind.Residential ? TREE_BASE_GARDEN : 0)) continue;
      for (let s = 0; s < 2 + (roll < .08 ? 1 : 0); s++) {
        const a = roll * 40 + s * 2.4, r = (kind === "poplar" ? .75 : .5) * rec[i + 4] + .25 + hash(s, Math.round(x), 0xc1) * .25, px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
        if (open(px, pz, .4)) put("grass", px, pz, .8 + hash(s, Math.round(z), 0xc2) * .5, 0, .03);
      }
    }
  }

  // Stream banks out of town: lines of willows (broadleaf), rounded trees or poplars.
  const index = worldIndex(field.world);
  for (const w of query(index.waterways, x0, z0, x1, z1)) {
    const line = field.world.waterways[w], pts = line.pts;
    for (let i = 2, d = 0; i < pts.length; i += 2) {
      const ax = pts[i - 2], az = pts[i - 1], len = Math.hypot(pts[i] - ax, pts[i + 1] - az);
      if (len < 1e-6) continue;
      const tx = (pts[i] - ax) / len, tz = (pts[i + 1] - az) / len;
      for (let s = Math.ceil(d / STREAM_SPACING) * STREAM_SPACING; s < d + len; s += STREAM_SPACING) {
        const stretch = Math.floor(s / STREAM_STRETCH), pick = hash(w, stretch, 0x57e);
        if (pick > STREAM_SHARE) continue;
        const kind = hash(w, stretch, 0x5a) < .3 ? "poplar" : hash(w, stretch, 0x5b) < .3 ? ROUNDED : "broadleaf";
        for (const side of pick < STREAM_SHARE * .25 ? [1, -1] : [hash(w, stretch, 0x5c) < .5 ? 1 : -1]) {
          const k = Math.round(s), jitter = (hash(k, side, 0x5d) - .5) * 1.4, off = line.width / 2 + STREAM_OFFSET + hash(k, side, 0x5e) * .6;
          const x = ax + tx * (s - d + jitter) - tz * side * off, z = az + tz * (s - d + jitter) + tx * side * off;
          if (!inChunk(x, z) || !OPEN_COVER.has(cover(x, z)) || town(x, z) || !open(x, z, 3, 4) || field.streamEdge(x, z, 3) < 1.4 || !room.free(x, z, 1)) continue;
          put(kind, x, z, kind === "poplar" ? .85 + hash(k, side, 0x5f) * .3 : .9 + hash(k, side, 0x60) * .4, 1.2, .05);
        }
      }
      d += len;
    }
  }

  // Field edges: some boundaries of farmland carry a windbreak of poplars, a row of broadleaf
  // trees or a hedgerow. Planted on the boundary itself from its canonical end, so the field on
  // either side plants the same spots (kept once).
  const planted = new Set<number>();
  for (const area of query(index.fields, x0, z0, x1, z1)) {
    const ring = area.rings[0], m = ring.length / 2;
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m;
      let ax = ring[i * 2], az = ring[i * 2 + 1], bx = ring[j * 2], bz = ring[j * 2 + 1];
      if (ax > bx || (ax === bx && az > bz)) [ax, az, bx, bz] = [bx, bz, ax, az];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < FIELD_EDGE || Math.max(ax, bx) < x0 - 4 || Math.min(ax, bx) > x1 + 4 || Math.max(az, bz) < z0 - 4 || Math.min(az, bz) > z1 + 4) continue;
      const key = [Math.round(ax), Math.round(az), Math.round(bx), Math.round(bz)], pick = hash(key[0] * 7 + key[2], key[1] * 13 + key[3], 0xf1e1d);
      if (pick > FIELD_EDGE_SHARE) continue;
      const style = hash(key[0], key[3], 0xf1e2), tx = (bx - ax) / len, tz = (bz - az) / len;
      const spacing = style < .35 ? 7 : style < .7 ? 10 : 3.2;
      for (let s = spacing / 2, n = 0; s < len; s += spacing, n++) {
        const k = Math.round(s * 10), jitter = (hash(key[0] + k, key[1], 0xf1e3) - .5) * .8;
        const x = ax + tx * s - tz * jitter, z = az + tz * s + tx * jitter, id = Math.round(x * 2) * 131071 + Math.round(z * 2);
        if (!inChunk(x, z) || planted.has(id)) continue;
        planted.add(id);
        const hedge = style >= .7, tree = !hedge || n % 5 === 2;
        const kind = style < .35 ? "poplar" : !tree ? "bush" : hash(key[2], key[1], 0xf1e4) < .3 ? ROUNDED : "broadleaf";
        if (!OPEN_COVER.has(cover(x, z)) || town(x, z) || !open(x, z, tree ? 3 : 2, 4) || !room.free(x, z, tree ? 1 : .5)) continue;
        put(kind, x, z, kind === "bush" ? 1.1 + hash(k, key[0], 0xf1e5) * .5 : kind === "poplar" ? .85 + hash(k, key[1], 0xf1e6) * .3 : .9 + hash(k, key[2], 0xf1e7) * .45, tree ? 1.2 : .6, .05);
      }
    }
  }
  return out;
}
