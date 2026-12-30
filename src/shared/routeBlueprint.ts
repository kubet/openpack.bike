// Route blueprints: the catalog's routes written by hand, leg by leg, and compiled into a map. A leg
// says how long it is, how steep (as a grade, so a climb is exactly as long and as steep as it was
// designed), how it bends, and which timed segment it is. The road's heights are the blueprint's
// own (`meta.profile: "authored"`): the scenery shapes itself around the road (RoadLevelField),
// instead of the road being laid over noise terrain whose hills nobody chose.
//
// Compilation, every SAMPLE_M of road:
//   1. A loop's bends are first nudged (each 60–140 % of its design, closingTurns) until the legs
//      end HOME_M behind the start, heading the way it leaves: the road home is a run-in.
//   2. Grade: each leg's (or a ramp from one grade to another), eased into the next over EASE_M;
//      hairpin bends ride flatter and their ramps steeper by the same metres. A loop's leftover
//      height is taken up by its descents (or climbs), a little steeper.
//   3. Heading: each bend's turn spread as a smooth bump of curvature (no kinks); hairpins of
//      HAIRPIN_R radius, alternating, each HAIRPIN_FAN short of a half-turn so the ramps fan out;
//      a gentle wander on long straights.
//   4. A loop closes with a short road home: a smooth curve back to the start on both headings,
//      its tangents the gap's length (a longer tangent over a short gap loops past the start).
//      It must not pass the start line nor turn tighter than HOME_MIN_RADIUS.
//   5. Checks: the road never crosses itself or runs closer than MIN_GAP_M to another part of it;
//      a loop that can't close or balance its height says why.
import type { MapData, MapMeta, SceneryZone, SetPiece, SetPieceKind, TrackSegment, ZoneMark } from "./mapFormat";
import { createRouteCurve, curveStations } from "./routeCurve";

export interface Leg {
  /** Road length (m). */
  m: number;
  /** Grade in % (one number: held; two: a ramp from the first to the second). Default 0. */
  grade?: number | [number, number];
  /** Heading change over the leg (degrees; + is a left bend). */
  turn?: number;
  /** Hairpins across the leg: this many half-turns, alternating, the first to `hairpinSide`. */
  hairpins?: number;
  /** The first hairpin's side: 1 left (default), -1 right. */
  hairpinSide?: 1 | -1;
  /** A gentle wander (degrees either way) on a long leg, in whole waves: it adds no net turn. */
  wander?: number;
  /** A timed segment over this leg (`last`: over only its last metres). */
  segment?: { id: string; name: string; kind: "sprint" | "kom" | "descent"; last?: number };
  /** Set pieces on this leg (a landmark to ride toward, past or through): `at` its place along the
   *  leg (0..1, default .5), `side` 1 left or -1 right (none: over the road, for the kinds that
   *  span it), `off` how far out from the road's centre (m). */
  pieces?: { kind: SetPieceKind; at?: number; side?: 1 | -1; off?: number; ahead?: number }[];
  /** The scenery from this leg's start on (`SceneryZone`), until a later leg names another;
   *  `zoneAt` starts it part way along the leg instead (0..1). */
  zone?: SceneryZone;
  zoneAt?: number;
}

export interface RouteBlueprint {
  id: string;
  name: string;
  description: string;
  world: "alpine" | "fjord" | "desert" | "sunset_dunes" | "volcanic";
  biome: string;
  weather: string;
  seed: number;
  /** A loop (default) or start to finish. */
  closed?: boolean;
  /** A sprint for the line: the route's last `m` metres, ending on it. */
  finish?: { id: string; name: string; m: number };
  /** The modes it is made for, besides a free ride (any route) and a ghost race (any you rode). */
  modes?: RouteMode[];
  legs: Leg[];
}
/** Modes a catalog route can be made for: a workout or Work me out (a road for training), a race
 *  (a road that decides one), a group ride (a road to ride together). */
export type RouteMode = "workout" | "coach" | "race" | "group";

export const SAMPLE_M = 5, EASE_M = 60, HAIRPIN_R = 28, MIN_GAP_M = 30, HAIRPIN_FLAT = .55;
const RAD = Math.PI / 180;
/** A loop's legs aim to end this far behind its start (m); its road home may turn no tighter (m):
 *  a crit's corner (HAIRPIN_R is a hairpin's), never a hook. */
export const HOME_M = 250, HOME_MIN_RADIUS = 30;

export interface CompiledRoute { map: MapData; report: BlueprintReport }
export interface BlueprintReport {
  lengthM: number;
  /** A loop's road home (m), and its grade (%). */
  homeM: number;
  homeGrade: number;
  /** What the descents (or climbs) were scaled by so the loop ends at its start's height. */
  heightScale: number;
  /** Per leg: its start station (m) and its average grade (%) as compiled. */
  legs: { start: number; m: number; grade: number }[];
  problems: string[];
}

/** Each sample's leg, and its place in the leg (0..1). */
function legAt(legs: readonly Leg[], starts: readonly number[], s: number): { i: number; u: number } {
  let i = 0;
  while (i + 1 < legs.length && s >= starts[i + 1]) i++;
  return { i, u: Math.min(1, Math.max(0, (s - starts[i]) / legs[i].m)) };
}

/** How far short of a half-turn each hairpin turns: the ramps fan out up the mountainside instead
 *  of stacking parallel. */
export const HAIRPIN_FAN = 8 * Math.PI / 180;

/** Where a leg's hairpins are: their centres along the leg (m), the half-turn's arc length, and
 *  each one's turn (radians, signed). Ramps run 75–125 % of their mean length (a fixed pattern,
 *  the same every build), as a real climb's do. */
function hairpinArcs(leg: Leg): { centres: number[]; arc: number; turns: number[] } {
  const n = leg.hairpins ?? 0, arc = Math.PI * HAIRPIN_R;
  if (!n) return { centres: [], arc, turns: [] };
  const weights = Array.from({ length: n + 1 }, (_, k) => 1 + .25 * Math.sin(k * 2.399 + leg.m * .001));
  const sum = weights.reduce((a, w) => a + w, 0), rampTotal = leg.m - n * arc, centres: number[] = [];
  let at = 0;
  for (let k = 0; k < n; k++) { at += rampTotal * weights[k] / sum; centres.push(at + arc / 2); at += arc; }
  const side = leg.hairpinSide ?? 1;
  // Each turns a fan's width short of a half-turn, alternately left and right: the two ramps at a
  // bend open away from it (as a switchback's do), and a pair adds no turn.
  const turns = centres.map((_, j) => side * (j % 2 ? -1 : 1) * (Math.PI - HAIRPIN_FAN));
  return { centres, arc, turns };
}

/** Where a set of legs ends (x, z, heading), drawn coarsely: each bend's turn times `scale[i]`. */
function legsEnd(legs: readonly Leg[], scale: readonly number[]): [number, number, number] {
  let x = 0, z = 0, h = 0;
  const step = 10;
  legs.forEach((leg, i) => {
    const pins = hairpinArcs(leg), n = Math.max(1, Math.round(leg.m / step)), d = leg.m / n;
    for (let k = 0; k < n; k++) {
      const u = (k + .5) / n, along = u * leg.m;
      let kappa = (leg.turn ?? 0) * scale[i] * RAD * 2 * Math.sin(Math.PI * u) ** 2 / leg.m;
      pins.centres.forEach((c, j) => { const v = (along - c) / pins.arc + .5; if (v >= 0 && v <= 1) kappa += pins.turns[j] * 2 * Math.sin(Math.PI * v) ** 2 / pins.arc; });
      const mid = h + kappa * d / 2; x += Math.cos(mid) * d; z -= Math.sin(mid) * d; h += kappa * d;
    }
  });
  return [x, z, h];
}

/** A loop's bends, each scaled (0.6–1.4) so the legs end HOME_M behind the start heading the way it
 *  leaves, leaving a short straight road home: coordinate descent on the end's miss, the heading's
 *  miss (as metres at 200 m a radian) and how far each bend moved from its design. */
function closingTurns(legs: readonly Leg[]): Leg[] {
  const bends = legs.map((leg, i) => leg.turn ? i : -1).filter(i => i >= 0);
  if (!bends.length) return legs.slice();
  const scale = legs.map(() => 1);
  const cost = () => {
    const [x, z, h] = legsEnd(legs, scale), turns = Math.round(h / (2 * Math.PI)) || Math.sign(h) || 1;
    return (x + HOME_M) ** 2 + z * z + (200 * (h - turns * 2 * Math.PI)) ** 2 + bends.reduce((a, i) => a + (400 * (scale[i] - 1)) ** 2, 0);
  };
  let best = cost();
  for (const step of [.2, .1, .05, .02, .01, .005]) {
    for (let round = 0, better = true; better && round < 40; round++) {
      better = false;
      for (const i of bends) for (const dir of [1, -1]) {
        const was = scale[i], next = Math.min(1.4, Math.max(.6, was + dir * step));
        if (next === was) continue;
        scale[i] = next; const c = cost();
        if (c < best - 1e-6) { best = c; better = true; } else scale[i] = was;
      }
    }
  }
  return legs.map((leg, i) => leg.turn ? { ...leg, turn: leg.turn * scale[i] } : leg);
}

export function compileBlueprint(input: RouteBlueprint): CompiledRoute {
  const closed = input.closed !== false, problems: string[] = [];
  const bp = closed ? { ...input, legs: closingTurns(input.legs) } : input, legs = bp.legs;
  const starts: number[] = [];
  let total = 0;
  for (const leg of legs) { starts.push(total); total += leg.m; }
  const n = Math.round(total / SAMPLE_M), ds = total / n;
  // 2. Grade, eased between legs; hairpin bends flatter, their ramps steeper to keep the leg's climb.
  const raw = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const s = (k + .5) * ds, { i, u } = legAt(legs, starts, s), g = legs[i].grade ?? 0;
    let grade = Array.isArray(g) ? g[0] + (g[1] - g[0]) * u : g;
    const pins = hairpinArcs(legs[i]);
    if (pins.centres.length) {
      const along = s - starts[i], inBend = pins.centres.some(c => Math.abs(along - c) <= pins.arc / 2);
      const bendShare = pins.centres.length * pins.arc / legs[i].m;
      grade = inBend ? grade * HAIRPIN_FLAT : grade * (1 - HAIRPIN_FLAT * bendShare) / (1 - bendShare);
    }
    raw[k] = grade / 100;
  }
  const grade = smoothGrade(raw, EASE_M / ds, closed);
  // A loop ends where it began: the height its climbs and descents leave over is taken up by
  // whichever goes the other way (descents a little steeper when it ended high).
  let heightScale = 1;
  if (closed) {
    const left = Array.from(grade).reduce((a, g) => a + g * ds, 0), down = left > 0;
    const part = Array.from(grade).reduce((a, g) => a + (down ? Math.max(0, -g) : Math.max(0, g)) * ds, 0);
    if (Math.abs(left) > .5 && part <= 0) problems.push(`The loop ends ${Math.abs(left).toFixed(0)} m ${down ? "above" : "below"} its start, with no ${down ? "descent" : "climb"} to take it up.`);
    else if (part > 0) {
      heightScale = (part + Math.abs(left)) / part;
      if (heightScale > 1.33) problems.push(`Ending where it began steepens every ${down ? "descent" : "climb"} by ${Math.round((heightScale - 1) * 100)} %: balance the climbs and descents.`);
      for (let k = 0; k < n; k++) if (down ? grade[k] < 0 : grade[k] > 0) grade[k] *= heightScale;
    }
  }
  // 3. Heading: curvature per sample.
  const kappa = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const s = (k + .5) * ds, { i, u } = legAt(legs, starts, s), leg = legs[i];
    if (leg.turn) kappa[k] += leg.turn * RAD * 2 * Math.sin(Math.PI * u) ** 2 / leg.m;
    if (leg.wander) {
      // The heading wanders as A·sin(2πwu)·sin²(πu): no net turn, and no kink where the leg meets
      // its neighbours (the wander and its rate are zero at both ends).
      const waves = Math.max(1, Math.round(leg.m / 900)), A = leg.wander * RAD;
      kappa[k] += A / leg.m * (2 * Math.PI * waves * Math.cos(2 * Math.PI * waves * u) * Math.sin(Math.PI * u) ** 2 + Math.sin(2 * Math.PI * waves * u) * Math.PI * Math.sin(2 * Math.PI * u));
    }
    const pins = hairpinArcs(leg);
    if (pins.centres.length) {
      const along = s - starts[i];
      pins.centres.forEach((c, j) => {
        const v = (along - c) / pins.arc + .5;
        if (v >= 0 && v <= 1) kappa[k] += pins.turns[j] * 2 * Math.sin(Math.PI * v) ** 2 / pins.arc;
      });
    }
  }
  // Positions and heights at sample edges (n + 1 points).
  const xs = [0], zs = [0], ys = [0];
  let heading = 0;
  for (let k = 0; k < n; k++) {
    const mid = heading + kappa[k] * ds / 2, flat = ds * Math.cos(Math.atan(grade[k]));
    xs.push(xs[k] + Math.cos(mid) * flat); zs.push(zs[k] - Math.sin(mid) * flat); ys.push(ys[k] + grade[k] * flat);
    heading += kappa[k] * ds;
  }
  // 4. A loop closes with a road home: a smooth curve from where the legs end back to the start,
  // leaving and arriving on their headings (the height balanced above, it is about level).
  let home = 0, homeGrade = 0;
  if (closed) {
    const ex = xs[n], ez = zs[n], gap = Math.hypot(ex, ez), t0 = [Math.cos(heading), -Math.sin(heading)], t1 = [1, 0];
    const hermite = (t: number, tangent: number) => {
      // The curve ends at the start (0, 0): its h01 term is zero.
      const h00 = 2 * t ** 3 - 3 * t ** 2 + 1, h10 = t ** 3 - 2 * t ** 2 + t, h11 = t ** 3 - t ** 2;
      return [h00 * ex + h10 * tangent * t0[0] + h11 * tangent * t1[0], h00 * ez + h10 * tangent * t0[1] + h11 * tangent * t1[1]];
    };
    const tangent = gap, fine = 400, pts: number[][] = [];
    for (let j = 0; j <= fine; j++) pts.push(hermite(j / fine, tangent));
    const along = [0];
    for (let j = 1; j <= fine; j++) along.push(along[j - 1] + Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1]));
    home = along[fine];
    const steps = Math.max(2, Math.round(home / ds)), drop = -ys[n];
    homeGrade = drop / home;
    for (let j = 1; j <= steps; j++) {
      const want = home * j / steps;
      let a = 1; while (a < fine && along[a] < want) a++;
      const f = (want - along[a - 1]) / Math.max(1e-9, along[a] - along[a - 1]);
      xs.push(pts[a - 1][0] + (pts[a][0] - pts[a - 1][0]) * f); zs.push(pts[a - 1][1] + (pts[a][1] - pts[a - 1][1]) * f);
      const u = j / steps; ys.push(ys[n] + drop * (u * u * (3 - 2 * u)));
    }
    xs.pop(); zs.pop(); ys.pop(); // the start itself, as the first point
    // The road home ends on the start line: none of it ahead of it, and no corner sharper than a road's.
    const ahead = Math.max(...pts.slice(0, -1).map(p => p[0]));
    if (ahead > 1) problems.push(`The road home runs ${Math.round(ahead)} m past the start line before coming back to it.`);
    let tightest = Infinity;
    for (let j = 1; j < fine; j++) {
      const ax = pts[j][0] - pts[j - 1][0], az = pts[j][1] - pts[j - 1][1], bx = pts[j + 1][0] - pts[j][0], bz = pts[j + 1][1] - pts[j][1];
      const turn = Math.abs(Math.atan2(ax * bz - az * bx, ax * bx + az * bz)), len = (Math.hypot(ax, az) + Math.hypot(bx, bz)) / 2;
      if (turn > 1e-6) tightest = Math.min(tightest, len / turn);
    }
    if (tightest < HOME_MIN_RADIUS) problems.push(`The road home turns as tight as ${Math.round(tightest)} m.`);
    if (Math.abs(homeGrade) > .06) problems.push(`The road home climbs or drops ${(homeGrade * 100).toFixed(1)} % over ${Math.round(home)} m: balance the climbs and descents.`);
    if (home > total * .35) problems.push(`The road home is ${Math.round(home)} m, ${Math.round(home / (total + home) * 100)} % of the loop: bring the last leg back toward the start.`);
  }
  const N = xs.length - 1;
  const x = Float64Array.from(xs), z = Float64Array.from(zs), y = Float64Array.from(ys);
  // 5. The road never crosses or crowds itself.
  problems.push(...crowding(x, z, closed ? N : n, ds, closed));
  // Control points every 10 m (two samples); a loop's last point is its first.
  const step = 2, count = closed ? Math.floor((N + 1) / step) : Math.floor(n / step) + 1;
  const controlPoints = Array.from({ length: count }, (_, j) => {
    const k = Math.min(N, j * step);
    return { x: round3(x[k]), y: round3(y[k]), z: round3(z[k]) };
  });
  const curve = createRouteCurve(controlPoints, closed), length = curve.getLength(), stations = curveStations(curve, count, closed);
  const stationAt = (s: number) => { const j = Math.min(count - 1, Math.round(s / (ds * step))); return stations[j] + (s - j * ds * step); };
  const segments: TrackSegment[] = [];
  legs.forEach((leg, i) => {
    if (!leg.segment) return;
    const { last, ...segment } = leg.segment;
    segments.push({ ...segment, startS: Math.round(stationAt(starts[i] + Math.max(0, leg.m - (last ?? leg.m)))), endS: Math.round(stationAt(starts[i] + leg.m)) });
  });
  // The road's last metres (a loop's road home in them), its end on the line: a station a loop
  // reaches before it comes round to 0.
  if (bp.finish) segments.push({ id: bp.finish.id, name: bp.finish.name, kind: "sprint", startS: Math.round(length - bp.finish.m), endS: Math.floor(length) });
  segments.sort((a, b) => a.startS - b.startS);
  // Set pieces where their legs place them; hairpins where each begins (their countdown is painted).
  const pieces: SetPiece[] = legs.flatMap((leg, i) => (leg.pieces ?? []).map(p => ({ kind: p.kind, s: Math.round(stationAt(starts[i] + leg.m * Math.min(1, Math.max(0, p.at ?? .5)))), side: p.side ?? 0, off: p.side ? p.off ?? 40 : 0, ...(p.side && p.ahead ? { ahead: p.ahead } : {}) })));
  const hairpins = legs.flatMap((leg, i) => { const pins = hairpinArcs(leg); return pins.centres.map(c => Math.round(stationAt(starts[i] + c - pins.arc / 2))); });
  const zones: ZoneMark[] = legs.flatMap((leg, i) => leg.zone ? [{ s: Math.round(stationAt(starts[i] + leg.m * Math.min(1, Math.max(0, leg.zoneAt ?? 0)))), zone: leg.zone }] : []);
  const meta: MapMeta = { name: bp.name, description: bp.description, seed: bp.seed, biome: bp.biome, weather: bp.weather, world: bp.world, segments, profile: "authored", ...(bp.modes ? { modes: bp.modes } : {}), ...(pieces.length ? { pieces } : {}), ...(hairpins.length ? { hairpins } : {}), ...(zones.length ? { zones } : {}) };
  const legReport = legs.map((leg, i) => {
    const a = Math.round(starts[i] / ds), b = Math.round((starts[i] + leg.m) / ds);
    return { start: Math.round(starts[i]), m: leg.m, grade: Math.round((y[b] - y[a]) / leg.m * 1000) / 10 };
  });
  return {
    map: { closed, length, controlPoints, meta },
    report: { lengthM: Math.round(length), homeM: Math.round(home), homeGrade: Math.round(homeGrade * 1000) / 10, heightScale: Math.round(heightScale * 100) / 100, legs: legReport, problems },
  };
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** A compiled route as its maps/<id>.json is written: its meta, then (a start-to-finish route says
 *  so) its points. */
export function mapFileText(map: MapData): string {
  return JSON.stringify({ meta: map.meta, ...(map.closed === false ? { closed: false } : {}), controlPoints: map.controlPoints }) + "\n";
}

/** A grade profile eased over `sigma` samples (Gaussian), around the loop when closed. */
function smoothGrade(raw: Float64Array, sigma: number, closed: boolean): Float64Array {
  const n = raw.length, r = Math.max(1, Math.ceil(sigma * 3)), out = new Float64Array(n);
  const w = Array.from({ length: 2 * r + 1 }, (_, k) => Math.exp(-((k - r) ** 2) / (2 * sigma * sigma)));
  for (let i = 0; i < n; i++) {
    let sum = 0, weight = 0;
    for (let k = -r; k <= r; k++) {
      let j = i + k;
      if (closed) j = ((j % n) + n) % n; else if (j < 0 || j >= n) continue;
      sum += raw[j] * w[k + r]; weight += w[k + r];
    }
    out[i] = sum / weight;
  }
  return out;
}

/** Places where the road crosses itself or runs within MIN_GAP_M of another part of it (more than
 *  250 m away along the road), as sentences; none when it's clear. */
function crowding(x: Float64Array, z: Float64Array, n: number, ds: number, closed: boolean): string[] {
  const out: string[] = [], cell = MIN_GAP_M, grid = new Map<string, number[]>();
  const key = (a: number, b: number) => `${Math.floor(a / cell)},${Math.floor(b / cell)}`;
  for (let k = 0; k <= n; k++) { const kk = key(x[k], z[k]); (grid.get(kk) ?? grid.set(kk, []).get(kk)!).push(k); }
  let worst = Infinity, at = -1;
  for (let k = 0; k <= n; k += 2) {
    const cx = Math.floor(x[k] / cell), cz = Math.floor(z[k] / cell);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const j of grid.get(`${cx + a},${cz + b}`) ?? []) {
      let apart = Math.abs(j - k) * ds;
      if (closed) apart = Math.min(apart, n * ds - apart);
      if (apart < 250) continue;
      const d = Math.hypot(x[j] - x[k], z[j] - z[k]);
      if (d < worst) { worst = d; at = k; }
    }
  }
  if (worst < MIN_GAP_M) out.push(`The road comes within ${worst.toFixed(0)} m of itself ${(at * ds / 1000).toFixed(2)} km in.`);
  return out;
}
