// Landmarks: churches built on their mapped footprints, as the reference sheets' church (a cream
// stone Serbian-Byzantine cathedral: a central green copper dome on a drum with arched windows,
// four smaller domes, gold crosses, steps up to the door). Orthodox churches take domes on drums;
// Catholic and Protestant ones a steep slate roof and a west tower under a spire; small village
// churches a simple tower under a pyramid roof. Everything stands on the mapped outline: the walls
// are the footprint, the roof rises from it to a ridge along the nave, towers, drums and domes
// stand inside it. Runs in the terrain worker as part of `WorldField`.
//
// Only function declarations and types are imported from worldField.ts (it imports this module
// too): they are safe to use once the chunk work runs, whichever module loads first.
import { Worship, type WorldBuilding } from "@shared/routeWorld";
import { addBox, addCornice, orientedBox, orientedTri, type MeshBuilder, type WorldField } from "./worldField";
import { earcut } from "./earcut";

type Color = [number, number, number];
type Vec3 = [number, number, number];
const hash = (a: number, b = 0) => { let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1); h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); return ((h ^ (h >>> 13)) >>> 0) / 4294967296; };
const linear = (c: number) => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
const rgb = (hex: number): Color => [linear(((hex >> 16) & 255) / 255), linear(((hex >> 8) & 255) / 255), linear((hex & 255) / 255)];
const shade = (c: Color, k: number): Color => [c[0] * k, c[1] * k, c[2] * k];
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const median = (values: number[]) => { const s = values.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[s.length >> 1] : NaN; };

/** The reference church: cream stone, green copper domes and cornices, gold crosses; western
 *  churches roof in dark slate. Windows and doors dark, steps and plinth light stone. */
const STONE = [0xe6d6b6, 0xe2d1ae, 0xe9dabe].map(rgb), COPPER = [0x6f9686, 0x648e7e, 0x78998a].map(rgb), SLATE = [0x4e555d, 0x585d64, 0x4a5059].map(rgb);
const GOLD = rgb(0xd9ae2c), GLASS = rgb(0x2c3744), DOOR = rgb(0x3d3129), PLINTH = rgb(0xc9c3b6), STEP = rgb(0xd4cfc4);
/** Footprints matched to a place of worship this small or narrow are left to `building` (m², m). */
const CHURCH_MIN_AREA = 40, CHURCH_MIN_WIDTH = 4;
/** Orthodox cathedrals (a crossing under a big dome, four corner domes) from this nave width and
 *  footprint; western churches get a tall spire (gothic) from these (m, m²). */
const CATHEDRAL_NAVE = 12, CATHEDRAL_AREA = 450, GOTHIC_NAVE = 13, GOTHIC_AREA = 600;
/** Village churches: a small tower under a pyramid roof below this footprint or nave width. */
const CHAPEL_AREA = 160, CHAPEL_NAVE = 7;
/** Plinth round the walls and its height above the highest ground under them; step rise and run (m). */
const PLINTH_DEPTH = .7, PLINTH_RISE = .3, STEP_RISE = .17, STEP_RUN = .36;

/** Cross-section of a footprint across its long axis at `at` (local u): the widest inside interval. */
function section(u: ArrayLike<number>, v: ArrayLike<number>, at: number): [number, number] | null {
  const xs: number[] = [];
  for (let i = 0, n = u.length; i < n; i++) { const j = (i + 1) % n; if ((u[i] <= at) !== (u[j] <= at)) xs.push(v[i] + (at - u[i]) / (u[j] - u[i]) * (v[j] - v[i])); }
  xs.sort((a, b) => a - b);
  let best: [number, number] | null = null;
  for (let k = 0; k + 1 < xs.length; k += 2) if (!best || xs[k + 1] - xs[k] > best[1] - best[0]) best = [xs[k], xs[k + 1]];
  return best;
}

export interface ChurchPlan {
  /** Oriented box centre and the unit axis from the entrance (u = -length/2) to the apse. */
  cx: number; cz: number; ax: number; az: number;
  length: number;
  /** Nave width and its centre across the axis (local v). */
  nave: number; vc: number;
  /** Ridge along the nave: from the entrance end to where the apse begins (local u). */
  ridge0: number; ridge1: number;
  /** Where the transept or side choirs cross the nave (the dome), local u. */
  crossing: number;
  /** West tower: on the mapped tower base (a narrow block at the entrance end) or inside the nave. */
  tower: { u0: number; u1: number; v0: number; v1: number; mapped: boolean } | null;
  area: number;
  /** Local frame helpers: to world (x, z), and whether a local rectangle lies inside the footprint. */
  at(u: number, v: number): [number, number];
  fits(u0: number, u1: number, v0: number, v1: number): boolean;
}

/**
 * How a church stands on its footprint: the long axis is the nave; the entrance is the end with
 * a mapped tower base (a narrow rectangular block), else the flat end rather than the rounded
 * apse, then the end facing a street, then the west (churches face east); the ridge runs from
 * the entrance to where the apse narrows. `street` is the distance from a point to the nearest
 * street (Infinity: none near).
 */
export function churchPlan(ring: readonly number[], street?: (x: number, z: number) => number): ChurchPlan | null {
  const box = orientedBox(ring), n = ring.length / 2;
  if (!box || box.width < CHURCH_MIN_WIDTH || box.length < 5) return null;
  let area = 0;
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; area += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1]; }
  area = Math.abs(area) / 2;
  if (area < CHURCH_MIN_AREA) return null;
  const L = box.length, K = clamp(Math.round(L / .7), 12, 64), step = L / K;
  const profile = (ax: number, az: number) => {
    const u = new Float64Array(n), v = new Float64Array(n);
    for (let i = 0; i < n; i++) { const dx = ring[i * 2] - box.cx, dz = ring[i * 2 + 1] - box.cz; u[i] = dx * ax + dz * az; v[i] = -dx * az + dz * ax; }
    const lo: number[] = [], hi: number[] = [], w: number[] = [];
    for (let k = 0; k < K; k++) { const s = section(u, v, -L / 2 + (k + .5) * step); lo.push(s ? s[0] : NaN); hi.push(s ? s[1] : NaN); w.push(s ? s[1] - s[0] : 0); }
    return { u, v, lo, hi, w };
  };
  let ax = Math.cos(box.angle), az = Math.sin(box.angle), p = profile(ax, az);
  const nave = median(p.w.filter(w => w > 0));
  if (!(nave >= CHURCH_MIN_WIDTH * .8)) return null;
  // Each end: a mapped tower base (narrow, of constant width, then the full nave) and fullness.
  const end = (k0: number, d: number) => {
    const tip = p.w[k0]; let k = k0, run = 0;
    while (k >= 0 && k < K && p.w[k] < .82 * nave && Math.abs(p.w[k] - tip) < .15 * nave) { run++; k += d; }
    const base = run * step >= 1.8 && run * step <= .4 * L && k >= 0 && k < K && p.w[k] >= .88 * nave && tip >= 2.6 ? run : 0;
    const m = Math.max(2, Math.round(K * .1));
    let full = 0; for (let j = 0; j < m; j++) full += p.w[k0 + d * j] / nave;
    return { base, full: full / m };
  };
  const a = end(0, 1), b = end(K - 1, -1);
  const toward = (sign: number) => street ? street(box.cx + sign * ax * L * .5, box.cz + sign * az * L * .5) : Infinity;
  const sa = toward(-1), sb = toward(1);
  const score = (e: typeof a, o: typeof a, west: number, near: number, far: number) => (e.base ? 2 : 0) + 1.5 * (e.full - o.full) + .5 * west + (near + 6 < far ? .8 : 0);
  if (score(b, a, -ax, sb, sa) > score(a, b, ax, sa, sb)) { ax = -ax; az = -az; p = profile(ax, az); }
  const entrance = end(0, 1), apse = end(K - 1, -1);
  const vc = median(p.lo.map((l, k) => (l + p.hi[k]) / 2).filter((_, k) => p.w[k] > .7 * nave));
  const uOf = (k: number) => -L / 2 + (k + .5) * step;
  // The apse begins where the far end is back to the nave's width.
  let ridge1 = L / 2;
  if (apse.full < .9) for (let k = K - 1; k >= 0; k--) if (p.w[k] >= .92 * nave) { ridge1 = Math.min(L / 2, uOf(k) + step / 2); break; }
  const fits = (u0: number, u1: number, v0: number, v1: number) => {
    for (let k = 0; k < K; k++) { const uk = uOf(k); if (uk < u0 - step / 2 || uk > u1 + step / 2) continue; if (!(p.lo[k] <= v0 && p.hi[k] >= v1)) return false; }
    const s0 = section(p.u, p.v, u0 + .02), s1 = section(p.u, p.v, u1 - .02);
    return !!s0 && !!s1 && s0[0] <= v0 && s0[1] >= v1 && s1[0] <= v0 && s1[1] >= v1;
  };
  let tower: ChurchPlan["tower"] = null;
  // A mapped block narrower than the nave but wider than a tower is a porch (narthex): the tower
  // then stands inside the nave behind it, as without one.
  const baseLo = entrance.base ? median(p.lo.slice(0, entrance.base)) : NaN, baseHi = entrance.base ? median(p.hi.slice(0, entrance.base)) : NaN;
  if (entrance.base && baseHi - baseLo <= Math.max(4, nave * .62)) {
    tower = { u0: -L / 2, u1: -L / 2 + Math.min(entrance.base * step, 1.25 * (baseHi - baseLo)), v0: baseLo, v1: baseHi, mapped: true };
  } else {
    const t = clamp(nave * .42, 3, 8.5);
    for (let shift = 0; shift <= 3 && !tower; shift += .5) if (fits(-L / 2 + shift, -L / 2 + shift + t, vc - t / 2, vc + t / 2)) tower = { u0: -L / 2 + shift, u1: -L / 2 + shift + t, v0: vc - t / 2, v1: vc + t / 2, mapped: false };
  }
  // The crossing: the middle of a transept or side choirs (the widest sections), else mid-nave.
  const from = tower ? tower.u1 : -L / 2;
  let widest = 0;
  for (let k = 0; k < K; k++) if (uOf(k) > from + 1 && uOf(k) < ridge1 - 1) widest = Math.max(widest, p.w[k]);
  let crossing = (from + ridge1) / 2;
  if (widest >= 1.15 * nave) {
    let sum = 0, count = 0;
    for (let k = 0; k < K; k++) if (uOf(k) > from + 1 && uOf(k) < ridge1 - 1 && p.w[k] >= (widest + nave) / 2) { sum += uOf(k); count++; }
    if (count) crossing = sum / count;
  }
  const bx = -az, bz = ax;
  return {
    cx: box.cx, cz: box.cz, ax, az, length: L, nave, vc, ridge0: -L / 2, ridge1, crossing, tower, area,
    at: (u, v) => [box.cx + u * ax + v * bx, box.cz + u * az + v * bz], fits,
  };
}

/** Douglas–Peucker on a closed ring (flat x, z pairs). */
function simplifyRing(ring: readonly number[], tolerance: number): number[] {
  const n = ring.length / 2;
  if (n <= 4) return ring.slice();
  // Split at the vertex farthest from the first so the closed ring simplifies as two chains.
  let far = 0, fd = -1;
  for (let i = 1; i < n; i++) { const d = Math.hypot(ring[i * 2] - ring[0], ring[i * 2 + 1] - ring[1]); if (d > fd) { fd = d; far = i; } }
  const keep = new Uint8Array(n); keep[0] = keep[far] = 1;
  const stack: [number, number][] = [[0, far], [far, n]];
  while (stack.length) {
    const [a, b] = stack.pop()!, bi = b % n, axp = ring[a * 2], azp = ring[a * 2 + 1], dx = ring[bi * 2] - axp, dz = ring[bi * 2 + 1] - azp, len = Math.hypot(dx, dz) || 1;
    let best = -1, bestD = tolerance;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((ring[i * 2] - axp) * dz - (ring[i * 2 + 1] - azp) * dx) / len; if (d > bestD) { bestD = d; best = i; } }
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(ring[i * 2], ring[i * 2 + 1]);
  return out.length >= 6 ? out : ring.slice();
}

/** A flat convex polygon, its vertices wound to face `toward` (or up, when its plane is not vertical). */
function face(out: MeshBuilder, pts: Vec3[], color: Color, toward?: Vec3) {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; nx += (a[1] - b[1]) * (a[2] + b[2]); ny += (a[2] - b[2]) * (a[0] + b[0]); nz += (a[0] - b[0]) * (a[1] + b[1]); }
  const l = Math.hypot(nx, ny, nz);
  if (l < 1e-9) return;
  nx /= l; ny /= l; nz /= l;
  const flip = toward ? nx * toward[0] + ny * toward[1] + nz * toward[2] < 0 : ny < 0;
  if (flip) { nx = -nx; ny = -ny; nz = -nz; }
  const ids = pts.map(q => out.vertex(q[0], q[1], q[2], nx, ny, nz, ...color));
  for (let k = 1; k + 1 < ids.length; k++) orientedTri(out, ids[0], ids[k], ids[k + 1], [nx, ny, nz]);
}

/** A prism of `sides` faces round (x, z), radius r (to the corners), from y0 to y1, turned by `turn`. */
function prism(out: MeshBuilder, x: number, z: number, y0: number, y1: number, r: number, sides: number, turn: number, color: Color) {
  for (let k = 0; k < sides; k++) {
    const a0 = turn + k / sides * Math.PI * 2, a1 = turn + (k + 1) / sides * Math.PI * 2, am = (a0 + a1) / 2;
    face(out, [[x + Math.cos(a0) * r, y0, z + Math.sin(a0) * r], [x + Math.cos(a1) * r, y0, z + Math.sin(a1) * r], [x + Math.cos(a1) * r, y1, z + Math.sin(a1) * r], [x + Math.cos(a0) * r, y1, z + Math.sin(a0) * r]], shade(color, .96 + .08 * hash(k, sides)), [Math.cos(am), 0, Math.sin(am)]);
  }
}
/** A faceted dome: `rings` bands from the base circle (radius r at y) up to the crown (height h). */
function dome(out: MeshBuilder, x: number, z: number, y: number, r: number, h: number, sides: number, rings: number, turn: number, color: Color) {
  const at = (k: number, j: number): Vec3 => { const t = j / rings * Math.PI / 2, a = turn + k / sides * Math.PI * 2; return [x + Math.cos(a) * r * Math.cos(t), y + h * Math.sin(t), z + Math.sin(a) * r * Math.cos(t)]; };
  for (let k = 0; k < sides; k++) for (let j = 0; j < rings; j++) {
    const am = turn + (k + .5) / sides * Math.PI * 2, out3: Vec3 = [Math.cos(am), .5, Math.sin(am)], tone = shade(color, .95 + .1 * hash(k * 7 + j, sides));
    if (j === rings - 1) face(out, [at(k, j), at(k + 1, j), at(k, rings)], tone, out3);
    else face(out, [at(k, j), at(k + 1, j), at(k + 1, j + 1), at(k, j + 1)], tone, out3);
  }
}
/** A pyramid roof or spire: `sides` faces from a base circle (radius r to the corners) to an apex. */
function spire(out: MeshBuilder, x: number, z: number, y: number, r: number, h: number, sides: number, turn: number, color: Color) {
  for (let k = 0; k < sides; k++) {
    const a0 = turn + k / sides * Math.PI * 2, a1 = turn + (k + 1) / sides * Math.PI * 2, am = (a0 + a1) / 2;
    face(out, [[x + Math.cos(a0) * r, y, z + Math.sin(a0) * r], [x + Math.cos(a1) * r, y, z + Math.sin(a1) * r], [x, y + h, z]], shade(color, k % 2 ? .9 : 1), [Math.cos(am), .3, Math.sin(am)]);
  }
}
/** A gold cross `size` tall standing on (x, y, z), its arms across the nave. */
function cross(out: MeshBuilder, x: number, z: number, y: number, size: number, angle: number) {
  const t = Math.max(.06, size * .07);
  addBox(out, x, z, y, y + size, t, t, angle, GOLD);
  addBox(out, x, z, y + size * .58, y + size * .58 + t * 1.8, size * .3, t, angle + Math.PI / 2, GOLD, true);
}
/** An arched opening (window, door, belfry) on a wall: centre (x, z), bottom y0, rectangle up to y1,
 *  then a round arch (or a pointed one), `half` wide each side along (tx, tz), facing (nx, nz). */
function arched(out: MeshBuilder, x: number, z: number, tx: number, tz: number, nx: number, nz: number, y0: number, y1: number, half: number, color: Color, pointed = false) {
  const P = (s: number, y: number): Vec3 => [x + tx * s + nx * .04, y, z + tz * s + nz * .04], toward: Vec3 = [nx, 0, nz];
  face(out, [P(-half, y0), P(half, y0), P(half, y1), P(-half, y1)], color, toward);
  if (pointed) { face(out, [P(-half, y1), P(half, y1), P(0, y1 + half * 1.5)], color, toward); return; }
  const arc: Vec3[] = [];
  for (let k = 0; k <= 4; k++) { const a = Math.PI * k / 4; arc.push(P(-Math.cos(a) * half, y1 + Math.sin(a) * half)); }
  face(out, [P(0, y1), ...arc], color, toward);
}

/** The streets a church may face, for `churchPlan`: the nearest carriageway, or the ride. */
export function churchStreets(field: WorldField, nearRide: (x: number, z: number, margin: number) => boolean): (x: number, z: number) => number {
  return (x, z) => Math.min(field.carriagewayEdge(x, z, 30), nearRide(x, z, 4) ? 4 : nearRide(x, z, 12) ? 12 : nearRide(x, z, 24) ? 24 : Infinity);
}

/**
 * A church on its mapped footprint. Far mesh (`out`): walls, roof, towers, drums, domes, spires,
 * the main crosses. Near details: cornice, plinth, arched windows, belfries, the door and its
 * steps. Returns false for a footprint no church fits (left to `building`).
 */
export function buildChurch(field: WorldField, b: WorldBuilding, height: (x: number, z: number) => number, out: MeshBuilder, details: MeshBuilder, nearRide: (x: number, z: number, margin: number) => boolean): boolean {
  const rite = b.worship;
  if (rite === undefined || rite === Worship.Muslim || rite === Worship.Jewish || rite === Worship.Other) return false;
  const plan = churchPlan(b.ring, churchStreets(field, nearRide));
  if (!plan) return false;
  const ring = b.ring, n = ring.length / 2;
  let gmin = Infinity, gmax = -Infinity;
  for (let i = 0; i < n; i++) { const g = height(ring[i * 2], ring[i * 2 + 1]); gmin = Math.min(gmin, g); gmax = Math.max(gmax, g); }
  if (!Number.isFinite(gmin)) return false;
  const orthodox = rite === Worship.Orthodox, chapel = plan.area < CHAPEL_AREA || plan.nave < CHAPEL_NAVE;
  const cathedral = orthodox && !chapel && plan.nave >= CATHEDRAL_NAVE && plan.area >= CATHEDRAL_AREA;
  const gothic = !orthodox && !chapel && rite === Worship.Catholic && plan.nave >= GOTHIC_NAVE && plan.area >= GOTHIC_AREA;
  const stone = STONE[b.seed % STONE.length], copper = COPPER[(b.seed >>> 3) % COPPER.length], roof = orthodox ? copper : SLATE[(b.seed >>> 3) % SLATE.length];
  const trim = orthodox ? shade(copper, .92) : shade(stone, 1.06);
  const { nave, vc, at } = plan, hw = nave / 2, angle = Math.atan2(plan.az, plan.ax);
  const floor = gmax, base = gmin - .6;
  const E = floor + (chapel ? clamp(nave * .5 + 2, 4.5, 7) : clamp(nave * .55 + 2.5, 5, 15));
  const pitch = (orthodox ? 30 : chapel ? 40 : gothic ? 52 : 46) * Math.PI / 180, Hr = E + hw * Math.tan(pitch);
  let signed = 0;
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; signed += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1]; }
  const flip = signed > 0 ? 1 : -1;

  // Walls: the footprint, from under the lowest ground to the eaves; a flat cap at the eaves under
  // the roof closes what the simplified roof outline leaves open.
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, x0 = ring[i * 2], z0 = ring[i * 2 + 1], x1 = ring[j * 2], z1 = ring[j * 2 + 1], len = Math.hypot(x1 - x0, z1 - z0);
    if (len < .05) continue;
    face(out, [[x0, base, z0], [x1, base, z1], [x1, E, z1], [x0, E, z0]], shade(stone, .95 + .08 * hash(b.seed, i)), [(z1 - z0) / len * flip, 0, -(x1 - x0) / len * flip]);
  }
  const tris = earcut(ring as number[], []), start = out.p.length / 3;
  for (let k = 0; k < n; k++) out.vertex(ring[k * 2], E, ring[k * 2 + 1], 0, 1, 0, ...shade(roof, .9));
  for (let t = 0; t < tris.length; t += 3) orientedTri(out, start + tris[t], start + tris[t + 1], start + tris[t + 2], [0, 1, 0]);

  // Roof: every edge of the (simplified) outline slopes up to the ridge, which runs along the nave
  // from the entrance to where the apse begins: gables at a flat end, a half cone over a round apse.
  const roofRing = simplifyRing(ring, clamp(nave * .08, .5, 1.6)), m = roofRing.length / 2;
  let rs = 0;
  for (let i = 0; i < m; i++) { const j = (i + 1) % m; rs += roofRing[i * 2] * roofRing[j * 2 + 1] - roofRing[j * 2] * roofRing[i * 2 + 1]; }
  const rflip = rs > 0 ? 1 : -1;
  const ridgeAt = (x: number, z: number): Vec3 => {
    const u = (x - plan.cx) * plan.ax + (z - plan.cz) * plan.az, [rx, rz] = at(clamp(u, plan.ridge0, plan.ridge1), vc);
    return [rx, Hr, rz];
  };
  for (let i = 0; i < m; i++) {
    const j = (i + 1) % m, x0 = roofRing[i * 2], z0 = roofRing[i * 2 + 1], x1 = roofRing[j * 2], z1 = roofRing[j * 2 + 1], len = Math.hypot(x1 - x0, z1 - z0);
    if (len < .05) continue;
    const q0 = ridgeAt(x0, z0), q1 = ridgeAt(x1, z1), wall: Vec3 = [(z1 - z0) / len * rflip, 0, -(x1 - x0) / len * rflip];
    const pts: Vec3[] = Math.hypot(q1[0] - q0[0], q1[2] - q0[2]) < .02 ? [[x0, E, z0], [x1, E, z1], q0] : [[x0, E, z0], [x1, E, z1], q1, q0];
    // Sloping faces in roof colour; vertical ones (gables) in stone, facing out over their wall.
    const ex = x1 - x0, ez = z1 - z0, fx = q0[0] - x0, fy = Hr - E, fz = q0[2] - z0;
    const ny = ez * fx - ex * fz, nl = Math.hypot(ez * fy, ny, ex * fy) || 1;
    const vertical = Math.abs(ny) / nl < .08;
    face(out, pts, vertical ? shade(stone, .97) : shade(roof, .92 + .12 * hash(b.seed, 50 + i)), vertical ? wall : [wall[0] * .01, 1, wall[2] * .01]);
  }

  // The west tower (not on cathedrals, whose domes crown them): from the eaves to its top, a
  // little proud of the walls below; a copper dome, a pyramid roof or a spire above.
  const tw = plan.tower;
  const towerOn = !!tw && (!cathedral || tw.mapped);
  if (tw && towerOn) {
    const tl = tw.u1 - tw.u0, tb = tw.v1 - tw.v0, t = Math.min(tl, tb), [tx, tz] = at((tw.u0 + tw.u1) / 2, (tw.v0 + tw.v1) / 2);
    const T = chapel ? Math.max(Hr + 2.2, E + t * .9) : gothic ? E + nave * 1.2 : orthodox ? Math.max(Hr + 3, E + Math.max(4.5, nave * .8)) : Math.max(Hr + 3, E + nave * .95);
    addBox(out, tx, tz, E, T, tl / 2 + .1, tb / 2 + .1, angle, shade(stone, 1.02));
    addBox(out, tx, tz, T - .3, T + .12, tl / 2 + .35, tb / 2 + .35, angle, trim, true);
    const rTop = Math.min(tl, tb) / 2 + .1, turn = angle + Math.PI / 4;
    if (chapel) { spire(out, tx, tz, T + .12, rTop * Math.SQRT2 + .25, t * .85, 4, turn, roof); cross(out, tx, tz, T + .12 + t * .85, Math.max(.9, t * .3), angle); }
    else if (orthodox) {
      const r = t * .34;
      prism(out, tx, tz, T, T + t * .45, r, 8, angle, stone);
      dome(out, tx, tz, T + t * .45, r + .12, (r + .12) * 1.05, 8, 3, angle, copper);
      cross(out, tx, tz, T + t * .45 + (r + .12) * 1.05, Math.max(1, t * .32), angle);
    } else {
      const sides = gothic ? 8 : 4, S = (T - floor) * (gothic ? .75 : rite === Worship.Catholic ? .62 : .45), r = gothic ? rTop * .92 : rTop * Math.SQRT2 + .2;
      spire(out, tx, tz, T + .12, r, S, sides, gothic ? angle + Math.PI / 8 : turn, roof);
      cross(out, tx, tz, T + .12 + S, Math.max(1.2, t * .3), angle);
      // Gothic towers: a pinnacle at each corner round the spire.
      if (gothic) for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const [px, pz] = at((tw.u0 + tw.u1) / 2 + su * (tl / 2 - .2), (tw.v0 + tw.v1) / 2 + sv * (tb / 2 - .2));
        addBox(out, px, pz, T, T + 1.1, .32, .32, angle, shade(stone, 1.02));
        spire(out, px, pz, T + 1.1, .5, 2.4, 4, turn, roof);
      }
    }
    // Belfry: an arched opening high on each face.
    const bw = Math.min(.8, t * .16), by1 = T - 1.2 - bw, by0 = by1 - Math.min(3, (T - E) * .22);
    for (const [du, dv, len] of [[-1, 0, tb], [1, 0, tb], [0, -1, tl], [0, 1, tl]] as const) {
      const nx = plan.ax * du - plan.az * dv, nz = plan.az * du + plan.ax * dv, [fx, fz] = at((tw.u0 + tw.u1) / 2 + du * (tl / 2 + .1), (tw.v0 + tw.v1) / 2 + dv * (tb / 2 + .1));
      if (len > 2 && by0 > Hr + .2) arched(details, fx, fz, -nz, nx, nx, nz, by0, by1, bw, GLASS, gothic);
    }
  }

  // Domes on drums: a cathedral's crossing tower under two crossed barrel vaults, a big dome on a
  // tall drum and four small domes round it; other Orthodox churches one dome over the crossing.
  // Each drum: centre, foot (inside the roof or vaults), where it shows above them, top, radius.
  const domes: { x: number; z: number; y0: number; seen: number; y1: number; r: number; sides: number }[] = [];
  const X = plan.crossing;
  if (cathedral) {
    let B = Math.min(nave * .92, (plan.ridge1 - (towerOn && tw ? tw.u1 : plan.ridge0)) * .62);
    while (B > 6 && !plan.fits(X - B / 2, X + B / 2, vc - B / 2, vc + B / 2)) B -= .5;
    const [cx, cz] = at(X, vc), Hc = Hr + B * .15;
    addBox(out, cx, cz, E, Hc, B / 2, B / 2, angle, stone);
    // Barrel vaults along and across the nave: half cylinders whose copper runs a little past
    // the stone arches at their ends, so each arch reads with a copper rim (as the reference).
    for (const across of [0, 1]) {
      const [dx, dz] = across ? [-plan.az, plan.ax] : [plan.ax, plan.az], [sx, sz] = across ? [plan.ax, plan.az] : [-plan.az, plan.ax];
      const arc = (k: number) => { const a = Math.PI * k / 6; return [Math.cos(a) * B / 2, Math.sin(a) * B / 2]; };
      const P = (along: number, s: number, h: number): Vec3 => [cx + dx * along + sx * s, Hc + h, cz + dz * along + sz * s];
      for (let k = 0; k < 6; k++) {
        const [s0, h0] = arc(k), [s1, h1] = arc(k + 1), am = Math.PI * (k + .5) / 6, lip = B / 2 + .35;
        face(out, [P(-lip, s0, h0), P(lip, s0, h0), P(lip, s1, h1), P(-lip, s1, h1)], shade(copper, .94 + .1 * hash(k, across)), [sx * Math.cos(am), Math.sin(am), sz * Math.cos(am)]);
        for (const e of [-1, 1]) face(out, [P(e * B / 2, 0, 0), P(e * B / 2, s0, h0), P(e * B / 2, s1, h1)], shade(stone, 1.02), [dx * e, 0, dz * e]);
      }
      // Three arched windows in each arch, the middle one tallest.
      for (const e of [-1, 1]) for (const k of [-1, 0, 1]) {
        const half = clamp(B * .045, .45, .9), [wx, , wz] = P(e * B / 2, k * B * .2, 0), y1 = Hc + (k ? B * .1 : B * .2) - half;
        arched(details, wx, wz, sx, sz, dx * e, dz * e, Hc - B * .07, y1, half, GLASS);
      }
    }
    const rD = B * .34;
    domes.push({ x: cx, z: cz, y0: Hc + B * .25, seen: Hc + B / 2, y1: Hc + B / 2 + rD * 1.15, r: rD, sides: 12 });
    // Corner towers with small domes, where the nave has room for them (in pairs across it).
    const ts = clamp(B * .24, 2.2, 4.2);
    for (const su of [-1, 1]) {
      const u = X + su * (B / 2 + ts * .55), v = hw - ts / 2 - .2;
      if (!plan.fits(u - ts / 2, u + ts / 2, vc - v - ts / 2, vc - v + ts / 2) || !plan.fits(u - ts / 2, u + ts / 2, vc + v - ts / 2, vc + v + ts / 2)) continue;
      for (const sv of [-1, 1]) {
        const [px, pz] = at(u, vc + sv * v), top = Hc + B * .18;
        addBox(out, px, pz, E, top, ts / 2, ts / 2, angle, shade(stone, 1.01));
        domes.push({ x: px, z: pz, y0: top, seen: top, y1: top + ts * .7, r: ts * .38, sides: 8 });
      }
    }
  } else if (orthodox && !chapel) {
    const rD = clamp(nave * .3, 1.6, Math.min(4.5, hw - .4));
    const [cx, cz] = at(X, vc);
    domes.push({ x: cx, z: cz, y0: E, seen: Hr, y1: Hr + Math.max(1.4, rD * 1.1), r: rD, sides: rD > 2.6 ? 12 : 8 });
  } else if (orthodox && !towerOn) {
    // A small chapel without room for a tower: one small dome on the ridge.
    const [cx, cz] = at(X, vc), rD = clamp(nave * .26, 1.1, 2);
    domes.push({ x: cx, z: cz, y0: E, seen: Hr, y1: Hr + rD * .9, r: rD, sides: 8 });
  }
  for (const [k, d] of domes.entries()) {
    prism(out, d.x, d.z, d.y0, d.y1, d.r, d.sides, angle, stone);
    const r = d.r * 1.06 + .1, h = r * (k === 0 ? 1.08 : 1.02);
    // A cornice ring round the top of the drum, the dome on it, a small lantern and the cross.
    prism(details, d.x, d.z, d.y1 - .3, d.y1 + .02, r + .08, d.sides, angle, trim);
    dome(out, d.x, d.z, d.y1, r, h, d.sides, d.sides > 8 ? 4 : 3, angle, copper);
    const top = d.y1 + h, big = k === 0;
    if (big && d.r > 2.4) {
      const lh = d.r * .22, lr = d.r * .13;
      prism(out, d.x, d.z, top - .15, top + lh, lr, 6, angle, stone);
      spire(out, d.x, d.z, top + lh, lr + .06, lr * 1.1, 6, angle, copper);
      cross(out, d.x, d.z, top + lh + lr * 1.1 - .05, Math.max(1.4, d.r * .38), angle);
    } else cross(big ? out : details, d.x, d.z, top - .05, Math.max(.8, d.r * .5), angle);
    // Drum windows where the drum shows: an arched window on every face of a big drum, every
    // other face of a small one.
    const hD = d.y1 - Math.max(d.seen, d.y0) - .3, every = d.sides >= 12 ? 1 : 2;
    if (hD > 1.2) for (let s = 0; s < d.sides; s += every) {
      const a = angle + (s + .5) / d.sides * Math.PI * 2, apothem = d.r * Math.cos(Math.PI / d.sides), side = 2 * d.r * Math.sin(Math.PI / d.sides);
      const nx = Math.cos(a), nz = Math.sin(a), half = Math.min(side * .26, .9), y0 = d.y1 - .3 - hD * .85, y1 = d.y1 - .3 - hD * .18 - half;
      if (y1 > y0 + .3) arched(details, d.x + nx * apothem, d.z + nz * apothem, -nz, nx, nx, nz, y0, y1, half, GLASS);
    }
  }
  // No tower and no dome (a small western chapel too short for a tower): a bellcote on the gable.
  if (!towerOn && !domes.length) {
    const [px, pz] = at(plan.ridge0 + 1, vc), s = clamp(nave * .16, .8, 1.4);
    addBox(out, px, pz, Hr - .6, Hr + s * 1.6, s / 2, s / 2, angle, stone);
    spire(out, px, pz, Hr + s * 1.6, s * .8, s * 1.2, 4, angle + Math.PI / 4, roof);
    cross(out, px, pz, Hr + s * 2.8, .8, angle);
  }

  // Near details: cornice at the eaves, a plinth round the walls, arched windows, the door and
  // steps up to it.
  if (n <= 40) addCornice(details, ring, flip, E - .38, E + .08, .28, .05, trim);
  const clear = (x: number, z: number, margin: number) => field.carriagewayEdge(x, z, 4) > margin && !nearRide(x, z, margin) && field.waterLevelAt(x, z) === undefined && !(field.buildingAt(x, z) && field.buildingAt(x, z) !== b);
  let plinth = PLINTH_DEPTH;
  for (let i = 0; i < n && plinth > 0; i++) {
    const h = (i + n - 1) % n, j = (i + 1) % n;
    const e0x = ring[i * 2] - ring[h * 2], e0z = ring[i * 2 + 1] - ring[h * 2 + 1], e1x = ring[j * 2] - ring[i * 2], e1z = ring[j * 2 + 1] - ring[i * 2 + 1];
    const l0 = Math.hypot(e0x, e0z) || 1, l1 = Math.hypot(e1x, e1z) || 1, mx = (e0z / l0 + e1z / l1) * flip, mz = -(e0x / l0 + e1x / l1) * flip, ml = Math.hypot(mx, mz) || 1;
    while (plinth > 0 && !clear(ring[i * 2] + mx / ml * plinth, ring[i * 2 + 1] + mz / ml * plinth, .15)) plinth = plinth > .3 ? .25 : 0;
  }
  if (plinth > 0) addCornice(details, ring, flip, gmin - 1.2, floor + PLINTH_RISE, plinth, 0, PLINTH);
  // The door: the middle of the entrance wall (the widest wall facing out of the entrance end).
  let door: { x: number; z: number; tx: number; tz: number; nx: number; nz: number; len: number } | null = null, doorScore = -Infinity;
  const windowTop = E - .7, pointed = !orthodox && rite !== Worship.Protestant;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, x0 = ring[i * 2], z0 = ring[i * 2 + 1], x1 = ring[j * 2], z1 = ring[j * 2 + 1], len = Math.hypot(x1 - x0, z1 - z0);
    if (len < 1.8) continue;
    const tx = (x1 - x0) / len, tz = (z1 - z0) / len, nx = tz * flip, nz = -tx * flip, mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
    const u = (mx - plan.cx) * plan.ax + (mz - plan.cz) * plan.az, facing = -(nx * plan.ax + nz * plan.az);
    if (facing > .7 && len >= 2.2) { const sc = -u + len * .2; if (sc > doorScore) { doorScore = sc; door = { x: mx, z: mz, tx, tz, nx, nz, len }; } }
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, x0 = ring[i * 2], z0 = ring[i * 2 + 1], x1 = ring[j * 2], z1 = ring[j * 2 + 1], len = Math.hypot(x1 - x0, z1 - z0);
    if (len < 2.6) continue;
    const tx = (x1 - x0) / len, tz = (z1 - z0) / len, nx = tz * flip, nz = -tx * flip, mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
    const entry = !!door && Math.hypot(door.x - mx, door.z - mz) < .01;
    if (entry && len < 7) continue;
    const bay = orthodox ? 4.2 : 4.6, count = Math.max(1, Math.floor(len / bay)), half = Math.min(orthodox ? .55 : .65, len / count * .16);
    const y0 = floor + Math.max(1.8, (E - floor) * .3), y1 = windowTop - half * (pointed ? 1.5 : 1);
    if (y1 < y0 + .8) continue;
    // The entrance wall: a window either side of the door.
    for (const s of entry ? [len / 6, len * 5 / 6] : Array.from({ length: count }, (_, k) => (k + .5) * len / count)) arched(details, x0 + tx * s, z0 + tz * s, tx, tz, nx, nz, y0, y1, half, GLASS, pointed);
  }
  if (door) {
    const half = clamp(door.len * .11, .65, 1.3), top = floor + PLINTH_RISE + Math.min(E - floor - 1.5, half * 2.6 + .6);
    arched(details, door.x, door.z, door.tx, door.tz, door.nx, door.nz, floor + PLINTH_RISE, top, half, DOOR, pointed);
    // Gothic west fronts: a rose window over the door.
    const rose = Math.min(1.5, (E - 1.4 - top) / 2 - .25);
    if (gothic && rose > .6) {
      const ry = top + .6 + rose, pts: Vec3[] = [];
      for (let k = 0; k < 10; k++) { const a = k / 10 * Math.PI * 2; pts.push([door.x + door.nx * .05 + door.tx * Math.cos(a) * rose, ry + Math.sin(a) * rose, door.z + door.nz * .05 + door.tz * Math.cos(a) * rose]); }
      face(details, pts, GLASS, [door.nx, 0, door.nz]);
    }
    // Steps from the plinth down to the ground in front of the door, as far as they are clear.
    const width = Math.max(half + .8, Math.min(door.len * .3, 5)), drop = floor + PLINTH_RISE - height(door.x + door.nx * (plinth + 1.2), door.z + door.nz * (plinth + 1.2));
    const count = clamp(Math.ceil(drop / STEP_RISE), 2, 10), rise = Math.max(.08, drop / count);
    let fit = 0;
    for (let k = 0; k < count; k++) {
      const along = plinth + (k + 1) * STEP_RUN;
      if (!clear(door.x + door.nx * along + door.tx * width, door.z + door.nz * along + door.tz * width, .2) || !clear(door.x + door.nx * along - door.tx * width, door.z + door.nz * along - door.tz * width, .2)) break;
      fit++;
    }
    if (fit >= 2) for (let k = 0; k < fit; k++) {
      const along = plinth + (k + .5) * STEP_RUN, sx = door.x + door.nx * along, sz = door.z + door.nz * along;
      const low = Math.min(height(sx + door.tx * width, sz + door.tz * width), height(sx - door.tx * width, sz - door.tz * width), height(sx + door.nx * STEP_RUN / 2, sz + door.nz * STEP_RUN / 2));
      const top = floor + PLINTH_RISE - (k + 1) * rise;
      if (top < low - .02) break;
      addBox(details, sx, sz, low - .35, top, STEP_RUN / 2 + .01, width, Math.atan2(door.nz, door.nx), shade(STEP, 1 - k * .015));
    }
  }
  return true;
}

/** The tallest tower of its district (at least MAST_MIN m, taller than every other within
 *  MAST_REACH m; ties by seed) carries an antenna mast cluster on its crown, as the reference
 *  high rise: one or two per town, never on every tower. */
const MAST_MIN = 40, MAST_REACH = 1200, MAST = rgb(0x3a4048);
/** Crown storey on towers (`buildingDetails`): 3.45 m over the roof, 0.32 of the box each side. */
const CROWN = 3.45, CROWN_SIZE = .32;
const districtTops = new WeakMap<readonly WorldBuilding[], Set<WorldBuilding>>();
const centreOf = (ring: readonly number[]): [number, number] => { let x = 0, z = 0; const n = ring.length / 2; for (let i = 0; i < n; i++) { x += ring[i * 2]; z += ring[i * 2 + 1]; } return [x / n, z / n]; };
export function districtTop(buildings: readonly WorldBuilding[], b: WorldBuilding): boolean {
  if (b.height < MAST_MIN || b.worship) return false;
  let tops = districtTops.get(buildings);
  if (!tops) {
    const tall = buildings.filter(o => o.height >= MAST_MIN && !o.worship).map(o => ({ o, c: centreOf(o.ring) }));
    tops = new Set(tall.filter(a => !tall.some(t => t !== a && (t.o.height > a.o.height || (t.o.height === a.o.height && t.o.seed > a.o.seed)) && Math.hypot(t.c[0] - a.c[0], t.c[1] - a.c[1]) < MAST_REACH)).map(a => a.o));
    districtTops.set(buildings, tops);
  }
  return tops.has(b);
}
export function towerMasts(field: WorldField, b: WorldBuilding, height: (x: number, z: number) => number, details: MeshBuilder) {
  if (!districtTop(field.world.buildings, b)) return;
  const box = orientedBox(b.ring);
  if (!box || !field.buildingAt(box.cx, box.cz)) return;
  let gmax = -Infinity;
  for (let i = 0; i < b.ring.length; i += 2) gmax = Math.max(gmax, height(b.ring[i], b.ring[i + 1]));
  if (!Number.isFinite(gmax)) return;
  // On the crown storey where the tower has one, else on the roof; masts stand from the roof up.
  const roof = gmax + b.height, crown = box.length > 10 && box.width > 8 ? CROWN : 0, c = Math.cos(box.angle), s = Math.sin(box.angle);
  const hu = crown ? box.length * CROWN_SIZE : box.length * .4, hv = crown ? box.width * CROWN_SIZE : box.width * .4;
  for (const [fu, fv, h] of [[-.45, .25, 7.5], [.15, -.35, 11], [.5, .4, 5]]) {
    const u = fu * hu, v = fv * hv, x = box.cx + u * c - v * s, z = box.cz + u * s + v * c, top = roof + crown + h;
    addBox(details, x, z, roof, top, .1, .1, box.angle, MAST);
    for (const k of [.55, .8]) addBox(details, x, z, roof + crown + h * k, roof + crown + h * k + .08, .55, .04, box.angle + Math.PI / 2, MAST, true);
  }
}

/** Clock towers (mapped as such: tower:type=clock, building=clock_tower): light render, a clock on
 *  every side (white face, dark rim and hands at ten past ten), a dark helm roof with a lantern and
 *  spire. False for a footprint too large for a tower (left to `building`). */
const CLOCK_WALL = rgb(0xece3cf), CLOCK_FACE = rgb(0xf5f2ea), CLOCK_INK = rgb(0x24272c), HELM = rgb(0x3c4147);
/** Tower height per metre of its narrower side, and its range (m). */
const CLOCK_RISE = 3.2, CLOCK_MIN = 12, CLOCK_MAX = 24;
export function clockTower(b: WorldBuilding, height: (x: number, z: number) => number, out: MeshBuilder, details: MeshBuilder): boolean {
  const ring = b.ring, n = ring.length / 2, box = orientedBox(ring);
  if (!box || box.width < 2.5 || box.length > 16) return false;
  let gmin = Infinity, gmax = -Infinity, signed = 0;
  for (let i = 0; i < n; i++) { const g = height(ring[i * 2], ring[i * 2 + 1]); gmin = Math.min(gmin, g); gmax = Math.max(gmax, g); const j = (i + 1) % n; signed += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1]; }
  if (!Number.isFinite(gmin)) return false;
  const flip = signed > 0 ? 1 : -1, side = box.width, top = gmax + clamp(side * CLOCK_RISE, CLOCK_MIN, CLOCK_MAX), c = Math.cos(box.angle), s = Math.sin(box.angle);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, x0 = ring[i * 2], z0 = ring[i * 2 + 1], x1 = ring[j * 2], z1 = ring[j * 2 + 1], len = Math.hypot(x1 - x0, z1 - z0);
    if (len < .05) continue;
    face(out, [[x0, gmin - .6, z0], [x1, gmin - .6, z1], [x1, top, z1], [x0, top, z0]], shade(CLOCK_WALL, .95 + .07 * hash(b.seed, i)), [(z1 - z0) / len * flip, 0, -(x1 - x0) / len * flip]);
  }
  addCornice(details, ring, flip, top - .45, top + .1, .3, .05, shade(CLOCK_WALL, 1.05));
  // A string course two thirds up, below the clock storey.
  addCornice(details, ring, flip, gmax + (top - gmax) * .62 - .12, gmax + (top - gmax) * .62 + .12, .12, 0, shade(CLOCK_WALL, 1.04));
  // Helm: a pyramid over the eaves, a lantern, a spire and its ball.
  const r = (Math.max(box.length, box.width) / 2 + .35) * Math.SQRT2, helm = side * .55, lantern = side * .15;
  spire(out, box.cx, box.cz, top + .1, r, helm, 4, box.angle + Math.PI / 4, HELM);
  prism(out, box.cx, box.cz, top + .1 + helm * .7, top + .1 + helm * .7 + side * .38, lantern, 8, box.angle, CLOCK_WALL);
  spire(out, box.cx, box.cz, top + .1 + helm * .7 + side * .38, lantern + .12, side * .75, 8, box.angle, HELM);
  addBox(details, box.cx, box.cz, top + .1 + helm * .7 + side * 1.13, top + .1 + helm * .7 + side * 1.13 + .5, .12, .12, box.angle, GOLD);
  // A clock on each side, with an arched window below it.
  const rad = clamp(side * .3, .8, 1.8);
  for (const [du, dv, half] of [[1, 0, box.width / 2], [-1, 0, box.width / 2], [0, 1, box.length / 2], [0, -1, box.length / 2]] as const) {
    const ext = du ? box.length / 2 : box.width / 2, nx = du * c - dv * s, nz = du * s + dv * c, tx = -nz, tz = nx;
    if (half < rad + .2) continue;
    const cx = box.cx + nx * (ext + .05), cz = box.cz + nz * (ext + .05), cy = top - rad - .75, toward: Vec3 = [nx, 0, nz];
    const disc = (radius: number, lift: number, color: Color) => { const pts: Vec3[] = []; for (let k = 0; k < 12; k++) { const a = k / 12 * Math.PI * 2; pts.push([cx + nx * lift + tx * Math.cos(a) * radius, cy + Math.sin(a) * radius, cz + nz * lift + tz * Math.cos(a) * radius]); } face(out, pts, color, toward); };
    disc(rad + .14, 0, CLOCK_INK);
    disc(rad, .03, CLOCK_FACE);
    // Hands at ten past ten.
    for (const [a, len, w] of [[Math.PI * 5 / 6, rad * .85, .09], [Math.PI / 6, rad * .6, .12]] as const) {
      const hx = Math.cos(a), hy = Math.sin(a), px = -hy, py = hx, P = (u: number, v: number): Vec3 => [cx + nx * .06 + tx * (hx * u + px * v), cy + hy * u + py * v, cz + nz * .06 + tz * (hx * u + px * v)];
      face(details, [P(-.1, -w / 2), P(len, -w / 2), P(len, w / 2), P(-.1, w / 2)], CLOCK_INK, toward);
    }
    arched(details, box.cx + nx * ext, box.cz + nz * ext, tx, tz, nx, nz, gmax + (top - gmax) * .35, gmax + (top - gmax) * .35 + 1.6, .42, GLASS);
  }
  return true;
}

// ─── skyline silhouettes (`skyline.ts`) ───────────────────────────────
// A landmark seen from beyond the streamed chunks: the same massing, heights and palette as the
// near model (the same rules from the same plan), in a few dozen triangles, sunk SKY_SINK under the
// lowest ground so the coarse distant landscape never shows under it.
export const SKY_SINK = 12;
/** Far off, drums and domes have this many sides (a cathedral's main dome six): a silhouette of a
 *  few dozen triangles. */
const SIL_SIDES = 4;

/** A church's far silhouette: the nave box and its roof, the west tower with its spire, dome or
 *  pyramid, the domes on drums. False where `buildChurch` builds none. */
export function churchSilhouette(b: WorldBuilding, height: (x: number, z: number) => number, street: ((x: number, z: number) => number) | undefined, out: MeshBuilder): boolean {
  const rite = b.worship;
  if (rite === undefined || rite === Worship.Muslim || rite === Worship.Jewish || rite === Worship.Other) return false;
  const plan = churchPlan(b.ring, street);
  if (!plan) return false;
  const ring = b.ring, n = ring.length / 2;
  let gmin = Infinity, gmax = -Infinity;
  for (let i = 0; i < n; i++) { const g = height(ring[i * 2], ring[i * 2 + 1]); gmin = Math.min(gmin, g); gmax = Math.max(gmax, g); }
  if (!Number.isFinite(gmin)) return false;
  // As `buildChurch`.
  const orthodox = rite === Worship.Orthodox, chapel = plan.area < CHAPEL_AREA || plan.nave < CHAPEL_NAVE;
  const cathedral = orthodox && !chapel && plan.nave >= CATHEDRAL_NAVE && plan.area >= CATHEDRAL_AREA;
  const gothic = !orthodox && !chapel && rite === Worship.Catholic && plan.nave >= GOTHIC_NAVE && plan.area >= GOTHIC_AREA;
  const stone = STONE[b.seed % STONE.length], copper = COPPER[(b.seed >>> 3) % COPPER.length], roof = orthodox ? copper : SLATE[(b.seed >>> 3) % SLATE.length];
  const { nave, vc, at } = plan, hw = nave / 2, L = plan.length, angle = Math.atan2(plan.az, plan.ax);
  const floor = gmax, base = gmin - SKY_SINK;
  const E = floor + (chapel ? clamp(nave * .5 + 2, 4.5, 7) : clamp(nave * .55 + 2.5, 5, 15));
  const pitch = (orthodox ? 30 : chapel ? 40 : gothic ? 52 : 46) * Math.PI / 180, Hr = E + hw * Math.tan(pitch);
  // The nave: its box along the axis to the eaves; the roof up to the ridge, gabled at the
  // entrance, hipped over an apse.
  const [ax, az] = [plan.ax, plan.az], sx = -az, sz = ax, c = [at(-L / 2, vc - hw), at(L / 2, vc - hw), at(L / 2, vc + hw), at(-L / 2, vc + hw)];
  const out4: Vec3[] = [[-sx, 0, -sz], [ax, 0, az], [sx, 0, sz], [-ax, 0, -az]];
  for (let k = 0; k < 4; k++) { const p = c[k], q = c[(k + 1) % 4]; face(out, [[p[0], base, p[1]], [q[0], base, q[1]], [q[0], E, q[1]], [p[0], E, p[1]]], shade(stone, .96 + .06 * hash(b.seed, k)), out4[k]); }
  const r0 = at(plan.ridge0, vc), r1 = at(plan.ridge1, vc), R0: Vec3 = [r0[0], Hr, r0[1]], R1: Vec3 = [r1[0], Hr, r1[1]], e = c.map(p => [p[0], E, p[1]] as Vec3);
  face(out, [e[0], e[1], R1, R0], shade(roof, .95), [-sx, 1, -sz]);
  face(out, [e[3], e[2], R1, R0], shade(roof, 1.02), [sx, 1, sz]);
  face(out, [e[3], e[0], R0], shade(stone, .97), [-ax, 0, -az]);
  face(out, [e[1], e[2], R1], plan.ridge1 < L / 2 - .5 ? roof : shade(stone, .97), [ax, plan.ridge1 < L / 2 - .5 ? 1 : 0, az]);
  // The west tower and its top.
  const tw = plan.tower, towerOn = !!tw && (!cathedral || tw.mapped);
  if (tw && towerOn) {
    const tl = tw.u1 - tw.u0, tb = tw.v1 - tw.v0, t = Math.min(tl, tb), [tx, tz] = at((tw.u0 + tw.u1) / 2, (tw.v0 + tw.v1) / 2);
    const T = chapel ? Math.max(Hr + 2.2, E + t * .9) : gothic ? E + nave * 1.2 : orthodox ? Math.max(Hr + 3, E + Math.max(4.5, nave * .8)) : Math.max(Hr + 3, E + nave * .95);
    addBox(out, tx, tz, E, T, tl / 2 + .1, tb / 2 + .1, angle, shade(stone, 1.02));
    const rTop = t / 2 + .1, turn = angle + Math.PI / 4;
    if (chapel) spire(out, tx, tz, T + .12, rTop * Math.SQRT2 + .25, t * .85, 4, turn, roof);
    // Far off, the tower's drum and onion read as one cap.
    else if (orthodox) { const r = t * .34; dome(out, tx, tz, T, r + .12, t * .45 + (r + .12) * 1.05, SIL_SIDES, 1, angle, copper); }
    else spire(out, tx, tz, T + .12, gothic ? rTop * .92 : rTop * Math.SQRT2 + .2, (T - floor) * (gothic ? .75 : rite === Worship.Catholic ? .62 : .45), gothic ? 8 : 4, gothic ? angle + Math.PI / 8 : turn, roof);
  }
  // Domes on drums, as `buildChurch` places them.
  const X = plan.crossing, domes: { x: number; z: number; y0: number; y1: number; r: number; sides: number }[] = [];
  if (cathedral) {
    let B = Math.min(nave * .92, (plan.ridge1 - (towerOn && tw ? tw.u1 : plan.ridge0)) * .62);
    while (B > 6 && !plan.fits(X - B / 2, X + B / 2, vc - B / 2, vc + B / 2)) B -= .5;
    const [cx, cz] = at(X, vc), Hc = Hr + B * .15, rD = B * .34;
    addBox(out, cx, cz, E, Hc + B / 2, B / 2, B / 2, angle, stone);
    domes.push({ x: cx, z: cz, y0: Hc + B / 2, y1: Hc + B / 2 + rD * 1.15, r: rD, sides: 8 });
    // The four small corner domes are lost at a skyline's distance.
  } else if (orthodox && !chapel) {
    const rD = clamp(nave * .3, 1.6, Math.min(4.5, hw - .4)), [cx, cz] = at(X, vc);
    domes.push({ x: cx, z: cz, y0: E, y1: Hr + Math.max(1.4, rD * 1.1), r: rD, sides: 6 });
  } else if (orthodox && !towerOn) {
    const [cx, cz] = at(X, vc), rD = clamp(nave * .26, 1.1, 2);
    domes.push({ x: cx, z: cz, y0: E, y1: Hr + rD * .9, r: rD, sides: 6 });
  }
  domes.forEach((d, k) => {
    const r = d.r * 1.06 + .1, sides = Math.min(d.sides, cathedral ? 6 : SIL_SIDES);
    if (d.y1 > d.y0) prism(out, d.x, d.z, d.y0, d.y1, d.r, sides, angle, stone);
    dome(out, d.x, d.z, d.y1, r, r * (k === 0 ? 1.08 : 1.02), sides, 2, angle, copper);
  });
  return true;
}

/** A clock tower's far silhouette: its light shaft to the height `clockTower` gives it, the dark helm and spire. */
export function clockSilhouette(b: WorldBuilding, height: (x: number, z: number) => number, out: MeshBuilder): boolean {
  const ring = b.ring, n = ring.length / 2, box = orientedBox(ring);
  if (!box || box.width < 2.5 || box.length > 16) return false;
  let gmin = Infinity, gmax = -Infinity;
  for (let i = 0; i < n; i++) { const g = height(ring[i * 2], ring[i * 2 + 1]); gmin = Math.min(gmin, g); gmax = Math.max(gmax, g); }
  if (!Number.isFinite(gmin)) return false;
  const side = box.width, top = gmax + clamp(side * CLOCK_RISE, CLOCK_MIN, CLOCK_MAX), r = (Math.max(box.length, box.width) / 2 + .35) * Math.SQRT2, helm = side * .55;
  addBox(out, box.cx, box.cz, gmin - SKY_SINK, top, box.length / 2, box.width / 2, box.angle, CLOCK_WALL);
  spire(out, box.cx, box.cz, top + .1, r, helm, 4, box.angle + Math.PI / 4, HELM);
  spire(out, box.cx, box.cz, top + .1 + helm * .7, side * .3, side * 1.13, 4, box.angle + Math.PI / 4, HELM);
  return true;
}
