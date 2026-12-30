// Steel W-beam guardrails (ref2 GUARDRAILS / BARRIERS) along country roads: where the ground
// drops away beside the road, on the approaches of bridges and on the outside of sharp bends; never
// in towns or villages. A guardrail is a linear structure: one merged mesh per chunk (joined into
// the chunk's structures, so it costs no draw call) whose beam follows the road's curve and the
// ground from post to post, posts every 2 m, each run's ends ramped down into the ground.
// Worker-side and three.js-free.

import { RoadKind } from "@shared/routeWorld";
import { MeshBuilder, type MeshArrays, type StreetLine, type WorldField } from "./worldField";
import { Chains, byCell } from "./streetChains";

/** Posts every MODULE; the post line GUARD_OFFSET out from the asphalt's edge (the beam's face a
 *  little nearer the road); runs shorter than RUN_MIN are left out, gaps up to GAP_MAX closed;
 *  the last RAMP of each end slopes down into the ground (m). */
const MODULE = 2, GUARD_OFFSET = .9, RUN_MIN = 16, GAP_MAX = 6, RAMP = 4;
/** An embankment: the ground falls more than DROP within DROP_REACH of the asphalt's edge (m). */
const DROP = 2, DROP_REACH = 3;
/** A bridge approach: within APPROACH of a bridge deck's end, on the road running onto it (m). */
const APPROACH = 24;
/** A sharp bend: the road turns more than BEND_TURN (radians) over BEND_SPAN either side of a
 *  point; its outside is guarded BEND_PAD beyond (m). */
const BEND_TURN = .7, BEND_SPAN = 15, BEND_PAD = 8;
/** Country: no mapped settlement and building density under this. */
const COUNTRY_URBAN = .2;
/** Built along the ridden roads only (within this of the ride: the ridden road and one running
 *  right beside it): from farther a 0.8 m rail is a pixel or two, and the structures it would add
 *  to a chunk cost a draw (m). */
const RIDE_REACH = 25;
/** Stations are looked at this far round the chunk (m). */
const WINDOW = 48;
/** The W-beam's profile toward the road (offset, height above the post's ground), the post's
 *  section and top, and how deep posts stand (m). */
const BEAM: [number, number][] = [[0, .47], [.07, .53], [.035, .625], [.07, .72], [0, .78]], POST_W = .1, POST_D = .14, POST_TOP = .74, POST_SINK = .3;
/** Linear tints: galvanized beam, darker posts. */
const BEAM_TINT = linear(0xb9bdc1), POST_TINT = linear(0x8a8f94);

function linear(hex: number): [number, number, number] {
  const c = (v: number) => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; };
  return [c((hex >> 16) & 255), c((hex >> 8) & 255), c(hex & 255)];
}

export interface GuardContext {
  /** Chunk bounds: a module belongs to the chunk its first post stands in. */
  x0: number; z0: number; x1: number; z1: number;
  /** The finished ground (the chunk's triangles, a neighbour's beyond). */
  ground: (x: number, z: number) => number;
  /** Mapped settlement. */
  town: (x: number, z: number) => boolean;
  /** Building density, 0 open land … 1 dense town. */
  urban: (x: number, z: number) => number;
  /** Within `margin` of the ride's asphalt. */
  nearRide: (x: number, z: number, margin: number) => boolean;
  /** The ends of the ride's own bridge decks (not in the street network). */
  bridgeEnds?: readonly { x: number; z: number }[];
}

/**
 * Guardrails for one chunk. Along every paved country road (trunk to minor; chains of pieces, so
 * a run carries across a split), on each side, a post station every 2 m is guarded where:
 * - the ground 3 m out from the asphalt's edge lies more than 2 m below the edge (an embankment),
 * - it is within 24 m of a bridge deck's end (the approach), or
 * - it is on the outside of a bend turning more than 40° within 15 m either side;
 * not in a settlement nor farther than 25 m from the ride, and never across another road or
 * drive, a path, water, a wall or the ride's lane (a run breaks there). Runs under 16 m are
 * dropped; each end ramps into the ground.
 */
export function guardrails(field: WorldField, ctx: GuardContext): MeshArrays | null {
  const { x0, z0, x1, z1 } = ctx, pad = WINDOW + APPROACH;
  const roads = field.streetsIn(x0 - pad, z0 - pad, x1 + pad, z1 + pad).filter(l => !l.rail && !l.unpaved && l.kind <= RoadKind.Minor && l.x.length >= 2);
  const decks: { x: number; z: number }[] = [...(ctx.bridgeEnds ?? [])];
  for (const l of roads) if (l.bridge) decks.push({ x: l.x[0], z: l.z[0] }, { x: l.x[l.x.length - 1], z: l.z[l.x.length - 1] });
  const chains = new Chains(roads.filter(l => !l.bridge)), out = new MeshBuilder();
  const inChunk = (x: number, z: number) => x >= x0 && x < x1 && z >= z0 && z < z1;
  // Stations are looked at within WINDOW of the chunk only: a run reaching past it is longer than
  // RUN_MIN and its ramped end farther than WINDOW from the chunk, so the chunk's modules agree.
  const inWindow = (x: number, z: number) => x >= x0 - WINDOW && x < x1 + WINDOW && z >= z0 - WINDOW && z < z1 + WINDOW;
  const settled = byCell((x, z) => ctx.town(x, z) || ctx.urban(x, z) >= COUNTRY_URBAN), country = (x: number, z: number) => !settled(x, z);
  for (const [chain, pieces] of chains.all()) {
    const lo = pieces[0].a0, hi = Math.max(...pieces.map(p => p.a1)), count = Math.floor((hi - lo) / MODULE) + 1;
    // Stations along the chain in the window, in the country near the ride: centre, tangent, piece.
    const at: ({ x: number; z: number; tx: number; tz: number; line: StreetLine } | null)[] = new Array(count).fill(null);
    let any = false;
    for (const piece of pieces) {
      const box = piece.line.box;
      if (box.maxX < x0 - WINDOW || box.minX > x1 + WINDOW || box.maxZ < z0 - WINDOW || box.minZ > z1 + WINDOW) continue;
      for (let k = Math.max(0, Math.ceil((piece.a0 - lo) / MODULE)); k < count && lo + k * MODULE <= piece.a1; k++) {
        const p = chains.at(chain, lo + k * MODULE);
        if (p && inWindow(p.x, p.z) && ctx.nearRide(p.x, p.z, RIDE_REACH) && country(p.x, p.z)) { at[k] = p; any = true; }
      }
    }
    if (!any) continue;
    for (const side of [1, -1]) {
      const want = new Uint8Array(count), can = new Uint8Array(count), post: [number, number][] = new Array(count);
      // Wanted: the outsides of sharp bends (the side the road turns away from), bridge approaches, embankments.
      const span = Math.round(BEND_SPAN / MODULE), padK = Math.round(BEND_PAD / MODULE);
      for (let k = span; k + span < count; k++) {
        const a = at[k - span], b = at[k + span];
        if (!a || !b || !at[k]) continue;
        const turn = Math.atan2(a.tx * b.tz - a.tz * b.tx, a.tx * b.tx + a.tz * b.tz);
        // Turning toward +side (left of the chain's way for side 1): its outside is the other side.
        if (Math.abs(turn) > BEND_TURN && Math.sign(turn) !== side) for (let q = Math.max(0, k - span - padK); q <= Math.min(count - 1, k + span + padK); q++) if (at[q]) want[q] = 1;
      }
      for (let k = 0; k < count; k++) {
        const p = at[k];
        if (!p) continue;
        const nx = -p.tz * side, nz = p.tx * side, half = p.line.width / 2;
        post[k] = [p.x + nx * (half + GUARD_OFFSET), p.z + nz * (half + GUARD_OFFSET)];
        if (want[k] || decks.some(d => Math.hypot(d.x - p.x, d.z - p.z) < APPROACH)) { want[k] = 1; continue; }
        const edge = ctx.ground(p.x + nx * half, p.z + nz * half), fall = edge - Math.min(ctx.ground(p.x + nx * (half + DROP_REACH / 2), p.z + nz * (half + DROP_REACH / 2)), ctx.ground(p.x + nx * (half + DROP_REACH), p.z + nz * (half + DROP_REACH)));
        if (fall > DROP) want[k] = 1;
      }
      // Where a post can stand (off every other road, drive and path, water, walls and the ride's
      // lane): asked only at and between wanted stations.
      const gap = Math.ceil(GAP_MAX / MODULE);
      for (let k = 0, last = -Infinity; k < count; k++) {
        if (want[k]) last = k;
        let near = k - last <= gap;
        for (let q = k + 1; !near && q <= k + gap && q < count; q++) near = !!want[q];
        const p = post[k];
        if (!near || !p) continue;
        const [x, z] = p;
        can[k] = +(field.carriagewayEdge(x, z, 4) >= GUARD_OFFSET - .35 && field.waterLevelAt(x, z) === undefined && !ctx.nearRide(x, z, .25) && field.pavedEdge(x, z, 3) >= .25 && !field.inBuilding(x, z));
        if (!can[k]) want[k] = 0;
      }
      // Runs: wanted stations where a post can stand, short gaps closed, short runs dropped.
      for (let k = 0; k < count;) {
        if (!want[k]) { k++; continue; }
        let end = k;
        for (let q = k + 1; q < count && can[q]; q++) { if (want[q]) end = q; else if ((q - end) * MODULE > GAP_MAX) break; }
        const first = at[k]!, run = post.slice(k, end + 1) as [number, number][];
        if ((end - k) * MODULE >= RUN_MIN && run.some(([x, z]) => inChunk(x, z))) {
          // The beam's height is kept over the road's edge where the ground falls away at a post.
          const posts = run.map(([x, z], i) => { const p = at[k + i]!, half = p.line.width / 2, nx = -p.tz * side, nz = p.tx * side; return [x, z, Math.max(ctx.ground(x, z), ctx.ground(p.x + nx * half, p.z + nz * half))] as [number, number, number]; });
          emitRun(out, posts, ctx.ground, inChunk, [-first.tz * side, first.tx * side]);
        }
        k = end + 1;
      }
    }
  }
  return out.build();
}

/** One run's modules in the chunk: posts at `posts` (x, z and the height the beam is set from),
 *  the beam on their road side (`outward`, the normal away from the road at the first post, fixes
 *  which side that is), ramped down over RAMP at each end; each post reaches POST_SINK into the ground. */
function emitRun(out: MeshBuilder, posts: [number, number, number][], ground: (x: number, z: number) => number, inChunk: (x: number, z: number) => boolean, outward: [number, number]) {
  const n = posts.length, ys = posts.map(p => p[2]), length = (n - 1) * MODULE;
  // Unit normal toward the road at each post (from the run's own direction).
  const toRoad = posts.map((_, i) => {
    const a = posts[Math.max(0, i - 1)], b = posts[Math.min(n - 1, i + 1)], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
    let nx = -dz / l, nz = dx / l;
    if (nx * outward[0] + nz * outward[1] > 0) { nx = -nx; nz = -nz; }
    return [nx, nz] as const;
  });
  const lift = (i: number) => { const s = Math.min(i * MODULE, length - i * MODULE); return s >= RAMP ? 1 : .12 + .88 * s / RAMP; };
  /** A flat facet a–b–c–d (in order round it), facing the side `want` points to. */
  const quad = (a: number[], b: number[], c: number[], d: number[], tint: [number, number, number], want: number[]) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    const flip = nx * want[0] + ny * want[1] + nz * want[2] < 0, s = flip ? -1 : 1, i = (flip ? [a, d, c, b] : [a, b, c, d]).map(p => out.vertex(p[0], p[1], p[2], nx * s, ny * s, nz * s, tint[0], tint[1], tint[2]));
    out.tri(i[0], i[1], i[2]); out.tri(i[0], i[2], i[3]);
  };
  for (let i = 0; i < n; i++) {
    const [x, z] = posts[i], y = ys[i], [rx, rz] = toRoad[i];
    if (!inChunk(x, z)) continue;
    // The post: a steel section, its broad side to the road, set POST_SINK into the ground.
    const h = POST_TOP * lift(i), ax = -rz, az = rx, w = POST_W / 2, d = POST_D / 2, cx = x - rx * .02, cz = z - rz * .02, foot = ground(cx, cz) - POST_SINK;
    const c = (s: number, t: number, yy: number) => [cx + rx * s * d + ax * t * w, yy, cz + rz * s * d + az * t * w];
    for (const [s0, t0, s1, t1] of [[1, -1, 1, 1], [1, 1, -1, 1], [-1, 1, -1, -1], [-1, -1, 1, -1]]) {
      const mx = (s0 + s1) / 2 * d, mt = (t0 + t1) / 2 * w;
      quad(c(s0, t0, foot), c(s1, t1, foot), c(s1, t1, y + h), c(s0, t0, y + h), POST_TINT, [rx * mx + ax * mt, 0, rz * mx + az * mt]);
    }
    quad(c(1, -1, y + h), c(1, 1, y + h), c(-1, 1, y + h), c(-1, -1, y + h), POST_TINT, [0, 1, 0]);
    if (i === n - 1) continue;
    // The beam to the next post: the W profile's facets toward the road, a flat back.
    const [x2, z2] = posts[i + 1], y2 = ys[i + 1], [rx2, rz2] = toRoad[i + 1], f1 = lift(i), f2 = lift(i + 1), mrx = rx + rx2, mrz = rz + rz2;
    const p = (k: number, second: boolean, back = 0) => { const [o, hh] = BEAM[k], [px, pz, py, qx, qz] = second ? [x2, z2, y2, rx2, rz2] : [x, z, y, rx, rz], off = POST_D / 2 + .02 + (back ? -.015 : o); return [px + qx * off, py + hh * (second ? f2 : f1), pz + qz * off]; };
    for (let k = 0; k + 1 < BEAM.length; k++) quad(p(k, false), p(k, true), p(k + 1, true), p(k + 1, false), BEAM_TINT, [mrx, 0, mrz]);
    const last = BEAM.length - 1;
    quad(p(0, false, 1), p(0, true, 1), p(last, true, 1), p(last, false, 1), BEAM_TINT, [-mrx, 0, -mrz]);
  }
}

/** Two indexed meshes of the same layout as one (the guardrails joined into the structures). */
export function joinMeshes(a: MeshArrays | null, b: MeshArrays | null): MeshArrays | null {
  if (!a || !b) return a ?? b;
  const cat = (p: Float32Array, q: Float32Array) => { const r = new Float32Array(p.length + q.length); r.set(p); r.set(q, p.length); return r; };
  const base = a.positions.length / 3, ia = a.indices!, ib = b.indices!, indices = new Uint32Array(ia.length + ib.length);
  indices.set(ia); for (let i = 0; i < ib.length; i++) indices[ia.length + i] = ib[i] + base;
  return { positions: cat(a.positions, b.positions), normals: cat(a.normals, b.normals), colors: cat(a.colors, b.colors), ...(a.extra && b.extra ? { extra: cat(a.extra, b.extra) } : {}), indices };
}
