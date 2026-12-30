// Fortifications on their mapped lines and footprints (`RouteWorld.forts`, read by tags alone in
// `server/fortifications.ts`), by rule for any town. Walls are low-poly battered stone swept along
// the mapped line: a sloped outer face on a darker weathered base, a slightly lighter parapet
// under a flat coping (ref.png's quay wall and its pillars), following the ground sample by sample
// and sunk into it, never hanging. A wall stops wherever a street, a path, the ride, a building or
// water crosses its line (a gate between two piers). Where the line turns sharply outward (a
// bastion's point) the salient is mitred sharp with light quoins, and a tall wall carries a
// sentry turret there. Kinds (OSM, the lower side on the right of the line):
//  - retaining walls in a fortress are escarps: the face toward the lower side rising
//    RETAIN_HEIGHT above it, the parapet, and behind it the rampart walk and its grassed earth
//    slope down to the ground, as deep as the ground there is free (else solid masonry);
//  - city walls: a battered curtain wall with a parapet over its wall walk;
//  - walls in a fortress: two faces and a coping.
// Near (chunks within FORT_DISTANCE): the full profile, merged per chunk (`ChunkWorldLayers.forts`).
// Far: the same walls as a simple prism every FAR_EVERY samples (`fortsFar`). Towers, walls
// mapped as areas and the buildings inside a fortress keep their mapped footprints, in its stone,
// with the chunk's buildings. Runs in the terrain worker as part of `WorldField`.
//
// Only function declarations, classes and types are imported from worldField.ts and landmarks.ts
// (they import this module too): they are safe to use once the chunk work runs.
import { BuildingKind, FortPart, FortWallKind, RoadKind, RoofShape, type FortBlock, type FortWall, type WorldBuilding } from "@shared/routeWorld";
import { SegmentGrid, addBox, addCornice, orientedBox, orientedTri, pathHalf, type MeshBuilder, type WorldField } from "./worldField";
import { clockTower } from "./landmarks";
import { earcut } from "./earcut";

type Color = [number, number, number];
type Vec3 = [number, number, number];
const hash = (a: number, b = 0) => { let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1); h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); return ((h ^ (h >>> 13)) >>> 0) / 4294967296; };
const linear = (c: number) => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
const rgb = (hex: number): Color => [linear(((hex >> 16) & 255) / 255), linear(((hex >> 8) & 255) / 255), linear((hex & 255) / 255)];
const shade = (c: Color, k: number): Color => [c[0] * k, c[1] * k, c[2] * k];

/** Chunks nearer than this show the full walls, farther ones the far prism (m, chunk distance as
 *  `ChunkedTerrain` measures it). */
export const FORT_DISTANCE = 600;

// ─── palette ─────────────────────────────────────────────────────────
/** Warm light limestone (ref.png's quay wall and pillars): the face, a darker weathered base, a
 *  lighter parapet, quoins and piers, the lightest coping; ramparts grassed in the land cover's
 *  grass; turret caps and tower roofs in the region's tile. */
const STONE = rgb(0xd2bf9c), BASE = rgb(0x9a8b74), PARAPET = rgb(0xdecdae), QUOIN = rgb(0xe4d6bb), COPING = rgb(0xebe2d0);
const RAMPART = rgb(0x70a448), TILE = rgb(0xa9624c);
/** Renders of the buildings inside a fortress: pale limestone and ochre washes. */
const FORT_RENDERS = [0xe6d8bd, 0xdccbab, 0xead3a4, 0xd9cdb8];

// ─── wall profiles ───────────────────────────────────────────────────
/** Samples along a wall at most this far apart (m); every FAR_EVERY-th one (and every corner) is
 *  a far sample. A turn sharper than CORNER is a corner (quoins, a far sample); sharper than
 *  HAIRPIN the wall ends there and starts again (rad). Mapped vertices closer than MIN_EDGE merge (m). */
const SAMPLE = 10, FAR_EVERY = 3, CORNER = 20 * Math.PI / 180, HAIRPIN = 140 * Math.PI / 180, MIN_EDGE = .5;
/** Retaining walls (escarps): face height above the lower side, parapet over the walk, parapet
 *  thickness, batter (m out per m of height), weathered base band (m). */
const RETAIN_HEIGHT = 6, PARAPET_RISE = 1.1, PARAPET_THICK = .7, BATTER = .16, BASE_BAND = 1.1;
/** The rampart behind: walk width (parapet included), earth slope (m run per m fall), deepest
 *  rampart; less room than RAMPART_MIN, or a slope squeezed steeper than STEEP, is solid masonry. */
const WALK = 3, SLOPE = 1.3, RAMPART_REACH = 16, RAMPART_MIN = 2.2, STEEP = .7;
/** Free walls: height, half thickness, lean of each face (m per m). */
const WALL_HEIGHT = 2.4, WALL_HALF = .3, WALL_LEAN = .02;
/** City walls: height, half thickness at the walk, outer batter, parapet rise, base bands (m). */
const CITY_HEIGHT = 8, CITY_HALF = 1.2, CITY_BATTER = .1, CITY_PARAPET = 1.4, CITY_BASE = 1.4;
/** Coping: thickness and overhang (m). The foot sinks this far under the lowest ground near it. */
const COPE = .22, COPE_OUT = .1, FOOT_SINK = .5;
/** Gates: a wall stops within GATE_CLEAR of a painted street or path, RIDE_CLEAR of the ride's
 *  asphalt, over water and in buildings, probed every STEP along it (its edges to REFINE), the
 *  opening widened by GATE_PAD; pieces shorter than MIN_RUN between gates are left out (m). */
const STEP = 2, REFINE = .3, GATE_CLEAR = .6, RIDE_CLEAR = 1.5, GATE_PAD = .3, MIN_RUN = 3;
/** The room behind an escarp is probed this often (m). Footprints and street surfaces near walls are gridded this fine (m). */
const PROBE = 2, BUILDING_CELL = 16, SURFACE_CELL = 8;
/** Gate piers: half size along the wall, rise above the coping, cap (m). */
const PIER_HALF = .75, PIER_RISE = .55, PIER_CAP = .22;
/** Salients: quoin width along each face; a sentry turret on a salient of a wall at least
 *  TURRET_HEIGHT tall turning at least TURRET_TURN, one per TURRET_SPACING of a wall (m, rad). */
const QUOIN_WIDTH = .9, TURRET_TURN = 50 * Math.PI / 180, TURRET_HEIGHT = 5, TURRET_SPACING = 60, TURRET_R = .8;
/** Vegetation and props keep clear of a retaining wall from CLEAR_LOW out on its face side to
 *  CLEAR_HIGH behind (its rampart), and of other walls by CLEAR_FREE beyond their faces (m). */
const CLEAR_LOW = 2, CLEAR_HIGH = 13, CLEAR_FREE = 1;
/** Towers: height range and rule (see `tower`), largest footprint side taken as a tower, merlon
 *  width and gap, parapet rise (m). Wall blocks: default height (m). */
const TOWER_MIN = 6, TOWER_MAX = 16, TOWER_BASE = 3, TOWER_RISE = 1.6, TOWER_SIDE = 28, MERLON = 1.1, CRENEL = .9, MERLON_RISE = 1.1, BLOCK_HEIGHT = 8;
/** Buildings inside a fortress up to this height (m) with a near-rectangular footprint take a hip roof. */
const FORT_HIP = 14;

/** A point along a wall: position, arc length, the mitre vector (the right normal, the lower side,
 *  scaled to keep offsets parallel through a corner), the signed turn (< 0 toward the left: the
 *  face side is a salient). */
export interface Station { x: number; z: number; s: number; mx: number; mz: number; turn: number }
/** A run of a wall between hairpins, with the deepest rampart each station allows (corners). */
export interface WallPiece { st: Station[]; length: number; cap: Float32Array; /** Per station, once found (`site`). */ sites?: (Site | undefined)[] }
/** What stands about a station, whatever the ground: the room behind it (m) and whether each face
 *  meets paved ground at its foot (it stays plumb, not leaning out onto a street or path). */
interface Site { room: number; plumbRight: boolean; plumbLeft: boolean }
interface Prepared { wall: FortWall; pieces: WallPiece[]; minX: number; minZ: number; maxX: number; maxZ: number; seed: number; runs: ([number, number][] | undefined)[]; turrets: Set<number>[] }
/** A cross-section: (u, y) pairs, u out along the mitre (toward the lower side), anticlockwise
 *  round the wall's body from its outer foot; a colour per edge; the far prism's points likewise. */
interface Section { pts: number[]; colors: Color[]; far: number[]; farColors: Color[]; top: number; walk: number; foot: number }

/** A flat convex polygon wound to face `toward`. */
function face(out: MeshBuilder, pts: Vec3[], color: Color, toward: Vec3) {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; nx += (a[1] - b[1]) * (a[2] + b[2]); ny += (a[2] - b[2]) * (a[0] + b[0]); nz += (a[0] - b[0]) * (a[1] + b[1]); }
  const l = Math.hypot(nx, ny, nz);
  if (l < 1e-9) return;
  nx /= l; ny /= l; nz /= l;
  if (nx * toward[0] + ny * toward[1] + nz * toward[2] < 0) { nx = -nx; ny = -ny; nz = -nz; }
  const ids = pts.map(q => out.vertex(q[0], q[1], q[2], nx, ny, nz, ...color));
  for (let k = 1; k + 1 < ids.length; k++) orientedTri(out, ids[0], ids[k], ids[k + 1], [nx, ny, nz]);
}

/**
 * A mapped wall line as pieces (split at hairpins) of stations at most SAMPLE apart: every mapped
 * vertex, mitred, and points between. `cap` limits the rampart depth at and near corners so the
 * offset lines behind never fold over.
 */
export function wallPieces(pts: readonly number[]): WallPiece[] {
  const v: number[] = [];
  for (let i = 0; i < pts.length; i += 2) if (!v.length || Math.hypot(pts[i] - v[v.length - 2], pts[i + 1] - v[v.length - 1]) >= MIN_EDGE) v.push(pts[i], pts[i + 1]);
  const n = v.length / 2, pieces: WallPiece[] = [];
  if (n < 2) return pieces;
  const dir = (i: number): [number, number] => { const dx = v[i * 2 + 2] - v[i * 2], dz = v[i * 2 + 3] - v[i * 2 + 1], l = Math.hypot(dx, dz) || 1; return [dx / l, dz / l]; };
  let st: Station[] = [], s = 0;
  const close = () => { if (st.length >= 2) pieces.push(piece(st)); st = []; s = 0; };
  for (let i = 0; i + 1 < n; i++) {
    const d = dir(i), len = Math.hypot(v[i * 2 + 2] - v[i * 2], v[i * 2 + 3] - v[i * 2 + 1]);
    // The right of a line running along (tx, tz), x east and z south: (-tz, tx).
    let mx = -d[1], mz = d[0], turn = 0;
    if (i > 0) {
      const a = dir(i - 1), cross = a[0] * d[1] - a[1] * d[0];
      turn = Math.atan2(cross, a[0] * d[0] + a[1] * d[1]);
      if (Math.abs(turn) > HAIRPIN) { st.push({ x: v[i * 2], z: v[i * 2 + 1], s, mx: -a[1], mz: a[0], turn: 0 }); close(); turn = 0; }
      else if (Math.abs(turn) > 1e-4) {
        // Mitre: the sum of the two normals over its squared half length (1 / cos of half the turn).
        const sx = -a[1] - d[1], sz = a[0] + d[0], k = 2 / (sx * sx + sz * sz);
        mx = sx * k; mz = sz * k;
      }
    }
    const steps = Math.max(1, Math.ceil(len / SAMPLE));
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      st.push(k === 0 ? { x: v[i * 2], z: v[i * 2 + 1], s: s + len * t, mx, mz, turn } : { x: v[i * 2] + (v[i * 2 + 2] - v[i * 2]) * t, z: v[i * 2 + 1] + (v[i * 2 + 3] - v[i * 2 + 1]) * t, s: s + len * t, mx: -d[1], mz: d[0], turn: 0 });
    }
    s += len;
  }
  const last = dir(n - 2);
  st.push({ x: v[n * 2 - 2], z: v[n * 2 - 1], s, mx: -last[1], mz: last[0], turn: 0 });
  close();
  return pieces;
}
function piece(st: Station[]): WallPiece {
  const cap = new Float32Array(st.length).fill(RAMPART_REACH);
  for (let i = 1; i + 1 < st.length; i++) {
    const t = Math.abs(st[i].turn);
    if (t < 1e-4) continue;
    // Offsets on the inner side of a turn meet those of the next station after len / tan(turn/2);
    // on the outer side they reach out by 1 / cos(turn/2).
    const near = Math.min(st[i].s - st[i - 1].s, st[i + 1].s - st[i].s);
    cap[i] = Math.min(cap[i], .9 * near / Math.max(Math.tan(t / 2), 1e-3), RAMPART_REACH * Math.cos(t / 2));
  }
  // Deep again only gradually away from a corner.
  for (let i = 1; i < st.length; i++) cap[i] = Math.min(cap[i], cap[i - 1] + .8 * (st[i].s - st[i - 1].s));
  for (let i = st.length - 2; i >= 0; i--) cap[i] = Math.min(cap[i], cap[i + 1] + .8 * (st[i + 1].s - st[i].s));
  return { st, length: st[st.length - 1].s, cap };
}

/** The station at arc length `s` along a piece (a plain normal between stations). */
function stationAt(p: WallPiece, s: number, from = 0): { st: Station; cap: number; k: number } {
  const st = p.st;
  let k = Math.max(0, Math.min(from, st.length - 2));
  while (k > 0 && st[k].s > s) k--;
  while (k + 2 < st.length && st[k + 1].s <= s) k++;
  const a = st[k], b = st[k + 1];
  if (Math.abs(s - a.s) < 1e-3) return { st: a, cap: p.cap[k], k };
  if (Math.abs(s - b.s) < 1e-3) return { st: b, cap: p.cap[k + 1], k };
  const t = (s - a.s) / Math.max(1e-6, b.s - a.s), dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1;
  return { st: { x: a.x + dx * t, z: a.z + dz * t, s, mx: -dz / l, mz: dx / l, turn: 0 }, cap: p.cap[k] + (p.cap[k + 1] - p.cap[k]) * t, k };
}

export class Fortifications {
  private prepared: Prepared[] | null = null;
  private clear: SegmentGrid | null = null;
  private outlines: { ring: readonly number[]; minX: number; minZ: number; maxX: number; maxZ: number }[] = [];
  /** Footprints about the walls on a fine grid (cell BUILDING_CELL): the gate and rampart probes ask
   *  it many times per metre of wall. */
  private readonly footprints = new Map<number, { ring: readonly number[]; minX: number; minZ: number; maxX: number; maxZ: number }[]>();
  /** Street, path, rail and bridge segments about the walls on a fine grid (cell SURFACE_CELL):
   *  ends and half width of their surface (`surface`). */
  private readonly surfaces = new Map<number, number[]>();
  private readonly segs: number[] = [];
  private readonly probe = { edge: 0, d: 0, y: 0, half: 0, tag: 0, t: 0 };
  constructor(private readonly field: WorldField) {}

  private walls(): Prepared[] {
    if (this.prepared) return this.prepared;
    const clear = this.clear = new SegmentGrid(48), forts = this.field.world.forts;
    this.outlines = (forts?.outlines ?? []).map(ring => { let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity; for (let k = 0; k < ring.length; k += 2) { minX = Math.min(minX, ring[k]); maxX = Math.max(maxX, ring[k]); minZ = Math.min(minZ, ring[k + 1]); maxZ = Math.max(maxZ, ring[k + 1]); } return { ring, minX, minZ, maxX, maxZ }; });
    this.prepared = (forts?.walls ?? []).map((wall, i) => {
      let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
      for (let k = 0; k < wall.pts.length; k += 2) { minX = Math.min(minX, wall.pts[k]); maxX = Math.max(maxX, wall.pts[k]); minZ = Math.min(minZ, wall.pts[k + 1]); maxZ = Math.max(maxZ, wall.pts[k + 1]); }
      const pieces = wallPieces(wall.pts), retaining = wall.kind === FortWallKind.Retaining;
      // A retaining wall's body lies mostly behind its line (the rampart): the clear band is
      // centred there. Tag 0: the vegetation clearance.
      const off = retaining ? (CLEAR_LOW - CLEAR_HIGH) / 2 : 0, half = retaining ? (CLEAR_LOW + CLEAR_HIGH) / 2 : (wall.kind === FortWallKind.CityWall ? CITY_HALF + CITY_BATTER * CITY_HEIGHT : WALL_HALF) + CLEAR_FREE;
      for (const p of pieces) for (let k = 1; k < p.st.length; k++) {
        const a = p.st[k - 1], b = p.st[k], l = Math.hypot(b.x - a.x, b.z - a.z) || 1, nx = -(b.z - a.z) / l, nz = (b.x - a.x) / l;
        clear.add(a.x + nx * off, a.z + nz * off, 0, b.x + nx * off, b.z + nz * off, 0, half, 0);
      }
      // Sentry turrets: on salients of tall walls, the sharpest first, TURRET_SPACING apart.
      const tall = wall.kind !== FortWallKind.Wall && (wall.height ?? (retaining ? RETAIN_HEIGHT : CITY_HEIGHT)) >= TURRET_HEIGHT;
      const turrets = pieces.map(p => {
        const chosen = new Set<number>();
        if (!tall) return chosen;
        // Outer salients only: the line turning left, away from its outer (right) face.
        const salients = p.st.map((s, k) => ({ k, s })).filter(({ s, k }) => k > 0 && k + 1 < p.st.length && -s.turn >= TURRET_TURN).sort((a, b) => a.s.turn - b.s.turn);
        for (const c of salients) if ([...chosen].every(k => Math.abs(p.st[k].s - c.s.s) >= TURRET_SPACING)) chosen.add(c.k);
        return chosen;
      });
      return { wall, pieces, minX, minZ, maxX, maxZ, seed: Math.round(wall.pts[0] * 7) ^ Math.round(wall.pts[1] * 13) ^ i, runs: pieces.map(() => undefined), turrets };
    });
    // The footprints and street surfaces within reach of a wall, on fine grids.
    const reach = RAMPART_REACH + SAMPLE, cells = new Set<number>(), C = 64;
    for (const w of this.prepared) for (const p of w.pieces) for (const st of p.st)
      for (let i = Math.floor((st.x - reach) / C); i <= Math.floor((st.x + reach) / C); i++) for (let j = Math.floor((st.z - reach) / C); j <= Math.floor((st.z + reach) / C); j++) cells.add(i * 65536 + j);
    for (const b of this.field.world.buildings) {
      let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
      for (let k = 0; k < b.ring.length; k += 2) { minX = Math.min(minX, b.ring[k]); maxX = Math.max(maxX, b.ring[k]); minZ = Math.min(minZ, b.ring[k + 1]); maxZ = Math.max(maxZ, b.ring[k + 1]); }
      let hit = false;
      for (let i = Math.floor(minX / C); i <= Math.floor(maxX / C) && !hit; i++) for (let j = Math.floor(minZ / C); j <= Math.floor(maxZ / C) && !hit; j++) hit = cells.has(i * 65536 + j);
      if (!hit) continue;
      const entry = { ring: b.ring, minX, minZ, maxX, maxZ };
      for (let i = Math.floor(minX / BUILDING_CELL); i <= Math.floor(maxX / BUILDING_CELL); i++) for (let j = Math.floor(minZ / BUILDING_CELL); j <= Math.floor(maxZ / BUILDING_CELL); j++) {
        const key = i * 65536 + j, list = this.footprints.get(key);
        if (list) list.push(entry); else this.footprints.set(key, [entry]);
      }
    }
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const w of this.prepared) { minX = Math.min(minX, w.minX); minZ = Math.min(minZ, w.minZ); maxX = Math.max(maxX, w.maxX); maxZ = Math.max(maxZ, w.maxZ); }
    if (this.prepared.length) for (const line of this.field.streetsIn(minX - reach, minZ - reach, maxX + reach, maxZ + reach)) {
      // The half width each is painted or built at: bridges with their parapets, rails their ballast.
      const half = line.bridge ? line.width / 2 + .4 : line.rail ? 1.8 : line.kind < RoadKind.Path && !line.unpaved ? line.width / 2 : pathHalf(line);
      for (let k = 1; k < line.x.length; k++) {
        const ax = line.x[k - 1], az = line.z[k - 1], bx = line.x[k], bz = line.z[k];
        if (!cells.has(Math.floor((ax + bx) / 2 / C) * 65536 + Math.floor((az + bz) / 2 / C))) continue;
        const id = this.segs.length / 5, pad = half;
        this.segs.push(ax, az, bx, bz, half);
        for (let i = Math.floor((Math.min(ax, bx) - pad) / SURFACE_CELL); i <= Math.floor((Math.max(ax, bx) + pad) / SURFACE_CELL); i++) for (let j = Math.floor((Math.min(az, bz) - pad) / SURFACE_CELL); j <= Math.floor((Math.max(az, bz) + pad) / SURFACE_CELL); j++) {
          const key = i * 65536 + j, list = this.surfaces.get(key);
          if (list) list.push(id); else this.surfaces.set(key, [id]);
        }
      }
    }
    return this.prepared;
  }

  /** Distance outside the nearest street, path, rail or bridge surface about the walls (negative on
   *  one), at most `reach`. */
  private surface(x: number, z: number, reach: number): number {
    let best = reach;
    const g = this.segs, r = Math.ceil(reach / SURFACE_CELL), ci = Math.floor(x / SURFACE_CELL), cj = Math.floor(z / SURFACE_CELL);
    for (let i = ci - r; i <= ci + r; i++) for (let j = cj - r; j <= cj + r; j++) for (const id of this.surfaces.get(i * 65536 + j) ?? []) {
      const o = id * 5, ax = g[o], az = g[o + 1], dx = g[o + 2] - ax, dz = g[o + 3] - az, l2 = dx * dx + dz * dz;
      const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
      best = Math.min(best, Math.hypot(ax + dx * t - x, az + dz * t - z) - g[o + 4]);
    }
    return best;
  }

  /** Whether a footprint near a wall reaches into the box. */
  private footprintIn(minX: number, minZ: number, maxX: number, maxZ: number): boolean {
    for (let i = Math.floor(minX / BUILDING_CELL); i <= Math.floor(maxX / BUILDING_CELL); i++) for (let j = Math.floor(minZ / BUILDING_CELL); j <= Math.floor(maxZ / BUILDING_CELL); j++)
      for (const b of this.footprints.get(i * 65536 + j) ?? []) if (b.maxX >= minX && b.minX <= maxX && b.maxZ >= minZ && b.minZ <= maxZ) return true;
    return false;
  }

  /** Whether (x, z) lies in a building footprint near a wall. */
  private inBuilding(x: number, z: number): boolean {
    for (const b of this.footprints.get(Math.floor(x / BUILDING_CELL) * 65536 + Math.floor(z / BUILDING_CELL)) ?? []) {
      if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
      let inside = false;
      const r = b.ring, n = r.length / 2;
      for (let i = 0, j = n - 1; i < n; j = i++) if ((r[i * 2 + 1] > z) !== (r[j * 2 + 1] > z) && x < r[j * 2] + (r[i * 2] - r[j * 2]) * (z - r[j * 2 + 1]) / (r[i * 2 + 1] - r[j * 2 + 1])) inside = !inside;
      if (inside) return true;
    }
    return false;
  }

  /** Distance outside the nearest wall's body (its rampart included), for vegetation. */
  clearance(x: number, z: number, reach = 8): number {
    if (!this.field.world.forts?.walls.length) return Infinity;
    this.walls();
    const hit = this.clear!.nearest(x, z, reach, this.probe);
    return hit.tag >= 0 ? hit.edge : Infinity;
  }

  /** Props in a chunk (packed records, x at 0 and z at 2 of every `stride`) standing in a wall's
   *  body or on its rampart are dropped: lamps, street trees and furniture placed by their own
   *  street rules, planting. */
  clearScatter(plan: { batches: Partial<Record<string, Float32Array>>; instances: number }, stride: number, x0: number, z0: number, size: number) {
    if (!this.field.world.forts?.walls.length) return;
    const m = CLEAR_HIGH + SAMPLE;
    if (!this.walls().some(w => w.maxX >= x0 - m && w.minX <= x0 + size + m && w.maxZ >= z0 - m && w.minZ <= z0 + size + m)) return;
    for (const [kind, rec] of Object.entries(plan.batches)) {
      if (!rec) continue;
      const kept: number[] = [];
      for (let i = 0; i < rec.length; i += stride) if (this.clearance(rec[i], rec[i + 2], 2) >= 0) for (let k = 0; k < stride; k++) kept.push(rec[i + k]);
      if (kept.length === rec.length) continue;
      plan.instances -= (rec.length - kept.length) / stride;
      plan.batches[kind] = Float32Array.from(kept);
    }
  }

  /** Whether (x, z) lies inside a mapped fortress. */
  inside(x: number, z: number): boolean {
    if (!this.field.world.forts?.outlines.length) return false;
    this.walls();
    for (const o of this.outlines) {
      if (x < o.minX || x > o.maxX || z < o.minZ || z > o.maxZ) continue;
      let inside = false;
      const r = o.ring, n = r.length / 2;
      for (let i = 0, j = n - 1; i < n; j = i++) if ((r[i * 2 + 1] > z) !== (r[j * 2 + 1] > z) && x < r[j * 2] + (r[i * 2] - r[j * 2]) * (z - r[j * 2 + 1]) / (r[i * 2 + 1] - r[j * 2 + 1])) inside = !inside;
      if (inside) return true;
    }
    return false;
  }

  /** The open runs of a piece between its gates, as [from, to] arc lengths (the same from every chunk). */
  private runs(w: Prepared, p: number, nearRide: (x: number, z: number, margin: number) => boolean): [number, number][] {
    const cached = w.runs[p];
    if (cached) return cached;
    const field = this.field, piece = w.pieces[p], n = Math.max(2, Math.ceil(piece.length / STEP) + 1), blocked = new Uint8Array(n);
    // What may stop the wall along each station's segment, from one look round its middle: the
    // probes every STEP ask only for that.
    const near = piece.st.slice(1).map((b, k) => {
      const a = piece.st[k], x = (a.x + b.x) / 2, z = (a.z + b.z) / 2, r = Math.hypot(b.x - a.x, b.z - a.z) / 2 + 1;
      return { s: b.s, road: this.surface(x, z, r + GATE_CLEAR) < r + GATE_CLEAR, ride: nearRide(x, z, r + RIDE_CLEAR), water: field.watersNear(x - r, z - r, x + r, z + r).length > 0, building: this.footprintIn(x - r, z - r, x + r, z + r) };
    });
    // A probe at arc length s: streets and paths by stepping (no street query within the clear
    // distance the last one found, while probing forward), the rest where the look found them.
    let clearTo = -1, at = 0, k = 0;
    const blockedAt = (s: number, forward: boolean) => {
      const found = stationAt(piece, s, at), x = found.st.x, z = found.st.z;
      at = found.k;
      while (k + 1 < near.length && near[k].s < s) k++;
      while (k > 0 && near[k - 1].s >= s) k--;
      const c = near[k];
      let road = false;
      // Painted streets and paths (and rails) by GATE_CLEAR; any mapped line's surface, bridges too.
      if (c.road && (!forward || s > clearTo)) { const e = this.surface(x, z, 8); if (e < GATE_CLEAR) road = true; else if (forward) clearTo = s + e - GATE_CLEAR; }
      return road || (c.ride && nearRide(x, z, RIDE_CLEAR)) || (c.building && this.inBuilding(x, z)) || (c.water && field.waterLevelAt(x, z) !== undefined);
    };
    const ds = piece.length / (n - 1);
    for (let i = 0; i < n; i++) blocked[i] = +blockedAt(ds * i, true);
    // Where the wall opens or stops: between two probes that disagree, found to REFINE by halving.
    const edge = (i: number) => { let a = ds * i, b = ds * (i + 1); const from = blocked[i]; while (b - a > REFINE) { const m = (a + b) / 2; if (+blockedAt(m, false) === from) a = m; else b = m; } return (a + b) / 2; };
    const runs: [number, number][] = [];
    for (let i = 0; i < n;) {
      if (blocked[i]) { i++; continue; }
      let j = i;
      while (j + 1 < n && !blocked[j + 1]) j++;
      const from = i === 0 ? 0 : Math.min(piece.length, edge(i - 1) + GATE_PAD), to = j === n - 1 ? piece.length : Math.max(0, edge(j) - GATE_PAD);
      if (to - from >= MIN_RUN) runs.push([from, to]);
      i = j + 1;
    }
    return w.runs[p] = runs;
  }

  /**
   * The walls whose segments lie in the chunk (by segment midpoint): the full walls into `near`,
   * the far prism into `far`; the fortification blocks mapped without a building into `buildings`
   * and `details`.
   */
  build(x0: number, z0: number, x1: number, z1: number, height: (x: number, z: number) => number, near: MeshBuilder, far: MeshBuilder, buildings: MeshBuilder, details: MeshBuilder, nearRide: (x: number, z: number, margin: number) => boolean) {
    const forts = this.field.world.forts;
    if (!forts) return;
    const inChunk = (x: number, z: number) => x >= x0 && x < x1 && z >= z0 && z < z1;
    for (const b of forts.blocks ?? []) {
      let cx = 0, cz = 0; const n = b.ring.length / 2;
      for (let i = 0; i < n; i++) { cx += b.ring[i * 2]; cz += b.ring[i * 2 + 1]; }
      if (!inChunk(cx / n, cz / n)) continue;
      // Never across a street, a path or the ride (a passage mapped through it).
      let open = true;
      for (let i = 0; i <= n && open; i++) { const x = i < n ? (b.ring[i * 2] + b.ring[((i + 1) % n) * 2]) / 2 : cx / n, z = i < n ? (b.ring[i * 2 + 1] + b.ring[((i + 1) % n) * 2 + 1]) / 2 : cz / n; open = this.surface(x, z, 2) > 0 && !nearRide(x, z, .5); }
      if (open) this.block(b, height, buildings, details);
    }
    for (const w of this.walls()) {
      if (w.maxX < x0 - SAMPLE || w.minX > x1 + SAMPLE || w.maxZ < z0 - SAMPLE || w.minZ > z1 + SAMPLE) continue;
      w.pieces.forEach((_, p) => {
        for (const [from, to] of this.runs(w, p, nearRide)) this.run(w, p, from, to, height, near, far, inChunk, nearRide);
      });
    }
  }

  /** One open run of a wall: its stations, sections, near and far sweeps, end caps, gate piers,
   *  quoins and turrets, each drawn by the chunk owning it. */
  private run(w: Prepared, p: number, from: number, to: number, height: (x: number, z: number) => number, near: MeshBuilder, far: MeshBuilder, inChunk: (x: number, z: number) => boolean, nearRide: (x: number, z: number, margin: number) => boolean) {
    const piece = w.pieces[p], stations: { st: Station; cap: number; k: number }[] = [];
    const push = (s: number, k: number) => { const at = stationAt(piece, s); stations.push({ ...at, k }); };
    push(from, -1);
    piece.st.forEach((st, k) => { if (st.s > from + .3 && st.s < to - .3) stations.push({ st, cap: piece.cap[k], k }); });
    push(to, -1);
    const m = stations.length, mid = (a: Station, b: Station) => inChunk((a.x + b.x) / 2, (a.z + b.z) / 2);
    // Far samples: every FAR_EVERY-th station of the piece, every corner, both ends.
    const farIdx: number[] = [];
    stations.forEach((s, i) => { if (i === 0 || i === m - 1 || Math.abs(s.st.turn) >= CORNER || s.k % FAR_EVERY === 0) farIdx.push(i); });
    let owned = false;
    for (let i = 0; i + 1 < m && !owned; i++) owned = mid(stations[i].st, stations[i + 1].st);
    for (let j = 0; j + 1 < farIdx.length && !owned; j++) owned = mid(stations[farIdx[j]].st, stations[farIdx[j + 1]].st);
    if (!owned) return;
    const kind = w.wall.kind, stone = shade(STONE, .95 + .08 * hash(w.seed, 3));
    // Feet (under the lowest ground round each station and halfway to its neighbours) and
    // sections, for the stations this chunk draws.
    const feet: number[] = [], sections: Section[] = [];
    const foot = (i: number) => feet[i] ??= this.foot(stations[i].st, stations[i - 1]?.st, stations[i + 1]?.st, kind, height);
    const sec = (i: number) => sections[i] ??= this.section(w.wall, stations[i].st, foot(i), this.site(piece, stations[i].k, stations[i].st, stations[i].cap, kind, nearRide), height, stone);
    // Near sweep.
    for (let i = 0; i + 1 < m; i++) {
      if (!mid(stations[i].st, stations[i + 1].st)) continue;
      const a = sec(i), b = sec(i + 1);
      this.sweep(near, stations[i].st, stations[i + 1].st, a.pts, b.pts, a.colors, shade([1, 1, 1], .97 + .06 * hash(w.seed, p * 131 + stations[i].k)));
    }
    // Far sweep: the prism, its foot under every near foot it spans.
    const farPts = (j: number) => {
      const s = sec(farIdx[j]), pts = s.far.slice();
      let f = Infinity;
      for (let i = farIdx[Math.max(0, j - 1)]; i <= farIdx[Math.min(farIdx.length - 1, j + 1)]; i++) f = Math.min(f, foot(i));
      pts[1] = Math.min(pts[1], f - .3);
      if (kind !== FortWallKind.Retaining) pts[pts.length - 1] = Math.min(pts[pts.length - 1], f - .3);
      return pts;
    };
    for (let j = 0; j + 1 < farIdx.length; j++) {
      const a = stations[farIdx[j]].st, b = stations[farIdx[j + 1]].st;
      if (mid(a, b)) this.sweep(far, a, b, farPts(j), farPts(j + 1), sec(farIdx[j]).farColors, [1, 1, 1]);
    }
    // Ends: the section closed with stone; a pier where the wall stops at a gate.
    const ends: [number, number, boolean][] = [[0, 1, from > 0], [m - 1, m - 2, to < piece.length]];
    for (const [i, o, gate] of ends) {
      const a = stations[i].st, b = stations[o].st, tx = a.x - b.x, tz = a.z - b.z, l = Math.hypot(tx, tz) || 1;
      if (mid(a, b)) this.cap(near, a, sec(i).pts, [tx / l, 0, tz / l], shade(stone, .9));
      const fj = i === 0 ? 0 : farIdx.length - 1, fo = i === 0 ? 1 : farIdx.length - 2;
      if (mid(stations[farIdx[fj]].st, stations[farIdx[fo]].st)) this.cap(far, a, farPts(fj), [tx / l, 0, tz / l], shade(stone, .9));
      if (gate && mid(a, b)) this.pier(near, a, -tx / l, -tz / l, sec(i), kind);
    }
    // Salients: quoins on the convex face, a sentry turret on the tall ones.
    for (let i = 1; i + 1 < m; i++) {
      const s = stations[i].st;
      if (Math.abs(s.turn) < CORNER || !inChunk(s.x, s.z)) continue;
      // The face side (right) is convex where the line turns left; a free wall's left face where it turns right.
      const right = s.turn < 0;
      if (kind === FortWallKind.Retaining && !right) continue;
      this.quoins(near, stations[i - 1].st, s, stations[i + 1].st, sec(i - 1), sec(i), sec(i + 1), right);
      if (stations[i].k >= 0 && w.turrets[p].has(stations[i].k)) this.turret(near, s, sec(i), right, kind);
    }
  }

  /** The lowest ground about a station, less FOOT_SINK: at it, out on its face (both faces of a free
   *  wall), and halfway toward its neighbours. */
  private foot(s: Station, prev: Station | undefined, next: Station | undefined, kind: FortWallKind, height: (x: number, z: number) => number): number {
    const l = Math.hypot(s.mx, s.mz) || 1, nx = s.mx / l, nz = s.mz / l;
    const outs = kind === FortWallKind.Retaining ? [0, 1.4] : kind === FortWallKind.CityWall ? [-CITY_HALF - .3, 0, CITY_HALF + 1.2] : [-WALL_HALF - .2, WALL_HALF + .2];
    let y = Infinity;
    for (const o of [prev, undefined, next]) {
      const bx = o ? (s.x + o.x) / 2 : s.x, bz = o ? (s.z + o.z) / 2 : s.z;
      for (const u of outs) y = Math.min(y, height(bx + nx * u, bz + nz * u));
    }
    return y - FOOT_SINK;
  }

  /** What stands about a station (see `Site`), found once per station of a piece. */
  private site(piece: WallPiece, k: number, s: Station, cap: number, kind: FortWallKind, nearRide: (x: number, z: number, margin: number) => boolean): Site {
    const known = k >= 0 ? piece.sites?.[k] : undefined;
    if (known) return known;
    const field = this.field, l = Math.hypot(s.mx, s.mz) || 1, nx = s.mx / l, nz = s.mz / l;
    const paved = (u: number) => { const x = s.x + nx * u, z = s.z + nz * u; return this.surface(x, z, 1) < .2 || nearRide(x, z, .3); };
    let room = 0;
    if (kind === FortWallKind.Retaining) {
      // Probed along the higher side: short of a street, a path, the ride, a building or water;
      // streets, the ride and water only when one look round the probe line finds them there.
      const hx = s.x - nx * cap / 2, hz = s.z - nz * cap / 2, r = cap / 2 + 1, ride = nearRide(hx, hz, r + 1), water = field.watersNear(hx - r, hz - r, hx + r, hz + r).length > 0;
      const road = this.surface(hx, hz, r + .5) < r + .5, building = this.footprintIn(hx - r, hz - r, hx + r, hz + r);
      room = cap;
      let clearTo = 0;
      for (let d = 1; d <= room; d += PROBE) {
        const x = s.x - nx * d, z = s.z - nz * d;
        let paved = false;
        if (road && d >= clearTo) { const e = this.surface(x, z, 8); if (e < .5) paved = true; else clearTo = d + e - .5; }
        if (paved || (building && this.inBuilding(x, z)) || (ride && nearRide(x, z, 1)) || (water && field.waterLevelAt(x, z) !== undefined)) { room = Math.max(0, d - PROBE); break; }
      }
    }
    const half = kind === FortWallKind.Retaining ? 0 : kind === FortWallKind.CityWall ? CITY_HALF : WALL_HALF, out = kind === FortWallKind.Wall ? .1 : 1;
    const site = { room, plumbRight: paved(half + out), plumbLeft: kind === FortWallKind.Wall && paved(-half - out) };
    if (k >= 0) (piece.sites ??= [])[k] = site;
    return site;
  }

  /** The cross-section of a wall at a station (see `Section`). */
  private section(wall: FortWall, s: Station, foot: number, site: Site, height: (x: number, z: number) => number, stone: Color): Section {
    const l = Math.hypot(s.mx, s.mz) || 1, nx = s.mx / l, nz = s.mz / l, g = (u: number) => height(s.x + nx * u, s.z + nz * u);
    const coping = shade(COPING, .98), parapet = shade(PARAPET, 1), back = shade(PARAPET, .94);
    if (wall.kind === FortWallKind.Retaining) {
      const low = g(1.5), high = g(-1.5), g0 = g(0);
      const top = Math.max(low + (wall.height ?? RETAIN_HEIGHT), high + PARAPET_RISE + .4, g0 + PARAPET_RISE + .4), walk = top - PARAPET_RISE;
      const lean = site.plumbRight ? 0 : BATTER, base = Math.min(low + BASE_BAND, walk - 1), room = site.room;
      let width = WALK, run = Math.max(.8, walk - g(-WALK - 4)) * SLOPE;
      run = Math.max(.8, walk - g(-WALK - run)) * SLOPE;
      let solid = room < RAMPART_MIN;
      if (!solid && width + run > room) { width = Math.min(WALK, room * .35); run = room - width; }
      const fall = walk - g(-width - run);
      solid ||= run < STEEP * fall;
      if (solid) { width = Math.max(PARAPET_THICK + .3, Math.min(WALK, room)); run = 0; }
      // The slope's foot sinks under the lowest ground about it, so its edge never hangs between stations.
      const bx = -width - run, bottom = solid ? Math.min(high, g(bx), g(bx - 1)) - FOOT_SINK : Math.min(g(bx), g(bx + 1.5)) - .4;
      const grass = solid ? stone : RAMPART, slope = solid ? shade(stone, .93) : shade(RAMPART, .9);
      return {
        pts: [lean * (walk - foot), foot, lean * (walk - base), base, 0, walk, 0, top - COPE, COPE_OUT, top, -PARAPET_THICK - COPE_OUT, top, -PARAPET_THICK, top - COPE, -PARAPET_THICK, walk, -width, walk, bx, bottom],
        colors: [BASE, stone, parapet, coping, COPING, coping, back, grass, slope],
        far: [lean * (walk - foot), foot, 0, top, -PARAPET_THICK, top, -PARAPET_THICK, walk, -width, walk, bx, bottom],
        farColors: [stone, COPING, back, grass, slope], top, walk, foot,
      };
    }
    if (wall.kind === FortWallKind.CityWall) {
      const outer = g(CITY_HALF + 1), inner = g(-CITY_HALF - .5), g0 = g(0);
      const top = Math.max(outer + (wall.height ?? CITY_HEIGHT), g0 + (wall.height ?? CITY_HEIGHT) * .8, inner + CITY_PARAPET + 2), walk = top - CITY_PARAPET, h = CITY_HALF;
      const lean = site.plumbRight ? 0 : CITY_BATTER, base = Math.min(outer + CITY_BASE, walk - 1), baseIn = Math.min(inner + .8, walk - 1);
      return {
        pts: [h + lean * (walk - foot), foot, h + lean * (walk - base), base, h, walk, h, top - COPE, h + COPE_OUT, top, h - PARAPET_THICK - COPE_OUT, top, h - PARAPET_THICK, top - COPE, h - PARAPET_THICK, walk, -h, walk, -h, baseIn, -h, foot],
        colors: [BASE, stone, parapet, coping, COPING, coping, back, shade(stone, 1.02), shade(stone, .96), BASE],
        far: [h + lean * (walk - foot), foot, h, top, h - PARAPET_THICK, top, h - PARAPET_THICK, walk, -h, walk, -h, foot],
        farColors: [stone, COPING, back, stone, shade(stone, .96)], top, walk, foot,
      };
    }
    const right = g(WALL_HALF + .4), left = g(-WALL_HALF - .4), top = Math.max(right, left, g(0)) + (wall.height ?? WALL_HEIGHT), h = WALL_HALF, c = top - COPE;
    const baseR = Math.min(right + .5, c - .4), baseL = Math.min(left + .5, c - .4), leanR = site.plumbRight ? 0 : WALL_LEAN, leanL = site.plumbLeft ? 0 : WALL_LEAN;
    return {
      pts: [h + leanR * (c - foot), foot, h + leanR * (c - baseR), baseR, h, c, h + COPE_OUT, top, -h - COPE_OUT, top, -h, c, -h - leanL * (c - baseL), baseL, -h - leanL * (c - foot), foot],
      colors: [BASE, stone, coping, COPING, coping, stone, BASE],
      far: [h + leanR * (c - foot), foot, h, top, -h, top, -h - leanL * (c - foot), foot],
      farColors: [stone, COPING, stone], top, walk: c, foot,
    };
  }

  /** Quads between two sections, edge by edge, each facing out of the body. */
  private sweep(out: MeshBuilder, a: Station, b: Station, pa: number[], pb: number[], colors: Color[], tone: Color) {
    const tx = b.x - a.x, tz = b.z - a.z, tl = Math.hypot(tx, tz) || 1, nx = -tz / tl, nz = tx / tl;
    const P = (s: Station, pts: number[], k: number): Vec3 => [s.x + s.mx * pts[k * 2], pts[k * 2 + 1], s.z + s.mz * pts[k * 2]];
    for (let k = 0; k + 1 < pa.length / 2; k++) {
      // Anticlockwise round the body in (u, y): the outward normal of an edge (du, dy) is (dy, -du).
      const du = (pa[k * 2 + 2] - pa[k * 2] + pb[k * 2 + 2] - pb[k * 2]) / 2, dy = (pa[k * 2 + 3] - pa[k * 2 + 1] + pb[k * 2 + 3] - pb[k * 2 + 1]) / 2;
      const c = colors[k];
      face(out, [P(a, pa, k), P(b, pb, k), P(b, pb, k + 1), P(a, pa, k + 1)], [c[0] * tone[0], c[1] * tone[1], c[2] * tone[2]], [nx * dy, -du, nz * dy]);
    }
  }

  /** The end of a run: its section closed with stone, facing along the wall (`toward`). */
  private cap(out: MeshBuilder, s: Station, pts: number[], toward: Vec3, color: Color) {
    const tris = earcut(pts), l = Math.hypot(s.mx, s.mz) || 1, nx = s.mx / l, nz = s.mz / l;
    // An end station has a plain normal: its section lies across the wall.
    for (let t = 0; t < tris.length; t += 3) face(out, [0, 1, 2].map(j => { const k = tris[t + j]; return [s.x + nx * pts[k * 2], pts[k * 2 + 1], s.z + nz * pts[k * 2]] as Vec3; }), color, toward);
  }

  /** A gate pier where a wall stops: a light stone pillar a little proud of the wall and above
   *  its coping, with a cap (ref.png's quay-wall pillars), set back from the opening. */
  private pier(out: MeshBuilder, s: Station, tx: number, tz: number, sec: Section, kind: FortWallKind) {
    const l = Math.hypot(s.mx, s.mz) || 1, nx = s.mx / l, nz = s.mz / l, angle = Math.atan2(tz, tx);
    // Across the wall: the width of its top, centred on it (an escarp's: the parapet).
    const [u0, u1] = kind === FortWallKind.Retaining ? [-PARAPET_THICK - .2, .35] : kind === FortWallKind.CityWall ? [-CITY_HALF - .2, CITY_HALF + .35] : [-WALL_HALF - .2, WALL_HALF + .2];
    const uc = (u0 + u1) / 2, half = (u1 - u0) / 2, cx = s.x + tx * PIER_HALF + nx * uc, cz = s.z + tz * PIER_HALF + nz * uc, y1 = sec.top + PIER_RISE;
    addBox(out, cx, cz, sec.foot, y1, PIER_HALF, half, angle, QUOIN);
    addBox(out, cx, cz, y1, y1 + PIER_CAP, PIER_HALF + .1, half + .1, angle, COPING, true);
  }

  /** Light quoins up a salient's corner, QUOIN_WIDTH along each face, just proud of it. */
  private quoins(out: MeshBuilder, a: Station, s: Station, b: Station, sa: Section, sc: Section, sb: Section, right: boolean) {
    // The face edge runs from the foot (point 0) to the top of the battered face: point 2 (walk
    // level) of an escarp or a city wall, point 2 (under the coping) of a free wall's right face;
    // a free wall's left face runs from its last point back to the third from last.
    const n = sc.pts.length / 2, [k0, k1] = right ? [0, 2] : [n - 1, n - 3];
    for (const [o, so] of [[a, sa], [b, sb]] as [Station, Section][]) {
      const len = Math.hypot(o.x - s.x, o.z - s.z);
      if (len < .5) continue;
      const t = Math.min(.45, QUOIN_WIDTH / len), lift = .03;
      const P = (st: Station, pts: number[], k: number): Vec3 => [st.x + st.mx * pts[k * 2], pts[k * 2 + 1], st.z + st.mz * pts[k * 2]];
      const lerp = (p: Vec3, q: Vec3): Vec3 => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t];
      const c0 = P(s, sc.pts, k0), c1 = P(s, sc.pts, k1), e0 = lerp(c0, P(o, so.pts, k0)), e1 = lerp(c1, P(o, so.pts, k1));
      // Out along that face's normal.
      const fx = -(o.z - s.z) / len * (right ? 1 : -1), fz = (o.x - s.x) / len * (right ? 1 : -1), sign = (o === a ? -1 : 1);
      const ox = fx * sign * lift, oz = fz * sign * lift;
      face(out, [[c0[0] + ox, c0[1], c0[2] + oz], [e0[0] + ox, e0[1], e0[2] + oz], [e1[0] + ox, e1[1], e1[2] + oz], [c1[0] + ox, c1[1], c1[2] + oz]], QUOIN, [fx * sign, 0, fz * sign]);
    }
  }

  /** A sentry turret on a salient: a hexagonal box corbelled out from the parapet's point, under a
   *  stone cap. */
  private turret(out: MeshBuilder, s: Station, sec: Section, right: boolean, kind: FortWallKind) {
    const l = Math.hypot(s.mx, s.mz) || 1, dir = right ? 1 : -1, ux = s.mx / l * dir, uz = s.mz / l * dir;
    // The parapet's outer point along the mitre; the turret's centre just inside it.
    const edge = (kind === FortWallKind.CityWall ? CITY_HALF : 0) * l, cx = s.x + ux * (edge + TURRET_R * .35), cz = s.z + uz * (edge + TURRET_R * .35);
    const y0 = sec.walk - .2, y1 = sec.top + 1.3, sides = 6, turn = Math.atan2(uz, ux);
    const ring = (r: number, y: number) => Array.from({ length: sides }, (_, k) => { const a = turn + (k + .5) / sides * Math.PI * 2; return [cx + Math.cos(a) * r, y, cz + Math.sin(a) * r] as Vec3; });
    const corbel = ring(.25, y0 - 1.1), foot = ring(TURRET_R, y0), head = ring(TURRET_R, y1), eaves = ring(TURRET_R + .12, y1);
    for (let k = 0; k < sides; k++) {
      const j = (k + 1) % sides, a = turn + (k + 1) / sides * Math.PI * 2, o: Vec3 = [Math.cos(a), 0, Math.sin(a)];
      face(out, [corbel[k], corbel[j], foot[j], foot[k]], shade(PARAPET, .92), [o[0], -.7, o[2]]);
      face(out, [foot[k], foot[j], head[j], head[k]], PARAPET, o);
      face(out, [eaves[k], eaves[j], [cx, y1 + TURRET_R * 1.25, cz]], shade(COPING, k % 2 ? .9 : 1), [o[0], .5, o[2]]);
    }
    face(out, eaves, shade(COPING, .75), [0, -1, 0]);
  }

  // ─── fortification buildings ───────────────────────────────────────

  /** A tagged building of the tiles as its fortification part; false leaves it to `building`. */
  part(b: WorldBuilding, height: (x: number, z: number) => number, out: MeshBuilder, details: MeshBuilder): boolean {
    if (b.fort === FortPart.Clock) return clockTower(b, height, out, details);
    if (b.fort === FortPart.Tower) return this.tower(b.ring, b.height, b.roof, b.seed, height, out, details);
    if (b.fort === FortPart.Wall) return this.masonry(b.ring, b.height, b.seed, height, out, details);
    return false;
  }

  /** A part mapped with no building of its own: a tower, a wall block, a gate block, a clock tower. */
  private block(b: FortBlock, height: (x: number, z: number) => number, out: MeshBuilder, details: MeshBuilder) {
    const seed = Math.round(b.ring[0] * 3) ^ Math.round(b.ring[1] * 5);
    if (b.part === FortPart.Clock && clockTower({ ring: b.ring, height: b.height ?? TOWER_MIN, roof: RoofShape.Hip, kind: BuildingKind.House, seed }, height, out, details)) return;
    if (b.part === FortPart.Tower || b.part === FortPart.Clock) this.tower(b.ring, b.height ?? 0, RoofShape.Flat, seed, height, out, details);
    else this.masonry(b.ring, b.height ?? BLOCK_HEIGHT, seed, height, out, details);
  }

  /** The buildings inside a fortress, and its gatehouses, in the fortress's stone: pale renders,
   *  no shopfronts or offices (a house's facade), tile hip roofs on simple low footprints. */
  styled(b: WorldBuilding): WorldBuilding {
    if (b.worship || b.fort === FortPart.Clock) return b;
    if (b.fort !== FortPart.Gate) {
      const n = b.ring.length / 2;
      let cx = 0, cz = 0; for (let i = 0; i < n; i++) { cx += b.ring[i * 2]; cz += b.ring[i * 2 + 1]; }
      if (!this.inside(cx / n, cz / n)) return b;
    }
    let area = 0; const n = b.ring.length / 2;
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; area += b.ring[i * 2] * b.ring[j * 2 + 1] - b.ring[j * 2] * b.ring[i * 2 + 1]; }
    const box = orientedBox(b.ring), simple = !!box && !b.holes?.length && Math.abs(area / 2) / (box.length * box.width || 1) > .8;
    return { ...b, kind: b.kind === BuildingKind.Block || b.kind === BuildingKind.Industrial ? BuildingKind.House : b.kind, color: FORT_RENDERS[b.seed % FORT_RENDERS.length], roof: b.roof === RoofShape.Flat && simple && b.height <= FORT_HIP ? RoofShape.Hip : b.roof };
  }

  /** A tower on its footprint: stone on a darker base, a corbelled band, and either a tile cone or
   *  pyramid (a pitched roof mapped) or a crenellated parapet round a flat top; as tall as mapped,
   *  at least TOWER_RISE per metre of its narrower side over TOWER_BASE (TOWER_MIN–TOWER_MAX).
   *  False for a footprint too large for a tower. */
  private tower(ring: readonly number[], mapped: number, roof: RoofShape, seed: number, height: (x: number, z: number) => number, out: MeshBuilder, details: MeshBuilder): boolean {
    const n = ring.length / 2, box = orientedBox(ring);
    if (!box || box.length > TOWER_SIDE || n < 3) return false;
    const rise = Math.max(mapped, Math.min(TOWER_MAX, Math.max(TOWER_MIN, TOWER_BASE + TOWER_RISE * box.width)));
    let gmin = Infinity, gmax = -Infinity, signed = 0, cx = 0, cz = 0;
    for (let i = 0; i < n; i++) { const g = height(ring[i * 2], ring[i * 2 + 1]); gmin = Math.min(gmin, g); gmax = Math.max(gmax, g); const j = (i + 1) % n; signed += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1]; cx += ring[i * 2]; cz += ring[i * 2 + 1]; }
    if (!Number.isFinite(gmin)) return false;
    cx /= n; cz /= n;
    const flip = signed > 0 ? 1 : -1, top = gmax + rise, stone = shade(STONE, .95 + .08 * hash(seed, 5)), base = Math.min(gmax + BASE_BAND, top - 2);
    this.walls3(ring, flip, gmin - FOOT_SINK, base, BASE, out);
    this.walls3(ring, flip, base, top, stone, out);
    // A corbelled band under the top (machicolations, read from afar).
    addCornice(details, ring, flip, top - .6, top, .28, 0, PARAPET);
    if (roof !== RoofShape.Flat) {
      let r = 0; for (let i = 0; i < n; i++) r = Math.max(r, Math.hypot(ring[i * 2] - cx, ring[i * 2 + 1] - cz));
      const sides = n >= 8 ? 10 : 4, turn = sides === 4 ? box.angle + Math.PI / 4 : 0, R = sides === 4 ? r + .35 : r + .3, h = Math.max(2.5, R * (sides === 4 ? 1.1 : 1.6));
      for (let k = 0; k < sides; k++) {
        const a0 = turn + k / sides * Math.PI * 2, a1 = turn + (k + 1) / sides * Math.PI * 2, am = (a0 + a1) / 2;
        face(out, [[cx + Math.cos(a0) * R, top, cz + Math.sin(a0) * R], [cx + Math.cos(a1) * R, top, cz + Math.sin(a1) * R], [cx, top + h, cz]], shade(TILE, k % 2 ? .9 : 1), [Math.cos(am), .4, Math.sin(am)]);
      }
      return true;
    }
    // Flat top: a stone floor inside a parapet of merlons.
    const flat = earcut(ring), start = out.p.length / 3;
    for (let i = 0; i < n; i++) out.vertex(ring[i * 2], top, ring[i * 2 + 1], 0, 1, 0, ...shade(PARAPET, .9));
    for (let t = 0; t < flat.length; t += 3) orientedTri(out, start + flat[t], start + flat[t + 1], start + flat[t + 2], [0, 1, 0]);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, ax = ring[i * 2], az = ring[i * 2 + 1], bx = ring[j * 2], bz = ring[j * 2 + 1], len = Math.hypot(bx - ax, bz - az);
      if (len < MERLON * .8) continue;
      const tx = (bx - ax) / len, tz = (bz - az) / len, nx = tz * flip, nz = -tx * flip, count = Math.max(1, Math.round((len + CRENEL) / (MERLON + CRENEL))), pitch = len / count;
      for (let k = 0; k < count; k++) {
        const along = (k + .5) * pitch, half = Math.min(MERLON, pitch - .3) / 2;
        addBox(details, ax + tx * along - nx * .25, az + tz * along - nz * .25, top, top + MERLON_RISE, half, .25, Math.atan2(tz, tx), PARAPET);
      }
    }
    return true;
  }

  /** A wall mapped as an area: stone on a darker base to its height, a coping round a flat top. */
  private masonry(ring: readonly number[], rise: number, seed: number, height: (x: number, z: number) => number, out: MeshBuilder, details: MeshBuilder): boolean {
    const n = ring.length / 2;
    if (n < 3) return false;
    let gmin = Infinity, gmax = -Infinity, signed = 0;
    for (let i = 0; i < n; i++) { const g = height(ring[i * 2], ring[i * 2 + 1]); gmin = Math.min(gmin, g); gmax = Math.max(gmax, g); const j = (i + 1) % n; signed += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1]; }
    if (!Number.isFinite(gmin)) return false;
    const flip = signed > 0 ? 1 : -1, top = gmax + Math.max(2, rise), base = Math.min(gmax + BASE_BAND, top - 1);
    this.walls3(ring, flip, gmin - FOOT_SINK, base, BASE, out);
    this.walls3(ring, flip, base, top, shade(STONE, .95 + .08 * hash(seed, 5)), out);
    const flat = earcut(ring), start = out.p.length / 3;
    for (let i = 0; i < n; i++) out.vertex(ring[i * 2], top, ring[i * 2 + 1], 0, 1, 0, ...shade(PARAPET, .92));
    for (let t = 0; t < flat.length; t += 3) orientedTri(out, start + flat[t], start + flat[t + 1], start + flat[t + 2], [0, 1, 0]);
    addCornice(details, ring, flip, top - COPE, top + .04, COPE_OUT, .15, COPING);
    return true;
  }

  /** The walls of a footprint from y0 to y1, facing out (no windows). */
  private walls3(ring: readonly number[], flip: number, y0: number, y1: number, color: Color, out: MeshBuilder) {
    const n = ring.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, x0 = ring[i * 2], z0 = ring[i * 2 + 1], x1 = ring[j * 2], z1 = ring[j * 2 + 1], len = Math.hypot(x1 - x0, z1 - z0);
      if (len < .05) continue;
      face(out, [[x0, y0, z0], [x1, y0, z1], [x1, y1, z1], [x0, y1, z0]], shade(color, .96 + .06 * hash(i, n)), [(z1 - z0) / len * flip, 0, -(x1 - x0) / len * flip]);
    }
  }
}

// ─── skyline silhouettes (`skyline.ts`) ───────────────────────────────
/** Far walls: the mapped line simplified to SKY_TOLERANCE (m), cut where it crosses a chunk's edge
 *  (SKY_CHUNK, m) so each piece belongs to one chunk and gives way with it; retaining walls
 *  RETAIN_HEIGHT and city walls CITY_HEIGHT over the ground (free walls are too low to read far);
 *  sunk SKY_SINK (m) under it. */
const SKY_TOLERANCE = 3, SKY_CHUNK = 512, SKY_SINK = 12, SKY_RAMPART = 7;

/** A wall's far silhouette: per piece a face, a top and a back (6 triangles); `piece(x, z)` is
 *  called after each with the piece's middle (its chunk). */
export function wallSilhouette(wall: FortWall, height: (x: number, z: number) => number, out: MeshBuilder, piece: (x: number, z: number) => void) {
  if (wall.kind === FortWallKind.Wall) return;
  const pts = wall.pts, n = pts.length / 2;
  if (n < 2) return;
  // Douglas–Peucker.
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!, ax = pts[a * 2], az = pts[a * 2 + 1], dx = pts[b * 2] - ax, dz = pts[b * 2 + 1] - az, len = Math.hypot(dx, dz);
    let best = -1, bestD = SKY_TOLERANCE;
    for (let i = a + 1; i < b; i++) { const d = len > 1e-9 ? Math.abs((pts[i * 2] - ax) * dz - (pts[i * 2 + 1] - az) * dx) / len : Math.hypot(pts[i * 2] - ax, pts[i * 2 + 1] - az); if (d > bestD) { bestD = d; best = i; } }
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  const line: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) line.push(pts[i * 2], pts[i * 2 + 1]);
  const retaining = wall.kind === FortWallKind.Retaining, rise = wall.height ?? (retaining ? RETAIN_HEIGHT : CITY_HEIGHT), half = retaining ? 0 : CITY_HALF;
  for (let i = 2; i < line.length; i += 2) {
    const x0 = line[i - 2], z0 = line[i - 1], x1 = line[i], z1 = line[i + 1], len = Math.hypot(x1 - x0, z1 - z0);
    if (len < .5) continue;
    // Cut at every chunk edge the segment crosses.
    const cuts = [0, 1];
    for (const [a, b] of [[x0, x1], [z0, z1]]) for (let k = Math.ceil(Math.min(a, b) / SKY_CHUNK); k * SKY_CHUNK < Math.max(a, b); k++) cuts.push((k * SKY_CHUNK - a) / (b - a));
    cuts.sort((p, q) => p - q);
    const nx = -(z1 - z0) / len, nz = (x1 - x0) / len;
    for (let k = 1; k < cuts.length; k++) {
      if (cuts[k] - cuts[k - 1] < 1e-6) continue;
      const ax = x0 + (x1 - x0) * cuts[k - 1], az = z0 + (z1 - z0) * cuts[k - 1], bx = x0 + (x1 - x0) * cuts[k], bz = z0 + (z1 - z0) * cuts[k];
      const ga = height(ax, az), gb = height(bx, bz), base = Math.min(ga, gb) - SKY_SINK, ta = ga + rise, tb = gb + rise;
      const P = (x: number, z: number, u: number, y: number): Vec3 => [x + nx * u, y, z + nz * u];
      // The face on the lower side (the right), the top, and behind it the rampart (a city wall's inner face).
      face(out, [P(ax, az, half, base), P(bx, bz, half, base), P(bx, bz, half, tb), P(ax, az, half, ta)], STONE, [nx, 0, nz]);
      const back = retaining ? -PARAPET_THICK : -half;
      face(out, [P(ax, az, half, ta), P(bx, bz, half, tb), P(bx, bz, back, tb), P(ax, az, back, ta)], COPING, [0, 1, 0]);
      if (retaining) face(out, [P(ax, az, back, ta), P(bx, bz, back, tb), P(bx, bz, back - SKY_RAMPART, gb - 1), P(ax, az, back - SKY_RAMPART, ga - 1)], shade(RAMPART, .92), [-nx, .7, -nz]);
      else face(out, [P(ax, az, back, ta), P(bx, bz, back, tb), P(bx, bz, back, base), P(ax, az, back, base)], shade(STONE, .95), [-nx, 0, -nz]);
      piece((ax + bx) / 2, (az + bz) / 2);
    }
  }
}

/** A defensive tower's far silhouette: its stone shaft as tall as `tower` makes it, under a tile
 *  pyramid or cone (a pitched roof mapped) or a flat top. False for a footprint too large. */
export function towerSilhouette(ring: readonly number[], mapped: number, roof: RoofShape, height: (x: number, z: number) => number, out: MeshBuilder): boolean {
  const n = ring.length / 2, box = orientedBox(ring);
  if (!box || box.length > TOWER_SIDE || n < 3) return false;
  let gmin = Infinity, gmax = -Infinity;
  for (let i = 0; i < n; i++) { const g = height(ring[i * 2], ring[i * 2 + 1]); gmin = Math.min(gmin, g); gmax = Math.max(gmax, g); }
  if (!Number.isFinite(gmin)) return false;
  const rise = Math.max(mapped, Math.min(TOWER_MAX, Math.max(TOWER_MIN, TOWER_BASE + TOWER_RISE * box.width))), top = gmax + rise;
  addBox(out, box.cx, box.cz, gmin - SKY_SINK, top, box.length / 2, box.width / 2, box.angle, STONE);
  if (roof !== RoofShape.Flat) {
    const round = n >= 8, sides = round ? 8 : 4, R = Math.hypot(box.length, box.width) / 2 + .3, h = Math.max(2.5, R * (round ? 1.6 : 1.1));
    for (let k = 0; k < sides; k++) {
      const a0 = box.angle + (round ? 0 : Math.PI / 4) + k / sides * Math.PI * 2, a1 = a0 + Math.PI * 2 / sides, am = (a0 + a1) / 2;
      face(out, [[box.cx + Math.cos(a0) * R, top, box.cz + Math.sin(a0) * R], [box.cx + Math.cos(a1) * R, top, box.cz + Math.sin(a1) * R], [box.cx, top + h, box.cz]], shade(TILE, k % 2 ? .9 : 1), [Math.cos(am), .4, Math.sin(am)]);
    }
  }
  return true;
}
