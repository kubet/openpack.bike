// The skyline beyond the streamed chunks. Past the chunk ring only the distant landscape is
// drawn; the landmarks that rise over a real town stand on it here as very low-poly silhouettes:
// fortress walls and bastions and the buildings inside a fortress, places of worship with their
// towers, spires and domes, clock and defensive towers, and the tallest blocks (SKY_TALL m and
// over), chosen by OSM tags and heights
// alone (the route world's and its skyline's, `server/skyline.ts`). Each is built by the module
// that builds its near model, from the same rules and palette, in a few dozen triangles; all of
// them are one mesh, so one draw. Every vertex carries its landmark's anchor, the point whose
// chunk draws the full model: the layer gives way chunk by chunk as the full geometry arrives
// (`FarLandmarks.tsx`); landmarks no chunk draws (the skyline's own) always stay.
// Built once per route in the terrain worker, seated on the distant landscape's heights.
import { FortPart, RoofShape, Worship, type FortWall, type RouteWorld, type WorldBuilding } from "@shared/routeWorld";
import { MeshBuilder, buildingTones, orientedBox, orientedTri, type MeshArrays } from "./worldField";
import { churchSilhouette, clockSilhouette, SKY_SINK } from "./landmarks";
import { towerSilhouette, wallSilhouette } from "./fortress";
import { earcut } from "./earcut";
import {buildingGround} from "./buildingGround";

type Color = [number, number, number];
type Vec3 = [number, number, number];
/** Buildings this tall (m) stand on the skyline. The whole layer stays under SKY_TRIANGLES,
 *  the most prominent first. */
export const SKY_TALL = 40, SKY_TRIANGLES = 18000;
/** A tall block's walls far away: its tone darkened by its rows of windows. */
const WINDOWED = .8;

export type SkylineKind = "wall" | "church" | "clock" | "tower" | "tall" | "fortress";
export interface SkylineMark { kind: SkylineKind; building?: WorldBuilding; wall?: FortWall; ring?: readonly number[]; mapped?: number; roof?: RoofShape;
  /** Where the chunk that draws the full model lies (null: no chunk draws it, it always stands). */
  anchor: [number, number] | null; priority: number }

const bboxCentre = (ring: readonly number[]): [number, number] => { let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity; for (let i = 0; i < ring.length; i += 2) { minX = Math.min(minX, ring[i]); maxX = Math.max(maxX, ring[i]); minZ = Math.min(minZ, ring[i + 1]); maxZ = Math.max(maxZ, ring[i + 1]); } return [(minX + maxX) / 2, (minZ + maxZ) / 2]; };
const vertexMean = (ring: readonly number[]): [number, number] => { let x = 0, z = 0; const n = ring.length / 2; for (let i = 0; i < n; i++) { x += ring[i * 2]; z += ring[i * 2 + 1]; } return [x / n, z / n]; };
const christian = (w: Worship | undefined) => w !== undefined && w !== Worship.Muslim && w !== Worship.Jewish && w !== Worship.Other;

/** The landmarks of a route world for its skyline, most prominent first: fortification walls,
 *  churches and towers, the buildings of a fortress (`fortress` gives a building in a fortress's
 *  stone, the building itself elsewhere), then tall blocks by height. A chunk draws the world's own
 *  buildings (owned by their box's centre) and fortification blocks (by their vertices' mean); the
 *  skyline's never. */
export function skylineMarks(world: RouteWorld, fortress?: (b: WorldBuilding) => WorldBuilding): SkylineMark[] {
  const marks: SkylineMark[] = [];
  const building = (b: WorldBuilding, own: boolean) => {
    const anchor = own ? bboxCentre(b.ring) : null, fort = own && fortress ? fortress(b) : b;
    if (b.fort === FortPart.Clock) marks.push({ kind: "clock", building: b, anchor, priority: 3 });
    else if (b.fort === FortPart.Tower) marks.push({ kind: "tower", building: b, ring: b.ring, mapped: b.height, roof: b.roof, anchor, priority: 3 });
    else if (christian(b.worship)) marks.push({ kind: "church", building: b, anchor, priority: 3 });
    else if (fort !== b) marks.push({ kind: "fortress", building: fort, anchor, priority: 2.5 });
    else if (b.height >= SKY_TALL) marks.push({ kind: "tall", building: b, anchor, priority: 1 + b.height / 1000 });
  };
  for (const wall of world.forts?.walls ?? []) marks.push({ kind: "wall", wall, anchor: [0, 0], priority: 4 });
  for (const b of world.buildings) building(b, true);
  for (const b of world.forts?.blocks ?? []) if (b.part === FortPart.Tower || b.part === FortPart.Clock) marks.push({ kind: "tower", ring: b.ring, mapped: b.height ?? 0, roof: RoofShape.Flat, anchor: vertexMean(b.ring), priority: 3 });
  for (const b of world.skyline?.buildings ?? []) building(b, false);
  for (const wall of world.skyline?.walls ?? []) marks.push({ kind: "wall", wall, anchor: null, priority: 4 });
  return marks.sort((a, b) => b.priority - a.priority);
}

/** A building's far silhouette: its footprint (its oriented box when intricate) from under the
 *  ground to its eaves, in its tone as `building` gives it, windows darkening the walls; a hip or
 *  gable roof over its oriented box as `building` pitches it, else a flat top. */
export function blockSilhouette(b: WorldBuilding, height: (x: number, z: number) => number, out: MeshBuilder, commercial: boolean): boolean {
  let ring: readonly number[] = b.ring;
  if (ring.length / 2 > 12) { const box = orientedBox(ring); if (!box) return false; const c = Math.cos(box.angle), s = Math.sin(box.angle), L = box.length / 2, W = box.width / 2; ring = [[-L, -W], [L, -W], [L, W], [-L, W]].flatMap(([u, v]) => [box.cx + u * c - v * s, box.cz + u * s + v * c]); }
  const n = ring.length / 2;
  let gmin = Infinity, gmax = -Infinity, signed = 0;
  for (let i = 0; i < n; i++) { const g = height(ring[i * 2], ring[i * 2 + 1]); gmin = Math.min(gmin, g); gmax = Math.max(gmax, g); const j = (i + 1) % n; signed += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1]; }
  if (!Number.isFinite(gmin) || n < 3) return false;
  const tones = buildingTones(b, commercial), wall: Color = [tones.wall[0] * WINDOWED, tones.wall[1] * WINDOWED, tones.wall[2] * WINDOWED], flip = signed > 0 ? 1 : -1, base = gmin - SKY_SINK, top = buildingGround(b.ring,height,b.height).floor + b.height;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, x0 = ring[i * 2], z0 = ring[i * 2 + 1], x1 = ring[j * 2], z1 = ring[j * 2 + 1], len = Math.hypot(x1 - x0, z1 - z0);
    if (len < .05) continue;
    const nx = (z1 - z0) / len * flip, nz = -(x1 - x0) / len * flip, k = .96 + .06 * ((i * 7 + b.seed) % 5) / 4;
    const ids = [[x0, base, z0], [x1, base, z1], [x1, top, z1], [x0, top, z0]].map(p => out.vertex(p[0], p[1], p[2], nx, 0, nz, wall[0] * k, wall[1] * k, wall[2] * k));
    orientedTri(out, ids[0], ids[1], ids[2], [nx, 0, nz]); orientedTri(out, ids[0], ids[2], ids[3], [nx, 0, nz]);
  }
  const box = b.roof !== RoofShape.Flat ? orientedBox(ring) : null;
  if (box) {
    // As `building`'s pitched roof: over the oriented box 0.35 m proud, rising 34° to at most 4.5 m.
    const c = Math.cos(box.angle), s = Math.sin(box.angle), L = box.length / 2 + .35, W = box.width / 2 + .35, rise = Math.min(4.5, box.width / 2 * Math.tan(34 * Math.PI / 180));
    const inset = b.roof === RoofShape.Hip ? Math.min(L - .5, W) : 0, P = (u: number, v: number, y: number): Vec3 => [box.cx + u * c - v * s, y, box.cz + u * s + v * c];
    const e = [P(-L, -W, top), P(L, -W, top), P(L, W, top), P(-L, W, top)], r0 = P(-L + inset, 0, top + rise), r1 = P(L - inset, 0, top + rise);
    const roof = (pts: Vec3[], k: number) => { const [a, bb, cc] = pts, ux = bb[0] - a[0], uy = bb[1] - a[1], uz = bb[2] - a[2], vx = cc[0] - a[0], vy = cc[1] - a[1], vz = cc[2] - a[2]; let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz) || 1; if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; } const ids = pts.map(p => out.vertex(p[0], p[1], p[2], nx / l, ny / l, nz / l, tones.roof[0] * k, tones.roof[1] * k, tones.roof[2] * k)); for (let t = 1; t + 1 < ids.length; t++) orientedTri(out, ids[0], ids[t], ids[t + 1], [nx, ny, nz]); };
    roof([e[0], e[1], r1, r0], .92); roof([e[2], e[3], r0, r1], 1.02); roof([e[1], e[2], r1], .97); roof([e[3], e[0], r0], .97);
    return true;
  }
  const tris = earcut(ring as number[]), start = out.p.length / 3;
  for (let i = 0; i < n; i++) out.vertex(ring[i * 2], top, ring[i * 2 + 1], 0, 1, 0, ...tones.roof);
  for (let t = 0; t < tris.length; t += 3) orientedTri(out, start + tris[t], start + tris[t + 1], start + tris[t + 2], [0, 1, 0]);
  return true;
}

/** Cells (CLEARING m) holding a landmark's footprint or wall: the distant landscape lays no canopy
 *  of woods over them (`buildHorizon`), so the landmark shows where it stands in wooded land. */
const CLEARING = 64;
export function skylineClearing(world: RouteWorld, fortress?: (b: WorldBuilding) => WorldBuilding): (x: number, z: number) => boolean {
  const cells = new Set<number>(), add = (x: number, z: number) => cells.add(Math.floor(x / CLEARING) * 65536 + Math.floor(z / CLEARING));
  for (const m of skylineMarks(world, fortress)) {
    const pts = m.wall?.pts ?? m.building?.ring ?? m.ring ?? [];
    for (let i = 0; i < pts.length; i += 2) {
      add(pts[i], pts[i + 1]);
      // Along a wall's long segments too.
      if (m.wall && i + 3 < pts.length) { const steps = Math.floor(Math.hypot(pts[i + 2] - pts[i], pts[i + 3] - pts[i + 1]) / (CLEARING / 2)); for (let k = 1; k <= steps; k++) add(pts[i] + (pts[i + 2] - pts[i]) * k / (steps + 1), pts[i + 1] + (pts[i + 3] - pts[i + 1]) * k / (steps + 1)); }
    }
  }
  return (x, z) => cells.has(Math.floor(x / CLEARING) * 65536 + Math.floor(z / CLEARING));
}

export interface SkylineOptions {
  /** The streets a church may face (`churchStreets`), so its tower stands where the near one does. */
  street?: (x: number, z: number) => number;
  /** Whether a point lies on commercial land (a block's office tone). */
  commercial?: (x: number, z: number) => boolean;
  /** A building in a fortress's stone (`Fortifications.styled`), the building itself elsewhere. */
  fortress?: (b: WorldBuilding) => WorldBuilding;
  /** Triangle budget for the whole layer. */
  budget?: number;
}

/**
 * The skyline mesh of a route world, seated on `height` (the distant landscape's ground): the
 * `extra` attribute is each vertex's anchor (x, z) and 1 where no chunk draws its landmark.
 * Landmarks past the budget are left out, the least prominent first.
 */
export function buildSkyline(world: RouteWorld, height: (x: number, z: number) => number, options: SkylineOptions = {}): { mesh: MeshArrays | null; landmarks: number; triangles: number } {
  const out = new MeshBuilder(true), budget = options.budget ?? SKY_TRIANGLES;
  let stamped = 0, landmarks = 0;
  const stamp = (anchor: [number, number] | null) => {
    const e = out.e!;
    for (let v = stamped, n = out.p.length / 3; v < n; v++) { e[v * 3] = anchor ? anchor[0] : 0; e[v * 3 + 1] = anchor ? anchor[1] : 0; e[v * 3 + 2] = anchor ? 0 : 1; }
    stamped = out.p.length / 3;
  };
  for (const m of skylineMarks(world, options.fortress)) {
    const vertices = out.p.length / 3, indices = out.i.length;
    let built = false;
    if (m.kind === "wall") { wallSilhouette(m.wall!, height, out, (x, z) => stamp(m.anchor ? [x, z] : null)); built = out.i.length > indices; }
    else if (m.kind === "church") built = churchSilhouette(m.building!, height, options.street, out);
    else if (m.kind === "clock") built = clockSilhouette(m.building!, height, out);
    else if (m.kind === "tower") built = towerSilhouette(m.ring!, m.mapped ?? 0, m.roof ?? RoofShape.Flat, height, out);
    else built = blockSilhouette(m.building!, height, out, options.commercial?.(...vertexMean(m.building!.ring)) ?? false);
    if (out.i.length / 3 > budget) {
      // Over budget: this one is left out, and every one after it (less prominent).
      out.p.length = out.n.length = out.c.length = vertices * 3; out.e!.length = vertices * 3; out.i.length = indices;
      break;
    }
    if (!built) continue;
    if (m.kind !== "wall") stamp(m.anchor);
    landmarks++;
  }
  return { mesh: out.build(), landmarks, triangles: out.i.length / 3 };
}
