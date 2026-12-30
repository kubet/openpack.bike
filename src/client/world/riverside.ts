// Riverside: quay walls with a paved promenade, riprap, bank rocks, reeds and grass, rock outcrops
// on steep slopes, and timber docks (the reference sheets' riverside wall, dock, rocks, plants
// and terrain slope). Runs in the terrain worker as part of `WorldField`.
//
// Only function declarations and classes are imported from worldField.ts (it imports this module
// too): both are safe to use once the chunk work runs, whichever module loads first.
import { MeshBuilder, SegmentGrid, addBox, orientedBox, orientedQuad, orientedTri, pathHalf, quad, sideVectors, type PreparedLine, type StreetContext, type WorldField } from "./worldField";
import { AreaKind, RoadKind } from "@shared/routeWorld";
import { earcut } from "./earcut";

const hash = (a: number, b = 0) => { let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1); h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); return ((h ^ (h >>> 13)) >>> 0) / 4294967296; };
const linear = (c: number) => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
const rgb = (hex: number): [number, number, number] => [linear(((hex >> 16) & 255) / 255), linear(((hex >> 8) & 255) / 255), linear((hex & 255) / 255)];
const shade = (c: [number, number, number], k: number): [number, number, number] => [c[0] * k, c[1] * k, c[2] * k];

/** Quay walls: step along the shore, distance in from the shore line, how close a street or path
 *  must run (or the ride's centre line), how far inland the town may begin (a riverside park
 *  between them), parapet height above the promenade and wall thickness (m). */
const QUAY_STEP = 2.4, QUAY_INSET = .6, QUAY_REACH = 14, QUAY_RIDE = 28, QUAY_TOWN = 120, QUAY_PARAPET = .72, QUAY_THICK = .6;
/** A town's riverside walk (a path, footway or cycle track) this far inland also runs along a quay,
 *  unless the bank between is mapped natural (a beach, reeds, woods, scrub: NATURAL_BANK) (m). */
const QUAY_WALK = 40;
const NATURAL_BANK = new Set<AreaKind>([AreaKind.Sand, AreaKind.Wetland, AreaKind.Forest, AreaKind.Scrub]);
/** The wall's face leans back this much per metre of height (a battered quay wall), and its flat
 *  coping (0.12 m thick) overhangs both faces of the parapet by QUAY_COPING_OVER (m). */
const QUAY_BATTER = .3, QUAY_COPING_OVER = .1;
/** A quay carries on across up to this many steps of bank where no promenade runs alongside. */
const QUAY_GAP = 12;
/** A quay is at least this many steps long; a shorter stretch of wanted bank stays natural. */
const QUAY_RUN_MIN = 16;
/** The wall stands where the bank meets the water: at most QUAY_TOE_MAX out from the shore line,
 *  for a promenade at most QUAY_DROP_MAX above the water; further out it is a natural bank (m). */
const QUAY_TOE_MAX = 16, QUAY_DROP_MAX = 12;
/** The promenade is paved QUAY_PROMENADE in from the shore line; where a path, street or the ride
 *  runs within QUAY_SNAP beyond that, on to its edge, so the two meet without a strip of grass (m). */
export const QUAY_PROMENADE = 4, QUAY_SNAP = 4;
/** The promenade's slabs stand this far above the ground at its inland edge (a low kerb) (m). */
const QUAY_KERB = .05;
/** Face of large blocks in running bond (length, course height, joint) (m). */
const QUAY_BLOCK = 2.4, QUAY_COURSE = 1.1, QUAY_JOINT = .06;
const QUAY_STONE = rgb(0xc6c2b8), QUAY_COPING = rgb(0xe4e0d7), QUAY_MORTAR = rgb(0x979189), QUAY_DECK = rgb(0xcbc5b9);
/** Over the last QUAY_TAPER steps of a run the wall curves back to the shore line, where the
 *  bank still stands at the promenade's height, so the quay meets the natural bank without a
 *  cut end standing over the water. */
const QUAY_TAPER = 4;
/** Pillars (as the reference quay): every QUAY_PILLAR metres, QUAY_PILLAR_SIDE square, standing
 *  QUAY_PILLAR_RISE above the parapet under a cap. (Benches on the promenade are street furniture.) */
export const QUAY_PILLAR = 14;
const QUAY_PILLAR_SIDE = 1.15, QUAY_PILLAR_RISE = .55;
/** Riprap along the wall's foot: a boulder every RIPRAP_STEP, where the bed lies at most
 *  RIPRAP_DEPTH under the water (deeper, a boulder could not break the surface) (m). */
const RIPRAP_STEP = 1.7, RIPRAP_DEPTH = 2.4;
/** Natural banks: shore samples every BANK_STEP; on a share of them a rock cluster at the
 *  waterline (more in town, where banks are armoured), a reed clump or a grass tuft, never on a
 *  quay, a path or the ride; the waterline is searched up to WATERLINE_MAX out (m). */
const BANK_STEP = 6, BANK_ROCK = .14, BANK_ROCK_TOWN = .42, BANK_REEDS = .22, BANK_TUFT = .24, WATERLINE_MAX = 20;
/** Rock outcrops on steep natural ground (the reference terrain slope): a jittered SLOPE_CELL grid,
 *  kept where the ground rises more than SLOPE_MIN per metre, SLOPE_SHARE of those (m). */
const SLOPE_CELL = 13, SLOPE_MIN = .7, SLOPE_SHARE = .35;
/** Timber docks (a footway deck ending out on the water): boards, a beam, posts every DOCK_POST
 *  into the bed, mooring bollards at the water end and every DOCK_BOLLARD over the water (m). */
const DOCK_HALF_MIN = 1.1, DOCK_BOARD = .3, DOCK_POST = 3, DOCK_BEAM = .32, DOCK_BOLLARD = 9;
const DOCK_WOOD = rgb(0xb0916c), DOCK_BEAM_WOOD = rgb(0x806a55), DOCK_POST_TONE = rgb(0x736d66), BOLLARD = rgb(0x4a4e55);
/** A mapped pier's deck: level with the bank it leaves, or PIER_FLOAT above the water when it lies
 *  wholly out on it (a pontoon); boards in pieces of at most PIER_PIECE along it (m). */
const PIER_FLOAT = .8, PIER_PIECE = 4;

/** One step of a quay along the shore: the shore point (px, pz), the inland normal, how far inland
 *  the promenade reaches (`inner`) and how far out the wall stands (`toe`), the deck height y, the
 *  water level, and the arc length s along the ring (the block bond and the pillars follow it, so
 *  chunks agree). */
export interface QuaySample { px: number; pz: number; nx: number; nz: number; inner: number; toe: number; y: number; level: number; s: number }
/** How far out from the shore point the wall's face stands at the parapet's top: the toe, less the
 *  face's lean up from the water; at least the parapet's thickness (m). */
const wallTop = (q: QuaySample) => Math.max(QUAY_THICK + .25, q.toe - QUAY_BATTER * (q.y + QUAY_PARAPET - q.level));
/** The parapet's land face along a quay step's inland normal from its shore point (negative: out
 *  over the water): where the promenade's slabs end at the wall (street furniture lines up on it). */
export const parapetFace = (q: QuaySample) => QUAY_THICK - wallTop(q);
/** A mapped pier (OSM man_made=pier): its deck outline, bounds and the axis its boards run along. */
interface Pier { ring: number[]; minX: number; minZ: number; maxX: number; maxZ: number; angle: number }
/** Props for the terrain worker's instanced scatter: records of x, y, z, yaw, sx, sy, sz, tint. */
export type BankProps = Partial<Record<"boulder" | "slab" | "tuft" | "reeds", number[]>>;
type Height = (x: number, z: number) => number;
type NearRide = (x: number, z: number, margin: number) => boolean;

export class Riverside {
  /** Quay runs per street context (one chunk's work), and the current chunk's promenade decks. */
  private readonly cache = new WeakMap<StreetContext, QuaySample[][]>();
  private decks: SegmentGrid | null = null;
  private readonly probe = { edge: 0, d: 0, y: 0, half: 0, tag: 0, t: 0 };
  private mapped: Pier[] | null = null;
  // Created with the field, before its own fields are set: everything is read on first use.
  constructor(private readonly field: WorldField) {}

  private get piers(): Pier[] {
    return this.mapped ??= (this.field.world.piers ?? []).map(ring => {
      let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < ring.length; i += 2) { minX = Math.min(minX, ring[i]); maxX = Math.max(maxX, ring[i]); minZ = Math.min(minZ, ring[i + 1]); maxZ = Math.max(maxZ, ring[i + 1]); }
      return { ring, minX, minZ, maxX, maxZ, angle: orientedBox(ring)?.angle ?? 0 };
    });
  }

  /** Whether (x, z) lies on a mapped pier's deck. */
  pierAt(x: number, z: number): boolean { return this.pierUnder(x, z) !== null; }

  /** The mapped pier whose outline holds (x, z), if any. */
  private pierUnder(x: number, z: number): Pier | null {
    for (const p of this.piers) {
      if (x < p.minX || x > p.maxX || z < p.minZ || z > p.maxZ) continue;
      let inside = false;
      for (let i = 0, n = p.ring.length / 2, j = n - 1; i < n; j = i++) { const zi = p.ring[i * 2 + 1], zj = p.ring[j * 2 + 1]; if ((zi > z) !== (zj > z) && x < (p.ring[j * 2] - p.ring[i * 2]) * (z - zi) / (zj - zi) + p.ring[i * 2]) inside = !inside; }
      if (inside) return p;
    }
    return null;
  }

  /** A pier's deck height: level with the highest bank under its outline (the ground there
   *  standing clear of the water, mapped water or not; a quay's promenade is that ground plus its
   *  kerb), else afloat PIER_FLOAT above the water; null for a pier on dry land. */
  private pierDeck(pier: Pier, height: Height): { y: number; level: number } | null {
    const f = this.field, ring = pier.ring, n = ring.length / 2;
    let level = -Infinity, bank = -Infinity;
    for (let i = 0; i < n; i++) level = Math.max(level, f.waterLevelAt(ring[i * 2], ring[i * 2 + 1]) ?? -Infinity);
    if (level === -Infinity) level = f.waterLevelAt((pier.minX + pier.maxX) / 2, (pier.minZ + pier.maxZ) / 2) ?? -Infinity;
    if (level === -Infinity) return null;
    for (let i = 0; i < n; i++) { const g = height(ring[i * 2], ring[i * 2 + 1]); if (g > level + .3) bank = Math.max(bank, g); }
    return { y: bank > -Infinity ? Math.max(bank + QUAY_KERB, level + .6) : level + PIER_FLOAT, level };
  }

  /** Scatter clearance: distance outside the promenade (negative on it), and −1 on a pier deck. */
  clearance(x: number, z: number, reach = 8): number { return this.pierAt(x, z) ? -1 : this.quayEdge(x, z, reach); }

  /** Start of a chunk's meshes: its quays (the docks and the scatter keep off their promenade). */
  begin(x0: number, z0: number, x1: number, z1: number, height: Height, street: StreetContext | undefined, nearRide: NearRide) {
    this.decks = null;
    if (street) this.quays(x0, z0, x1, z1, height, street, nearRide);
  }

  /** Distance outside the promenade built by the current chunk's quays (negative on it), within
   *  `reach`: the scatter and the docks keep off it. */
  quayEdge(x: number, z: number, reach = 8): number { if (!this.decks) return Infinity; const hit = this.decks.nearest(x, z, reach, this.probe); return hit.tag >= 0 ? hit.edge : Infinity; }

  /**
   * Quays (the reference quay and riverside wall): where the town meets mapped water (town ground
   * at the shore or within QUAY_TOWN inland) and a street or path runs along it (within
   * QUAY_REACH of the shore, the ride within QUAY_RIDE, or a riverside walk within QUAY_WALK over
   * a bank not mapped natural), a paved promenade runs from its
   * inland edge out over the bank to a stone wall reaching the water where the bank does. The
   * wall's face leans back (QUAY_BATTER) in large faceted blocks in running bond; a parapet of
   * faceted stone stands above the promenade under a wide flat coping, with a capped pillar every
   * QUAY_PILLAR metres (an opening where a path, a landing stage or a level pier meets it). The
   * promenade's slabs are drawn by the sidewalk material on `decks`; riprap at the wall's foot
   * comes from `bankProps`; `quays` gives the promenade band (its inland edge, the parapet's line)
   * to anything placed on it, such as benches facing the water.
   */
  quayWalls(x0: number, z0: number, x1: number, z1: number, height: Height, out: MeshBuilder, decks: MeshBuilder, street: StreetContext, nearRide: NearRide) {
    const inChunk = (x: number, z: number) => x >= x0 && x < x1 && z >= z0 && z < z1;
    const face = (ax: number, az: number, bx: number, bz: number, ya0: number, ya1: number, yb0: number, yb1: number, n: number[], c: [number, number, number], to = out) => {
      const v = [to.vertex(ax, ya0, az, n[0], 0, n[2], ...c), to.vertex(bx, yb0, bz, n[0], 0, n[2], ...c), to.vertex(bx, yb1, bz, n[0], 0, n[2], ...c), to.vertex(ax, ya1, az, n[0], 0, n[2], ...c)];
      orientedQuad(to, v[0], v[1], v[2], v[3], n);
    };
    const flat = (pts: number[][], c: [number, number, number], to = out) => { const v = pts.map(p => to.vertex(p[0], p[1], p[2], 0, 1, 0, ...c)); orientedQuad(to, v[0], v[1], v[2], v[3], [0, 1, 0]); };
    // A quad as two triangles, each its own tone (faceted stone), the diagonal chosen by `flip`.
    const facets = (p: number[][], n: number[], c0: [number, number, number], c1: [number, number, number], flip: boolean) => {
      for (const [tri, c] of [[flip ? [0, 1, 2] : [0, 1, 3], c0], [flip ? [0, 2, 3] : [1, 2, 3], c1]] as [number[], [number, number, number]][]) {
        const v = tri.map(k => out.vertex(p[k][0], p[k][1], p[k][2], n[0], n[1], n[2], ...c));
        orientedTri(out, v[0], v[1], v[2], n);
      }
    };
    // Along a sample's normal: the shore point moved inland (d > 0) or out over the water (d < 0).
    const at = (q: QuaySample, d: number) => [q.px + q.nx * d, q.pz + q.nz * d];
    // The wall's face: out from the shore by `top` at the parapet's top, leaning out QUAY_BATTER
    // per metre down, so it reaches the water where the bank does.
    const top = wallTop;
    const out1 = (q: QuaySample, h: number) => top(q) + QUAY_BATTER * (q.y + QUAY_PARAPET - h);
    const lean = 1 / Math.hypot(1, QUAY_BATTER);
    for (const run of this.quays(x0, z0, x1, z1, height, street, nearRide)) {
      const foot = run[0].level - 1;
      // An opening in the parapet where a path, a landing stage or a pier level with the promenade meets the wall.
      const open = run.map(q => {
        const [x, z] = at(q, -top(q) + QUAY_THICK / 2), [ox, oz] = at(q, -top(q) - 1), pier = this.pierUnder(x, z) ?? this.pierUnder(ox, oz), deck = pier && this.pierDeck(pier, height);
        return this.field.roadEdge(x, z, 3) < .3 || !!deck && Math.abs(deck.y - q.y) < .6;
      });
      for (let i = 0; i < run.length; i++) {
        const b = run[i], a = run[i - 1], ib = at(b, -top(b) + QUAY_THICK), eb = at(b, b.inner);
        // Run ends: close the section from the promenade's edge out to the wall's face and down its
        // lean to the foot, above the ground under it (metre by metre, so only what stands clear of
        // the bank is drawn).
        for (const end of [i === 0 ? -1 : 0, i === run.length - 1 ? 1 : 0]) {
          const tb = b.y + (open[i] ? 0 : QUAY_PARAPET), reach = out1(b, foot);
          if (!end || !inChunk(...(at(b, -top(b)) as [number, number]))) continue;
          const o = run[i - end] ?? b, tx = b.px - o.px, tz = b.pz - o.pz, tl = Math.hypot(tx, tz) || 1, n = [tx / tl, 0, tz / tl];
          const upper = (d: number) => d < top(b) - QUAY_THICK ? b.y : d <= top(b) ? tb : tb - (d - top(b)) / QUAY_BATTER;
          const lower = (d: number) => { const [x, z] = at(b, -d); return Math.max(foot, Math.min(b.y, height(x, z)) - .3); };
          const steps = Math.max(2, Math.ceil(b.inner + reach));
          for (let k = 0; k < steps; k++) {
            const d0 = -b.inner + (b.inner + reach) * k / steps, d1 = -b.inner + (b.inner + reach) * (k + 1) / steps, p0 = at(b, -d0), p1 = at(b, -d1);
            if (upper(d0) - lower(d0) < .01 && upper(d1) - lower(d1) < .01) continue;
            face(p0[0], p0[1], p1[0], p1[1], Math.min(lower(d0), upper(d0)), upper(d0), Math.min(lower(d1), upper(d1)), upper(d1), n, shade(QUAY_STONE, .9));
          }
        }
        if (!a) continue;
        const fa = at(a, -top(a)), fb = at(b, -top(b)), ia = at(a, -top(a) + QUAY_THICK), ea = at(a, a.inner);
        if (!inChunk((fa[0] + fb[0]) / 2, (fa[1] + fb[1]) / 2)) continue;
        const gap = open[i] || open[i - 1], ta = a.y + (gap ? 0 : QUAY_PARAPET), tb = b.y + (gap ? 0 : QUAY_PARAPET);
        const ex = fb[0] - fa[0], ez = fb[1] - fa[1], el = Math.hypot(ex, ez) || 1;
        let wx = ez / el, wz = -ex / el;
        if (wx * (a.nx + b.nx) + wz * (a.nz + b.nz) > 0) { wx = -wx; wz = -wz; }
        const land = [-wx, 0, -wz], slope = [wx * lean, QUAY_BATTER * lean, wz * lean];
        // The face at fraction t from a to b, height h, `proud` out from the mortar.
        const P = (t: number, h: number, proud = 0) => {
          const da = out1(a, h), db = out1(b, h), [xa, za] = at(a, -da), [xb, zb] = at(b, -db);
          return [xa + (xb - xa) * t + slope[0] * proud, h + slope[1] * proud, za + (zb - za) * t + slope[2] * proud];
        };
        // Water face: a mortar backing leaning down to the foot, and on it large blocks in running
        // bond, course by course from the top (parallel to the coping) to below the swell, each
        // block two facets of its own tones.
        {
          const v = [P(0, foot), P(1, foot), P(1, tb), P(0, ta)].map(p => out.vertex(p[0], p[1], p[2], slope[0], slope[1], slope[2], ...QUAY_MORTAR));
          orientedQuad(out, v[0], v[1], v[2], v[3], slope);
        }
        for (let r = 0; ta - r * QUAY_COURSE > a.level - .6 || tb - r * QUAY_COURSE > b.level - .6; r++) {
          const offset = r % 2 ? QUAY_BLOCK / 2 : 0;
          for (let k = Math.floor((a.s - offset) / QUAY_BLOCK); k * QUAY_BLOCK + offset < b.s; k++) {
            const u0 = Math.max(a.s, k * QUAY_BLOCK + offset + QUAY_JOINT / 2), u1 = Math.min(b.s, (k + 1) * QUAY_BLOCK + offset - QUAY_JOINT / 2);
            if (u1 <= u0) continue;
            const t0 = (u0 - a.s) / (b.s - a.s), t1 = (u1 - a.s) / (b.s - a.s), h0 = ta + (tb - ta) * t0 - r * QUAY_COURSE, h1 = ta + (tb - ta) * t1 - r * QUAY_COURSE;
            const lo = QUAY_COURSE - QUAY_JOINT / 2, hi = QUAY_JOINT / 2, tone = (o: number) => shade(QUAY_STONE, .84 + hash(k * 3 + o, r * 7919 + 13) * .2);
            facets([P(t0, h0 - lo, .02), P(t1, h1 - lo, .02), P(t1, h1 - hi, .02), P(t0, h0 - hi, .02)], slope, tone(0), tone(1), (k + r) % 2 === 0);
          }
        }
        // The promenade: slabs from its inland edge to the parapet, level across; a low kerb face
        // down into the ground on the land side.
        flat([[ea[0], a.y, ea[1]], [eb[0], b.y, eb[1]], [ib[0], b.y, ib[1]], [ia[0], a.y, ia[1]]], shade(QUAY_DECK, .97 + hash(Math.round(a.s)) * .06), decks);
        face(ea[0], ea[1], eb[0], eb[1], height(ea[0], ea[1]) - .3, a.y, height(eb[0], eb[1]) - .3, b.y, land, shade(QUAY_DECK, .82), decks);
        // Parapet: its land face in faceted stone (two triangles a step, the diagonal alternating,
        // each its own tone, as the gameplay quay) under a wide flat coping overhanging both faces.
        const step = Math.round(a.s / QUAY_STEP), tone = (o: number) => shade(QUAY_STONE, .9 + hash(step, o) * .14);
        if (!gap) facets([[ia[0], a.y, ia[1]], [ib[0], b.y, ib[1]], [ib[0], tb, ib[1]], [ia[0], ta, ia[1]]], land, tone(1), tone(2), step % 2 === 0);
        const c = QUAY_COPING_OVER, ca = at(a, -top(a) - c), cb = at(b, -top(b) - c), cia = at(a, -top(a) + QUAY_THICK + c), cib = at(b, -top(b) + QUAY_THICK + c);
        flat([[ca[0], ta + .12, ca[1]], [cb[0], tb + .12, cb[1]], [cib[0], tb + .12, cib[1]], [cia[0], ta + .12, cia[1]]], QUAY_COPING);
        face(ca[0], ca[1], cb[0], cb[1], ta - .02, ta + .12, tb - .02, tb + .12, [wx, 0, wz], shade(QUAY_COPING, .9));
        face(cia[0], cia[1], cib[0], cib[1], ta - .02, ta + .12, tb - .02, tb + .12, land, shade(QUAY_COPING, .88));
        // Pillars rising from the wall through the parapet, capped (the reference quay).
        if (!gap && Math.floor(a.s / QUAY_PILLAR) !== Math.floor(b.s / QUAY_PILLAR)) {
          const [cx, cz] = at(b, -top(b) + QUAY_THICK / 2), h = QUAY_PILLAR_SIDE / 2, crown = tb + QUAY_PILLAR_RISE, angle = Math.atan2(ez, ex);
          addBox(out, cx, cz, b.y - 1.5, crown, h, h, angle, shade(QUAY_STONE, 1.02));
          addBox(out, cx, cz, crown, crown + .12, h + .07, h + .07, angle, QUAY_COPING);
          addBox(out, cx, cz, crown + .12, crown + .24, h - .08, h - .08, angle, shade(QUAY_COPING, .95));
        }
      }
    }
  }

  /** Quay runs near a chunk (with a margin, so neighbouring chunks agree on the shared ends), cached
   *  per street context (one chunk's work): meshes, riprap and scatter clearance all use them. */
  quays(x0: number, z0: number, x1: number, z1: number, height: Height, street: StreetContext, nearRide: NearRide): QuaySample[][] {
    const cached = this.cache.get(street);
    if (cached) return cached;
    const runs: QuaySample[][] = [], closed = new Set<QuaySample[]>(), pad = QUAY_TOE_MAX + QUAY_STEP * (QUAY_GAP + 5) + 4;
    // Walks near the chunk (paths, footways, cycle tracks on the ground), for the riverside-walk rule.
    this.walks = this.field.streetsIn(x0 - pad - QUAY_WALK, z0 - pad - QUAY_WALK, x1 + pad + QUAY_WALK, z1 + pad + QUAY_WALK).filter(l => !l.bridge && !l.rail && l.kind >= RoadKind.Path && l.kind !== RoadKind.Steps);
    for (const index of this.field.watersNear(x0 - pad, z0 - pad, x1 + pad, z1 + pad)) {
      const water = this.field.world.water[index], level = water.level ?? 0;
      for (const ring of water.rings) {
        // Samples every QUAY_STEP of arc length from the ring's first vertex, so every chunk takes
        // the same ones; only those near this chunk are tested: first whether the town's promenade
        // wants a wall there (cheap), then, within QUAY_GAP steps of one that does, whether one can
        // stand there (a survey of the bank). Null where no wall can stand.
        const m = ring.length / 2, shore: ({ px: number; pz: number; nx: number; nz: number; s: number } | null)[] = [], wanted: boolean[] = [];
        let s = 0, next = 0;
        for (let i = 0; i < m; i++) {
          const j = (i + 1) % m, ax = ring[i * 2], az = ring[i * 2 + 1], bx = ring[j * 2], bz = ring[j * 2 + 1], len = Math.hypot(bx - ax, bz - az);
          if (len < 1e-6) continue;
          const near = Math.max(ax, bx) >= x0 - pad && Math.min(ax, bx) <= x1 + pad && Math.max(az, bz) >= z0 - pad && Math.min(az, bz) <= z1 + pad;
          for (; next <= s + len; next += QUAY_STEP) {
            const d = next - s, px = ax + (bx - ax) * d / len, pz = az + (bz - az) * d / len;
            if (!(near && px >= x0 - pad && px <= x1 + pad && pz >= z0 - pad && pz <= z1 + pad)) { shore.push(null); wanted.push(false); continue; }
            // Inland: whichever side of the shore line is dry (rings run either way round, and tile
            // seams cut through the river, where neither side is).
            let nx = -(bz - az) / len, nz = (bx - ax) / len;
            if (this.field.waterLevelAt(px + nx * QUAY_INSET, pz + nz * QUAY_INSET) !== undefined) { nx = -nx; nz = -nz; }
            shore.push({ px, pz, nx, nz, s: next }); wanted.push(this.wanted(px + nx * QUAY_INSET, pz + nz * QUAY_INSET, nx, nz, street));
          }
          s += len;
        }
        const samples: (QuaySample | null)[] = shore.map(() => null);
        for (let k = 0, last = -Infinity; k < shore.length; k++) {
          if (wanted[k]) last = k;
          else { let ahead = false; for (let e = k + 1; e <= k + QUAY_GAP + 1 && e < shore.length && !ahead; e++) ahead = wanted[e]; if (!ahead && k - last > QUAY_GAP + 1) continue; }
          const o = shore[k];
          if (!o) continue;
          const q = this.sample(o.px, o.pz, o.nx, o.nz, level, height, street, nearRide);
          if (q) q.s = o.s; else wanted[k] = false;
          samples[k] = q;
        }
        // A ring walled all round its first vertex: start the walk after its last gap instead
        // (arc lengths go on past the perimeter, so the bond and the pillars carry on).
        const gapAt = samples.lastIndexOf(null), first = runs.length;
        if (gapAt > 0 && samples[0]) {
          for (let k = gapAt + 1; k < samples.length; k++) samples[k]!.s -= s;
          samples.unshift(...samples.splice(gapAt + 1)); wanted.unshift(...wanted.splice(gapAt + 1));
        }
        // Walls where the town's promenade runs, carried across short stretches between (up to
        // QUAY_GAP steps) where the bank could take one, so a quay does not stop and start.
        let run: QuaySample[] | null = null, pending: QuaySample[] = [];
        samples.forEach((q, k) => {
          if (!q) { run = null; pending = []; return; }
          if (wanted[k]) { if (run) run.push(...pending); else runs.push(run = []); run.push(q); pending = []; return; }
          if (run) { pending.push(q); if (pending.length > QUAY_GAP) { run = null; pending = []; } }
        });
        // A quay all round a pond has no ends to taper.
        if (gapAt < 0 && runs.length === first + 1 && runs[first].length === samples.length) closed.add(runs[first]);
      }
    }
    // The wall line: out to where the bank meets the water, widened to the furthest toe nearby and
    // eased along the run, so the face runs straight past the elevation data's bumps; the deck
    // eased likewise, never below the ground it covers; the inland edge never past a path's edge.
    const kept = runs.filter(run => run.length >= QUAY_RUN_MIN);
    for (const run of kept) {
      const toe = run.map((_, i) => Math.max(...run.slice(Math.max(0, i - 2), i + 3).map(q => q.toe)) + .5);
      const top = run.map(q => q.y), inner = run.map(q => q.inner);
      run.forEach((q, i) => {
        const near = toe.slice(Math.max(0, i - 2), i + 3), tops = top.slice(Math.max(0, i - 2), i + 3);
        q.toe = near.reduce((sum, v) => sum + v, 0) / near.length;
        q.y = Math.max(top[i], tops.reduce((sum, v) => sum + v, 0) / tops.length);
        q.inner = Math.min(...inner.slice(Math.max(0, i - 1), i + 2));
      });
      if (closed.has(run)) continue;
      for (let k = 0; k < Math.min(QUAY_TAPER, run.length >> 1); k++) {
        const t = (k + 1) / (QUAY_TAPER + 1), f = t * t * (3 - 2 * t);
        for (const q of [run[k], run[run.length - 1 - k]]) q.toe = QUAY_THICK + .3 + (q.toe - QUAY_THICK - .3) * f;
      }
    }
    this.cache.set(street, kept);
    // Scatter and docks keep off the promenade, from its inland edge to the wall.
    const grid = new SegmentGrid(40);
    for (const run of kept) for (let i = 1; i < run.length; i++) {
      const a = run[i - 1], b = run[i], ma = (a.inner - a.toe) / 2, mb = (b.inner - b.toe) / 2;
      grid.add(a.px + a.nx * ma, a.pz + a.nz * ma, 0, b.px + b.nx * mb, b.pz + b.nz * mb, 0, Math.max(a.inner + a.toe, b.inner + b.toe) / 2, 0);
    }
    this.decks = grid;
    return kept;
  }

  /** Whether the town's promenade runs along a quay step: a street or path on the ground (a bridge
   *  overhead does not count) within QUAY_REACH of the shore, or the ride within QUAY_RIDE, and
   *  town ground here or within QUAY_TOWN inland, behind a riverside park. */
  private wanted(x: number, z: number, nx: number, nz: number, street: StreetContext): boolean {
    if (this.field.waterLevelAt(x, z) !== undefined) return false;
    if (!(street.ride(x, z, QUAY_RIDE) < QUAY_RIDE || this.field.pavedEdge(x, z, QUAY_REACH + 2, street.town) < QUAY_REACH)) {
      // A riverside walk further inland, over a bank the town has not left natural.
      if (this.walkEdge(x, z, QUAY_WALK) >= QUAY_WALK) return false;
      for (const d of [0, 8, 16]) if (NATURAL_BANK.has(this.field.coverAt(x + nx * d, z + nz * d))) return false;
    }
    for (let d = 0; d <= QUAY_TOWN; d += QUAY_TOWN / 3) if (street.town(x + nx * d, z + nz * d)) return true;
    return false;
  }

  /** Distance outside the nearest walk of the current quay survey (`walks`), within `reach`. */
  private walks: PreparedLine[] = [];
  private walkEdge(x: number, z: number, reach: number): number {
    let best = reach;
    for (const l of this.walks) {
      if (x < l.box.minX - reach || x > l.box.maxX + reach || z < l.box.minZ - reach || z > l.box.maxZ + reach) continue;
      const half = pathHalf(l);
      for (let i = 1; i < l.x.length; i++) {
        const ax = l.x[i - 1], az = l.z[i - 1], dx = l.x[i] - ax, dz = l.z[i] - az, l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
        best = Math.min(best, Math.hypot(ax + dx * t - x, az + dz * t - z) - half);
      }
    }
    return best;
  }

  /** One quay step at shore point (px, pz) with the land inland along (nx, nz), or null where no
   *  wall can stand: the bank too wide or too high to wall, or something (a moored boat, a street,
   *  the ride, a building) on it. */
  private sample(px: number, pz: number, nx: number, nz: number, level: number, height: Height, street: StreetContext, nearRide: NearRide): QuaySample | null {
    const f = this.field, x = px + nx * QUAY_INSET, z = pz + nz * QUAY_INSET;
    if (f.waterLevelAt(x, z) !== undefined || f.inBuilding(x, z) || f.carriagewayEdge(x, z, 3) <= .5 || nearRide(x, z, -.5)) return null;
    if (height(x, z) - level > QUAY_DROP_MAX) return null;
    // Out: the first point where the bank reaches the water.
    let top = -Infinity, toe = -1;
    for (let d = 1; d <= QUAY_TOE_MAX; d++) {
      const qx = px - nx * d, qz = pz - nz * d;
      if (f.waterLevelAt(qx, qz) === undefined) return null;
      const g = height(qx, qz);
      if (g <= level + .2) { toe = d; break; }
      top = Math.max(top, g);
    }
    if (toe < 0) return null;
    // Nothing on the bank the wall would stand across: a building, the ride, a street.
    for (const k of [.5, 1]) {
      const qx = px - nx * toe * k, qz = pz - nz * toe * k;
      if (f.inBuilding(qx, qz) || nearRide(qx, qz, 0) || f.carriagewayEdge(qx, qz, 3) < .5) return null;
    }
    // In: the promenade's inland edge. It stops where it meets paved ground (a painted path,
    // street or sidewalk, the ridden street's as any other's), a building or water; past
    // QUAY_PROMENADE it reaches on (up to QUAY_SNAP) only to meet one of them, so the two
    // surfaces share an edge instead of leaving a strip of grass between.
    const blocked = (d: number) => { const qx = px + nx * d, qz = pz + nz * d; return f.inBuilding(qx, qz) || f.waterLevelAt(qx, qz) !== undefined; };
    let inner = QUAY_PROMENADE, clear = -Infinity;
    for (let d = QUAY_INSET, prev = QUAY_INSET; d <= QUAY_PROMENADE + QUAY_SNAP; prev = d, d += .5) {
      // No paint within the distance to it (it is a distance), so it is asked again only past that.
      if (d >= clear) {
        const edge = f.pavedEdge(px + nx * d, pz + nz * d, QUAY_PROMENADE + QUAY_SNAP - d + 1, street.town);
        // On paint: its edge is where the distance says (it runs straight at this scale).
        if (edge <= 0) { inner = Math.max(QUAY_INSET, d + Math.max(edge, prev - d)); break; }
        clear = d + edge;
      }
      if (!blocked(d)) continue;
      // Anything else: its edge found by halving the last step.
      let lo = prev, hi = d;
      for (let k = 0; k < 4; k++) { const mid = (lo + hi) / 2; if (blocked(mid)) hi = mid; else lo = mid; }
      inner = Math.max(QUAY_INSET, lo);
      break;
    }
    for (let d = QUAY_INSET; d <= inner; d += 1) top = Math.max(top, height(px + nx * d, pz + nz * d));
    top = Math.max(top, height(px + nx * inner, pz + nz * inner));
    return { px, pz, nx, nz, inner, toe, y: top + QUAY_KERB, level, s: 0 };
  }

  /**
   * Bank props for a chunk, as scatter records: riprap boulders along the foot of the quay walls,
   * and on natural banks, a few rock clusters at the waterline (more in town, where banks are
   * armoured), reed clumps on gentle wet shores and grass tufts up the bank (the reference sheet's
   * rocks and grass). Every prop sits on the ground, none on a quay, a path, a street, the ride or
   * in a building.
   */
  bankProps(cx: number, cz: number, size: number, height: Height, nearRide: NearRide, street?: StreetContext): BankProps {
    const f = this.field, x0 = cx * size, z0 = cz * size, x1 = x0 + size, z1 = z0 + size, out: BankProps = {};
    const inChunk = (x: number, z: number) => x >= x0 && x < x1 && z >= z0 && z < z1;
    const push = (kind: keyof BankProps, x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number, tint: number) => (out[kind] ??= []).push(x, y, z, yaw, sx, sy, sz, tint);
    const clear = (x: number, z: number, margin: number) => inChunk(x, z) && f.roadEdge(x, z, 3) > margin && f.streamEdge(x, z, 3) > .3 && !f.inBuilding(x, z) && !nearRide(x, z, 1.5) && this.quayEdge(x, z, 4) > .8 && !this.pierAt(x, z);
    // Riprap: a row of boulders against the wall's foot, big enough to break the surface.
    for (const run of street ? this.quays(x0, z0, x1, z1, height, street, nearRide) : []) {
      for (let i = 1; i < run.length; i++) {
        const a = run[i - 1], b = run[i];
        for (let k = Math.ceil(a.s / RIPRAP_STEP); k * RIPRAP_STEP < b.s; k++) {
          const t = (k * RIPRAP_STEP - a.s) / (b.s - a.s), r = (o: number) => hash(k * 31 + o, Math.round(a.level * 10));
          if (r(1) > .85) continue;
          const nx = a.nx + (b.nx - a.nx) * t, nz = a.nz + (b.nz - a.nz) * t, toe = a.toe + (b.toe - a.toe) * t, off = .2 + r(2) * .3;
          const x = a.px + (b.px - a.px) * t - nx * (toe + off), z = a.pz + (b.pz - a.pz) * t - nz * (toe + off);
          if (!inChunk(x, z)) continue;
          const g = height(x, z), rise = a.level + .6 + r(3) * .6 - g;
          if (rise > RIPRAP_DEPTH || rise < .2) continue;
          const slab = r(4) > .6, w = Math.min(1.7, Math.max(.8, rise * .75 + .3)) * (slab ? .7 : 1);
          push(slab ? "slab" : "boulder", x, g - .08, z, r(5) * Math.PI * 2, w * (.9 + r(6) * .25), rise + .08, w, .82 + r(7) * .28);
        }
      }
    }
    // Natural banks: walk every shore near the chunk, find the waterline, dress a few samples.
    for (const index of f.watersNear(x0, z0, x1, z1)) {
      const level = f.world.water[index].level ?? 0;
      for (const ring of f.world.water[index].rings) {
        for (let i = 0, m = ring.length / 2; i < m; i++) {
          const j = (i + 1) % m, ax = ring[i * 2], az = ring[i * 2 + 1], bx = ring[j * 2], bz = ring[j * 2 + 1], len = Math.hypot(bx - ax, bz - az);
          if (len < 1e-6 || Math.max(ax, bx) < x0 - WATERLINE_MAX || Math.min(ax, bx) > x1 + WATERLINE_MAX || Math.max(az, bz) < z0 - WATERLINE_MAX || Math.min(az, bz) > z1 + WATERLINE_MAX) continue;
          for (let d = BANK_STEP / 2; d < len; d += BANK_STEP) {
            const px = ax + (bx - ax) * d / len, pz = az + (bz - az) * d / len, r = (o: number) => hash(Math.round(px * 4) * 7 + o, Math.round(pz * 4));
            let nx = -(bz - az) / len, nz = (bx - ax) / len;
            if (f.waterLevelAt(px + nx, pz + nz) !== undefined) { nx = -nx; nz = -nz; }
            if (f.waterLevelAt(px + nx, pz + nz) !== undefined || this.quayEdge(px, pz, 4) < 2) continue;
            const town = street?.town(px + nx * 4, pz + nz * 4) ?? false, rock = town ? BANK_ROCK_TOWN : BANK_ROCK;
            const pick = r(1), kind = pick < rock ? 0 : pick < rock + BANK_REEDS * (town ? .4 : 1) ? 1 : pick < rock + BANK_REEDS + BANK_TUFT ? 2 : -1;
            if (kind < 0) continue;
            // The waterline: where the ground crosses the water level, out from (or back in from) the shore line.
            let w = -Infinity;
            for (let e = -4; e <= WATERLINE_MAX; e += .5) if (height(px - nx * e, pz - nz * e) < level) { w = e; break; }
            if (w < -3.5) continue;
            const yaw = r(4) * Math.PI * 2, tint = .86 + r(5) * .24;
            if (kind === 0) {
              // A cluster of two or three rocks astride the waterline, the largest in the middle.
              for (let c = 0, n = 2 + (r(9) < .5 ? 1 : 0); c < n; c++) {
                const off = w - .3 + (c - 1) * .5 + r(10 + c) * .5, side = (c - (n - 1) / 2) * 1.3 + (r(20 + c) - .5) * .6;
                const x = px - nx * off + nz * side, z = pz - nz * off - nx * side;
                if (!clear(x, z, .6)) continue;
                const g = height(x, z), slope = Math.abs(height(x + nx, z + nz) - height(x - nx, z - nz)) / 2, s = (c === 1 ? .75 : .45) + r(30 + c) * .45;
                if (g < level - s * .7) continue;
                const slab = r(40 + c) > .55, wd = slab ? s * 1.25 : s;
                push(slab ? "slab" : "boulder", x, g - .12 * s - slope * .35 * s, z, yaw + c * 2.1, wd * (1 + r(50 + c) * .3), s * (.8 + r(60 + c) * .35), wd, tint);
              }
              continue;
            }
            // Reeds from just in the water to just above it, tufts up the bank.
            const off = kind === 1 ? w - 1 + r(2) * 1.8 : w - 1.8 - r(2) * 2.6, x = px - nx * off, z = pz - nz * off;
            if (!clear(x, z, .6)) continue;
            const g = height(x, z), slope = Math.abs(height(x + nx, z + nz) - height(x - nx, z - nz)) / 2;
            if (kind === 1 && (slope > .3 || g < level - .45)) continue;
            if (kind === 2 && (slope > .6 || g < level + .15)) continue;
            const s = kind === 1 ? .8 + r(3) * .5 : .7 + r(3) * .5;
            push(kind === 1 ? "reeds" : "tuft", x, g - .04, z, yaw, s, s * (.85 + r(7) * .3), s, tint);
          }
        }
      }
    }
    this.slopeRocks(x0, z0, size, height, nearRide, street, push, clear);
    return out;
  }

  /** Rock outcrops on steep natural ground (the reference terrain slope: rock breaking through a
   *  grassy slope, a boulder at its foot): out of town, off paths, streets and the ride. Each rock
   *  is seated on the lowest ground under it, so it never floats on the downhill side. */
  private slopeRocks(x0: number, z0: number, size: number, height: Height, nearRide: NearRide, street: StreetContext | undefined, push: (kind: keyof BankProps, x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number, tint: number) => void, clear: (x: number, z: number, margin: number) => boolean) {
    const f = this.field, n = Math.floor(size / SLOPE_CELL);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const gx = Math.floor(x0 / SLOPE_CELL) + i, gz = Math.floor(z0 / SLOPE_CELL) + j, r = (o: number) => hash(gx * 131 + o, gz * 71 + 5);
      if (r(0) > SLOPE_SHARE) continue;
      const x = (gx + .2 + r(1) * .6) * SLOPE_CELL, z = (gz + .2 + r(2) * .6) * SLOPE_CELL;
      const dx = (height(x + 1.5, z) - height(x - 1.5, z)) / 3, dz = (height(x, z + 1.5) - height(x, z - 1.5)) / 3, grade = Math.hypot(dx, dz);
      if (grade < SLOPE_MIN || !clear(x, z, 3) || nearRide(x, z, 8) || f.waterLevelAt(x, z) !== undefined && height(x, z) < (f.waterLevelAt(x, z) ?? 0) + .4 || street?.town(x, z)) continue;
      // Across the slope, longer than tall; the lowest of the footprint's corners seats it.
      const s = 1.1 + r(3) * 1.3, ux = -dz / grade, uz = dx / grade, w = s * 1.3;
      let low = Infinity;
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) low = Math.min(low, height(x + ux * a * w * .5 + dx / grade * b * s * .4, z + uz * a * w * .5 + dz / grade * b * s * .4));
      push(r(4) < .6 ? "slab" : "boulder", x, low - .1, z, Math.atan2(uz, ux) + (r(5) - .5) * .5, w, s * (.8 + r(6) * .4), s, .8 + r(7) * .25);
      // Now and then a fallen boulder a few metres downhill, on gentler ground.
      if (r(8) < .3) {
        const d = 3 + r(9) * 3, bx = x - dx / grade * d, bz = z - dz / grade * d;
        if (clear(bx, bz, 2) && !nearRide(bx, bz, 6)) { const bs = .5 + r(10) * .5; push("boulder", bx, Math.min(height(bx, bz), height(bx - dx / grade * bs * .5, bz - dz / grade * bs * .5)) - .08, bz, r(11) * 6.28, bs, bs * .85, bs, .85 + r(12) * .2); }
      }
    }
  }

  /**
   * Mapped piers (OSM man_made=pier) as the reference dock: a deck of timber boards along the
   * pier's long axis, each its own tone, over a dark underside; a beam round its edge; square posts
   * every DOCK_POST metres round it, down into the ground or the river bed; mooring bollards along
   * its sides that face the water. The deck is level with the bank it leaves (or the promenade
   * where it meets a quay), or floats PIER_FLOAT above the water when wholly out on it.
   */
  pierDecks(x0: number, z0: number, x1: number, z1: number, height: Height, out: MeshBuilder) {
    const f = this.field, inChunk = (x: number, z: number) => x >= x0 && x < x1 && z >= z0 && z < z1;
    const onDeck = (x: number, z: number) => this.quayEdge(x, z, 2) < 0;
    for (const pier of this.piers) {
      if (pier.maxX < x0 - 1 || pier.minX > x1 + 1 || pier.maxZ < z0 - 1 || pier.minZ > z1 + 1) continue;
      const ring = pier.ring, n = ring.length / 2, deck = this.pierDeck(pier, height);
      if (!deck) continue;
      const y = deck.y;
      // On the bank itself (the deck within 15 cm of the ground) or the promenade, the ground is its deck.
      const buried = (x: number, z: number) => height(x, z) > y - QUAY_KERB - .1 || onDeck(x, z);
      // Boards: strips across the deck along its long axis, cut to the outline, in pieces.
      const c = Math.cos(pier.angle), s = Math.sin(pier.angle), U = (i: number) => ring[i * 2] * c + ring[i * 2 + 1] * s, V = (i: number) => -ring[i * 2] * s + ring[i * 2 + 1] * c;
      let v0 = Infinity, v1 = -Infinity;
      for (let i = 0; i < n; i++) { v0 = Math.min(v0, V(i)); v1 = Math.max(v1, V(i)); }
      const boards = Math.max(2, Math.round((v1 - v0) / DOCK_BOARD)), bw = (v1 - v0) / boards, P = (u: number, v: number, dy: number) => [u * c - v * s, y + dy, u * s + v * c];
      for (let k = 0; k < boards; k++) {
        const vc = v0 + (k + .5) * bw, cuts: number[] = [];
        for (let i = 0, j = n - 1; i < n; j = i++) { const va = V(j), vb = V(i); if ((va - vc) * (vb - vc) < 0) cuts.push(U(j) + (U(i) - U(j)) * (vc - va) / (vb - va)); }
        cuts.sort((a, b) => a - b);
        // Metre by metre: where the ground or the promenade is the deck no board is laid; the rest
        // in pieces of at most PIER_PIECE, each owned by the chunk holding its middle.
        const lay = (ua: number, ub: number) => {
          const [mx, , mz] = P((ua + ub) / 2, vc, 0);
          if (!inChunk(mx, mz)) return;
          const tone = shade(DOCK_WOOD, .86 + hash(k * 131 + Math.round(ub), Math.round(ua)) * .24);
          quad(out, P(ua, vc - bw / 2 + .015, .02), P(ub, vc - bw / 2 + .015, .02), P(ub, vc + bw / 2 - .015, .02), P(ua, vc + bw / 2 - .015, .02), [0, 1, 0], tone);
        };
        for (let e = 0; e + 1 < cuts.length; e += 2) {
          const cells = Math.max(1, Math.ceil(cuts[e + 1] - cuts[e])), step = (cuts[e + 1] - cuts[e]) / cells;
          let from: number | null = null;
          for (let q = 0; q <= cells; q++) {
            const u = cuts[e] + step * q, [cx, , cz] = P(u + step / 2, vc, 0), open = q < cells && !buried(cx, cz);
            if (open && from === null) from = u;
            if (from !== null && (!open || u + step - from > PIER_PIECE + 1e-6)) { lay(from, u); from = open ? u : null; }
          }
        }
      }
      // Underside, dark between the boards.
      const tris = earcut(ring), under = shade(DOCK_BEAM_WOOD, .6);
      for (let t = 0; t < tris.length; t += 3) {
        const [a, b, d] = [tris[t], tris[t + 1], tris[t + 2]], mx = (ring[a * 2] + ring[b * 2] + ring[d * 2]) / 3, mz = (ring[a * 2 + 1] + ring[b * 2 + 1] + ring[d * 2 + 1]) / 3;
        if (!inChunk(mx, mz)) continue;
        const v = [a, b, d].map(i => out.vertex(ring[i * 2], y - .06, ring[i * 2 + 1], 0, -1, 0, ...under));
        orientedTri(out, v[0], v[1], v[2], [0, -1, 0]);
      }
      // Beam round the edge, posts outside it, bollards along the sides facing the water.
      let area = 0;
      for (let i = 0, j = n - 1; i < n; j = i++) area += ring[j * 2] * ring[i * 2 + 1] - ring[i * 2] * ring[j * 2 + 1];
      const outward = area > 0 ? -1 : 1;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const ax = ring[j * 2], az = ring[j * 2 + 1], bx = ring[i * 2], bz = ring[i * 2 + 1], len = Math.hypot(bx - ax, bz - az);
        if (len < .05) continue;
        const ox = (bz - az) / len * outward, oz = -(bx - ax) / len * outward, angle = Math.atan2(bz - az, bx - ax);
        if (inChunk((ax + bx) / 2, (az + bz) / 2) && !(buried(ax, az) && buried(bx, bz))) quad(out, [ax, y - DOCK_BEAM, az], [bx, y - DOCK_BEAM, bz], [bx, y + .03, bz], [ax, y + .03, az], [ox, 0, oz], DOCK_BEAM_WOOD);
        for (let d = DOCK_POST / 2; d < len; d += DOCK_POST) {
          const x = ax + (bx - ax) * d / len + ox * .1, z = az + (bz - az) * d / len + oz * .1, ground = height(x, z);
          if (inChunk(x, z) && y - ground > .25 && !onDeck(x, z)) addBox(out, x, z, ground - .3, y + .08, .12, .12, angle, DOCK_POST_TONE);
        }
        if (f.waterLevelAt((ax + bx) / 2 + ox * 1.5, (az + bz) / 2 + oz * 1.5) === undefined) continue;
        for (let d = Math.min(1, len / 2); d < len; d += DOCK_BOLLARD) {
          const x = ax + (bx - ax) * d / len - ox * .35, z = az + (bz - az) * d / len - oz * .35;
          if (!inChunk(x, z) || buried(x, z)) continue;
          addBox(out, x, z, y, y + .42, .11, .11, angle + Math.PI / 4, BOLLARD);
          addBox(out, x, z, y + .42, y + .5, .16, .16, angle, shade(BOLLARD, 1.15));
        }
      }
    }
  }

  /**
   * A landing stage (a footway deck ending out on the water) as the reference dock: timber boards
   * running along it, each its own tone, on a dark beam; square posts down into the bed every
   * DOCK_POST metres along both edges; mooring bollards at the water end and every DOCK_BOLLARD
   * metres out over the water, on alternate sides. Level with the promenade it leaves until it
   * is out over the water, then a gangway down to its mapped height at the water end.
   */
  dock(line: PreparedLine, inChunk: (x: number, z: number) => boolean, height: Height, out: MeshBuilder) {
    const f = this.field, n = line.x.length, half = Math.max(line.width / 2, DOCK_HALF_MIN), { sx, sz } = sideVectors(line), boards = Math.max(3, Math.round(half * 2 / DOCK_BOARD)), bw = half * 2 / boards;
    const st = new Float64Array(n);
    for (let i = 1; i < n; i++) st[i] = st[i - 1] + Math.hypot(line.x[i] - line.x[i - 1], line.z[i] - line.z[i - 1]);
    // Its height: level with the promenade it leaves (the ground there, or a quay built out over
    // the bank) until it is out over the water, then a gangway sloping to its mapped height at the
    // water end (a moored boat or a pontoon); level all along when both ends are out on the water.
    const ys = Float64Array.from(line.y), dry = line.pier === 0 ? n - 1 : line.pier === 1 ? 0 : -1;
    const onDeck = (x: number, z: number) => this.quayEdge(x, z, 2) < 0;
    if (dry >= 0) {
      const yDry = Math.max(line.y[dry], height(line.x[dry], line.z[dry]) + .03), yWet = line.y[n - 1 - dry];
      let land = dry;
      for (let k = 0; k < n; k++) { const i = dry ? n - 1 - k : k; if (f.waterLevelAt(line.x[i], line.z[i]) !== undefined && !onDeck(line.x[i], line.z[i])) break; land = i; }
      const from = st[land], to = st[n - 1 - dry];
      for (let i = 0; i < n; i++) { const t = to === from ? 1 : Math.max(0, Math.min(1, (st[i] - from) / (to - from))); ys[i] = yDry + (yWet - yDry) * Math.max(0, dry ? 1 - t : t); }
    }
    // Where it crosses the promenade or lies on the bank, the paving is its deck.
    const shown = (i: number) => !onDeck(line.x[i], line.z[i]) && (f.waterLevelAt(line.x[i], line.z[i]) !== undefined || ys[i] - height(line.x[i], line.z[i]) > .35);
    const at = (s: number) => { let i = 1; while (i < n - 1 && st[i] < s) i++; const t = Math.max(0, Math.min(1, (s - st[i - 1]) / Math.max(1e-6, st[i] - st[i - 1]))); return { x: line.x[i - 1] + (line.x[i] - line.x[i - 1]) * t, z: line.z[i - 1] + (line.z[i] - line.z[i - 1]) * t, y: ys[i - 1] + (ys[i] - ys[i - 1]) * t, sx: sx[i - 1] + (sx[i] - sx[i - 1]) * t, sz: sz[i - 1] + (sz[i] - sz[i - 1]) * t, angle: Math.atan2(line.z[i] - line.z[i - 1], line.x[i] - line.x[i - 1]) }; };
    const P = (i: number, v: number, dy: number) => [line.x[i] + sx[i] * v, ys[i] + dy, line.z[i] + sz[i] * v];
    for (let i = 1; i < n; i++) {
      if (!inChunk((line.x[i - 1] + line.x[i]) / 2, (line.z[i - 1] + line.z[i]) / 2) || !shown(i - 1) && !shown(i)) continue;
      // Boards: a narrow gap between them shows the dark underside.
      for (let k = 0; k < boards; k++) {
        const v0 = -half + k * bw + .015, v1 = v0 + bw - .03, tone = shade(DOCK_WOOD, .86 + hash(k * 131 + i, Math.round(st[i])) * .24);
        quad(out, P(i - 1, v0, .02), P(i, v0, .02), P(i, v1, .02), P(i - 1, v1, .02), [0, 1, 0], tone);
      }
      quad(out, P(i - 1, -half, -.06), P(i, -half, -.06), P(i, half, -.06), P(i - 1, half, -.06), [0, -1, 0], shade(DOCK_BEAM_WOOD, .6));
      for (const side of [1, -1]) {
        const nx = sx[i] * side, nz = sz[i] * side, l = Math.hypot(nx, nz) || 1;
        quad(out, P(i - 1, half * side, -DOCK_BEAM), P(i, half * side, -DOCK_BEAM), P(i, half * side, .03), P(i - 1, half * side, .03), [nx / l, 0, nz / l], DOCK_BEAM_WOOD);
      }
    }
    // Ends: the beam across the deck's end.
    for (const [i, j] of [[0, 1], [n - 1, n - 2]]) {
      if (!inChunk(line.x[i], line.z[i]) || !shown(i)) continue;
      const ex = line.x[i] - line.x[j], ez = line.z[i] - line.z[j], el = Math.hypot(ex, ez) || 1;
      quad(out, P(i, -half, -DOCK_BEAM), P(i, half, -DOCK_BEAM), P(i, half, .03), P(i, -half, .03), [ex / el, 0, ez / el], DOCK_BEAM_WOOD);
    }
    // Posts just outside the beam, from the deck down into the ground or the river bed.
    const total = st[n - 1], posts = Math.max(1, Math.round(total / DOCK_POST));
    for (let k = 0; k <= posts; k++) {
      const p = at(Math.min(total - .15, Math.max(.15, k * total / posts)));
      for (const side of [1, -1]) {
        const x = p.x + p.sx * (half + .1) * side, z = p.z + p.sz * (half + .1) * side;
        if (!inChunk(x, z) || onDeck(x, z)) continue;
        const ground = height(x, z);
        if (p.y - ground < .25) continue;
        addBox(out, x, z, ground - .3, p.y + .08, .12, .12, p.angle, DOCK_POST_TONE);
      }
    }
    // Bollards: a pair at each end out on the water, and single ones out over the water between.
    const wet = (s: number) => { const p = at(s); return f.waterLevelAt(p.x, p.z) !== undefined && !onDeck(p.x, p.z); };
    const spots: [number, number][] = [];
    for (const end of line.pier === 2 ? [0, 1] : [line.pier ?? 1]) for (const side of [1, -1]) spots.push([end ? total - .45 : .45, side]);
    for (let s = DOCK_BOLLARD, k = 0; s < total - DOCK_BOLLARD / 2; s += DOCK_BOLLARD, k++) if (wet(s)) spots.push([s, k % 2 ? 1 : -1]);
    for (const [s, side] of spots) {
      const p = at(s), x = p.x + p.sx * (half - .3) * side, z = p.z + p.sz * (half - .3) * side;
      if (!inChunk(x, z) || onDeck(x, z)) continue;
      addBox(out, x, z, p.y, p.y + .42, .11, .11, p.angle + Math.PI / 4, BOLLARD);
      addBox(out, x, z, p.y + .42, p.y + .5, .16, .16, p.angle, shade(BOLLARD, 1.15));
    }
  }
}
