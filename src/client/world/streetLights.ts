// Street lights for real-world towns and villages: which streets are lit and where each pole
// stands, by the rules a real town follows (every street in a settlement is lit; country roads
// between settlements are not). Worker-side and three.js-free: spots come out as [x, z, yaw]
// triples (yaw turns the lamp's +x, its arm, over the road); `lampStyle` (streetFurniture.ts)
// then gives each its model from where it stands.

import { BuildingKind, RoadKind, type RouteWorld } from "@shared/routeWorld";
import { SIDEWALK_WIDTH, type StreetContext, type StreetLine, type WorldField } from "./worldField";
import { byCell } from "./streetChains";
import { islandAt, rayToCarriageway } from "./islands";

/** Main streets of a city (trunk to secondary with blocks near): a lamp every MAIN_SPACING,
 *  staggered across both sides, where building density is at least MAIN_URBAN, MAIN_POLE behind
 *  the kerb (the rule they were always lit by, kept) (m). */
const MAIN_SPACING = 40, MAIN_URBAN = .35, MAIN_POLE = 1.4;
/** Every other street in a settlement (side streets, suburban and village streets, country roads
 *  through villages): a pole every SIDE_SPACING on one side, the same side along the whole street,
 *  staggered across both on carriageways at least WIDE_STREET wide (m). */
const SIDE_SPACING = 33, WIDE_STREET = 9;
/** A settlement: mapped town land cover (`StreetContext.town`) or building density at least this. */
const SETTLEMENT_URBAN = .3;
/** Poles stand KERB_POLE behind the kerb on a sidewalk, VERGE_POLE out from the asphalt's edge on
 *  a verge (m). */
const KERB_POLE = .6, VERGE_POLE = 1;
/** A pole whose spot is blocked (a junction mouth, a drive, a tree, a wall) moves along the street
 *  by one of these, else is left out (m). */
const SHIFTS = [0, 2.5, -2.5, 5, -5];
/** No two street lights closer than this (lanterns and promenade lamps keep it too) (m). */
export const LIGHT_GAP = 12;
/** A street running along water within WATER_SIDE is lit from its landward side; no pole within
 *  QUAY_CLEAR of the shore (the promenade has its own lamps, `streetFurniture`) (m). */
const WATER_SIDE = 30, QUAY_CLEAR = 14;
/** Room a pole needs from a tree trunk, path edge or wall (m). */
const POLE_ROOM = .35;
/** No pole on a median or island narrower than LAMP_ISLAND, nor on one ringed by carriageways
 *  within ISLAND_REACH (a traffic island of a few tens of square metres, a junction's inside),
 *  nor with another carriageway within LAMP_OUTER behind it (a junction's island, a median) (m). */
const LAMP_ISLAND = 2.5, ISLAND_REACH = 5.5, LAMP_OUTER = 6;
/** A city street has at least CITY_BLOCKS blocks of flats or offices within CITY_REACH (a
 *  village or a suburb of houses a handful at most); counted in CITY_CELL squares (m). */
const CITY_REACH = 400, CITY_BLOCKS = 10, CITY_CELL = 100;

/** Inside a convex ring [x, z, …] (either winding). */
function insideRing(ring: readonly number[], x: number, z: number): boolean {
  let sign = 0;
  for (let i = 0, n = ring.length / 2; i < n; i++) {
    const ax = ring[i * 2], az = ring[i * 2 + 1], bx = ring[(i + 1) % n * 2], bz = ring[(i + 1) % n * 2 + 1], c = (bx - ax) * (z - az) - (bz - az) * (x - ax);
    if (c === 0) continue;
    if (sign === 0) sign = Math.sign(c); else if (Math.sign(c) !== sign) return false;
  }
  return true;
}
const hash = (a: number, b = 0) => { let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1); h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); return ((h ^ (h >>> 13)) >>> 0) / 4294967296; };

/** A city street (blocks of flats or offices round it), as opposed to a village's or a suburb of
 *  houses: mapped blocks counted in a summed grid, so a test is four lookups. */
export function cityTest(world: RouteWorld): (x: number, z: number) => boolean {
  const b = world.bounds, nx = Math.max(1, Math.ceil((b.maxX - b.minX) / CITY_CELL)), nz = Math.max(1, Math.ceil((b.maxZ - b.minZ) / CITY_CELL)), sum = new Int32Array((nx + 1) * (nz + 1));
  for (const building of world.buildings) {
    if (building.kind !== BuildingKind.Block) continue;
    const r = building.ring, n = r.length / 2; let x = 0, z = 0;
    for (let i = 0; i < n; i++) { x += r[i * 2]; z += r[i * 2 + 1]; }
    const i = Math.floor((x / n - b.minX) / CITY_CELL), j = Math.floor((z / n - b.minZ) / CITY_CELL);
    if (i >= 0 && j >= 0 && i < nx && j < nz) sum[(j + 1) * (nx + 1) + i + 1]++;
  }
  for (let j = 1; j <= nz; j++) for (let i = 1; i <= nx; i++) sum[j * (nx + 1) + i] += sum[(j - 1) * (nx + 1) + i] + sum[j * (nx + 1) + i - 1] - sum[(j - 1) * (nx + 1) + i - 1];
  const at = (i: number, j: number) => sum[Math.max(0, Math.min(nz, j)) * (nx + 1) + Math.max(0, Math.min(nx, i))];
  return (x, z) => {
    const i0 = Math.floor((x - CITY_REACH - b.minX) / CITY_CELL), i1 = Math.floor((x + CITY_REACH - b.minX) / CITY_CELL) + 1, j0 = Math.floor((z - CITY_REACH - b.minZ) / CITY_CELL), j1 = Math.floor((z + CITY_REACH - b.minZ) / CITY_CELL) + 1;
    return at(i1, j1) - at(i0, j1) - at(i1, j0) + at(i0, j0) >= CITY_BLOCKS;
  };
}

export interface LightContext {
  /** Chunk bounds: a pole belongs to the chunk it stands in. */
  x0: number; z0: number; x1: number; z1: number;
  street: StreetContext;
  /** Building density, 0 open land … 1 dense town (`urbanWeight`). */
  urban: (x: number, z: number) => number;
  /** A city street (`cityTest`). */
  city: (x: number, z: number) => boolean;
  /** Off the ride's lane. */
  clear: (x: number, z: number) => boolean;
  /** Things already standing (trees): [x, z, radius] triples. */
  taken: number[];
  /** Junction areas no pole stands in (`streetFurniture.junctionAreas`): convex [x, z, …] rings. */
  areas?: number[][];
}

interface Candidate { x: number; z: number; yaw: number; rank: number }

/**
 * Street lights near a chunk:
 * - main streets of a city: every 40 m, staggered across both sides, 1.4 m behind the kerb;
 * - every other street in a settlement (town land cover or houses round it): a pole every 33 m on
 *   one side (the same along the whole street, the landward one beside water), staggered on
 *   carriageways 9 m wide or more; 0.6 m behind the kerb on a sidewalk, 1 m off the asphalt on a
 *   verge; the arm over the road;
 * - a blocked spot moves up to 5 m along the street; never on a carriageway, the ride's lane, a
 *   path or cycle track, a median or a junction's island (another carriageway within 6 m behind
 *   it, narrower than 2.5 m or ringed by carriageways), in a building, water, a ditch or a tree,
 *   nor within 14 m of a shore;
 * - no two lights within LIGHT_GAP: where streets meet, the main street's, then the wider one's win.
 * Stations run in one rhythm along a street's chain of pieces, so every chunk agrees.
 */
export function streetLights(field: WorldField, ctx: LightContext): number[] {
  const { x0, z0, x1, z1, street } = ctx, pad = LIGHT_GAP, cands: Candidate[] = [];
  const near = (x: number, z: number) => x >= x0 - pad && x < x1 + pad && z >= z0 - pad && z < z1 + pad;
  const taken = new Map<number, number[]>(), cell = 8, key = (i: number, j: number) => (i + 32768) * 65536 + (j + 32768);
  for (let i = 0; i < ctx.taken.length; i += 3) { const k = key(Math.floor(ctx.taken[i] / cell), Math.floor(ctx.taken[i + 1] / cell)); let l = taken.get(k); if (!l) taken.set(k, l = []); l.push(ctx.taken[i], ctx.taken[i + 1], ctx.taken[i + 2]); }
  const freeOfTrees = (x: number, z: number) => {
    for (let i = Math.floor((x - 3) / cell); i <= Math.floor((x + 3) / cell); i++) for (let j = Math.floor((z - 3) / cell); j <= Math.floor((z + 3) / cell); j++) {
      const l = taken.get(key(i, j)); if (l) for (let k = 0; k < l.length; k += 3) if (Math.hypot(l[k] - x, l[k + 1] - z) < POLE_ROOM + l[k + 2]) return false;
    }
    return true;
  };
  // A pole's ground: off every carriageway, path, track and the ride (`pavedEdge` without the
  // sidewalk bands), out of walls, water, ditches and trees.
  const stands = (x: number, z: number, nx: number, nz: number) => freeOfTrees(x, z) && field.pavedEdge(x, z, 3) >= .4 && ctx.clear(x, z) && field.streamEdge(x, z, 3) >= .5 && !field.inBuilding(x, z) && !field.inBuilding(x + nx * POLE_ROOM, z + nz * POLE_ROOM)
    && field.waterLevelAt(x, z) === undefined && field.shoreEdge(x, z, QUAY_CLEAR) >= QUAY_CLEAR && offIsland(x, z, nx, nz);
  const offIsland = (x: number, z: number, nx: number, nz: number) => {
    if (rayToCarriageway(field, x, z, nx, nz, LAMP_OUTER) < LAMP_OUTER || ctx.areas?.some(a => insideRing(a, x, z))) return false;
    const i = islandAt(field, x, z, ISLAND_REACH); return i.width >= LAMP_ISLAND && !i.enclosed;
  };
  const settled = byCell((x, z) => street.town(x, z) || ctx.urban(x, z) >= SETTLEMENT_URBAN), town = byCell(street.town);

  for (const line of field.streetsIn(x0 - pad, z0 - pad, x1 + pad, z1 + pad)) {
    if (line.rail || line.bridge || line.kind > RoadKind.Minor || line.kind === RoadKind.Motorway || line.x.length < 2) continue;
    const n = line.x.length, main = line.kind <= RoadKind.Secondary, dir = line.dir ?? 1;
    let length = 0; for (let i = 1; i < n; i++) length += Math.hypot(line.x[i] - line.x[i - 1], line.z[i] - line.z[i - 1]);
    // The chain's arc length at the piece's start, and a hashed rhythm and side per chain.
    const chain = line.chain ?? Math.round(line.x[0] * 7) ^ Math.round(line.z[0] * 13), phase = line.phase ?? 0;
    const midX = line.x[n >> 1], midZ = line.z[n >> 1], city = main && ctx.city(midX, midZ) && ctx.urban(midX, midZ) >= MAIN_URBAN;
    const spacing = city ? MAIN_SPACING : SIDE_SPACING, both = city || line.width >= WIDE_STREET, offset = hash(chain, 3) * spacing;
    // One side along the chain (left of its direction, or right); the landward one along water.
    let side = (hash(chain, 5) < .5 ? 1 : -1) * dir;
    if (!both && field.waterIn(midX - WATER_SIDE, midZ - WATER_SIDE, midX + WATER_SIDE, midZ + WATER_SIDE).length) {
      const t = along(line, length / 2), wet = (s: number) => field.shoreEdge(t.x - t.tz * s * 8, t.z + t.tx * s * 8, WATER_SIDE);
      side = wet(1) < wet(-1) ? -1 : 1;
    }
    // Stations where the chain's arc length a = phase + dir · s meets offset + m · spacing.
    const first = dir > 0 ? ((offset - phase) % spacing + spacing) % spacing : ((phase - offset) % spacing + spacing) % spacing;
    for (let s = first; s <= length; s += spacing) {
      const p = along(line, s), m = Math.round((phase + dir * s - offset) / spacing);
      if (!near(p.x, p.z) || !settled(p.x, p.z)) continue;
      const k = both ? (m % 2 ? 1 : -1) * dir : side, nx = -p.tz * k, nz = p.tx * k;
      const walk = town(p.x, p.z) ? SIDEWALK_WIDTH[line.kind as RoadKind] ?? 0 : 0, out = line.width / 2 + (city ? MAIN_POLE : walk > 0 ? KERB_POLE : VERGE_POLE);
      for (const shift of SHIFTS) {
        const q = shift ? along(line, s + shift) : p, x = q.x + nx * out, z = q.z + nz * out;
        if (!near(x, z) || !stands(x, z, nx, nz)) continue;
        cands.push({ x, z, yaw: Math.atan2(nz, -nx), rank: (city ? 0 : 100) + line.kind * 10 - Math.min(9, line.width) });
        break;
      }
    }
  }
  // Where streets meet: the main street's lights, then the wider street's, keep their places.
  cands.sort((a, b) => a.rank - b.rank || a.x - b.x || a.z - b.z);
  const kept = new Map<number, Candidate[]>(), out: number[] = [], cellOf = (i: number, j: number) => (i + 32768) * 65536 + (j + 32768);
  for (const c of cands) {
    const i = Math.floor(c.x / LIGHT_GAP), j = Math.floor(c.z / LIGHT_GAP);
    let clash = false;
    for (let a = i - 1; a <= i + 1 && !clash; a++) for (let b = j - 1; b <= j + 1 && !clash; b++) clash = !!kept.get(cellOf(a, b))?.some(o => Math.hypot(o.x - c.x, o.z - c.z) < LIGHT_GAP);
    if (clash) continue;
    const k = cellOf(i, j); let list = kept.get(k); if (!list) kept.set(k, list = []); list.push(c);
    if (c.x >= x0 && c.x < x1 && c.z >= z0 && c.z < z1) out.push(c.x, c.z, c.yaw);
  }
  return out;
}

/** A point `s` metres along a line from its start, with the unit tangent there. */
function along(line: StreetLine, s: number): { x: number; z: number; tx: number; tz: number } {
  const n = line.x.length;
  for (let i = 1, run = 0; i < n; i++) {
    const dx = line.x[i] - line.x[i - 1], dz = line.z[i] - line.z[i - 1], len = Math.hypot(dx, dz);
    if (len < 1e-6) continue;
    if (run + len >= s || i === n - 1) { const t = Math.max(0, Math.min(1, (s - run) / len)); return { x: line.x[i - 1] + dx * t, z: line.z[i - 1] + dz * t, tx: dx / len, tz: dz / len }; }
    run += len;
  }
  return { x: line.x[0], z: line.z[0], tx: 1, tz: 0 };
}
