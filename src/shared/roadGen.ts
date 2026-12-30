// Procedural cycling-road generator — gradient-bounded.
//
// Produces a closed loop in the XZ plane with elevation along Y, derived
// purely from a seed + a few aesthetic parameters. Same seed → same road,
// no on-disk caching needed for variations.
//
// Method (the iq998 way):
//
//   1. XZ shape: a radial Fourier series.
//        r(θ) = r0 · ( 1 + Σ aᵢ · sin(kᵢ · θ + φᵢ) )
//      Integer k modes ⇒ the loop closes exactly at θ = 2π. Radial
//      value clamped to 0.55·r0 so it cannot fold inside-out.
//
//   2. Compute horizontal arclength prefix sums along the XZ curve.
//      The Y profile lives in S-space (metres along the path), NOT in
//      θ-space. This is the difference between a real-world road and
//      a generator that produces 60% walls — when the loop pinches
//      inward, θ-spacing maps to tiny horizontal distance, so any θ-
//      based Y change becomes a vertical wall. S-spacing is intrinsic
//      to "metres of road"; gradient is meaningful.
//
//   3. Y elevation: a Fourier series in s/L with amplitudes bounded by
//      a hard MAX_GRADE constraint:
//
//        For one harmonic y(s) = b · sin(k · s/L · 2π + ψ):
//          dy/ds = b · k · (2π/L) · cos(...)
//          max |dy/ds| = b · k · (2π/L)
//
//        For a sum of K harmonics with random phase, worst-case sum is
//        Σ bᵢ · kᵢ · (2π/L). We split the gradient budget evenly:
//
//          bᵢ ≤ (MAX_GRADE · hilliness) · L / (2π · kᵢ · K)
//
//        which guarantees max instantaneous gradient ≤ MAX_GRADE·hilliness.
//
//   4. Per-world ROAD_PROFILES set sensible (hilliness, twistiness,
//      length, heightRange) so a `seed` alone gives a stage-appropriate
//      route — alpine climbs hard, fjord stays low, desert is flat.
//
//   5. Auto-segments: walk the elevation array, longest monotone climb
//     and descent get auto-tagged as KOM/descent (≥ 15 m to qualify).
//
// Output is plain ControlPoints + Segments — drop into MapData. No
// engine deps; works in Node, the browser, the server.

import type { TrackControlPoint, TrackSegment } from "./mapFormat";

export type RoadTopology = "loop" | "figure8";

/**
 * Hard cap on instantaneous gradient. 12% is at the upper end of
 * realistic paved road — the steepest sections of a Pyrenean climb.
 * MAX_GRADE × hilliness gives the per-world cap.
 */
export const MAX_GRADE = 0.12;
/**
 * If any local gradient between CPs sneaks above this (numerical edge
 * case from the spline / discretisation), the post-hoc safety net
 * rescales Y to bring it back. 18% is "Mortirolo wall" tier — anything
 * past this is unrideable for a normal cyclist.
 */
const SAFETY_GRADE = 0.18;

export interface RoadProfile {
  /** Approx loop perimeter in metres. */
  targetLengthM: number;
  /** Number of CPs (auto: ~80m per CP if absent). */
  cps?: number;
  /** Loop topology. */
  topology: RoadTopology;
  /** XZ distortion amount, 0=perfect circle, 1=very twisty. */
  twistiness: number;
  /**
   * Elevation profile amplitude as a fraction of the gradient budget.
   * 0 = flat, 1 = MAX_GRADE-bounded peaks. So:
   *   hilliness = 0.20 → max grade ~2.4%   (TT terrain)
   *   hilliness = 0.50 → max grade ~6%     (rolling)
   *   hilliness = 0.85 → max grade ~10.2%  (mountain)
   *   hilliness = 1.00 → max grade ~12%    (extreme alpine)
   */
  hilliness: number;
  /**
   * Where the road's Y centre sits in world metres. The actual range
   * is determined by the gradient budget — the road climbs and falls
   * around this centre by a bounded amplitude.
   */
  heightRange: [number, number];
  /** Number of XZ Fourier harmonics. 4 is a good default. */
  xzHarmonics?: number;
  /** Number of Y Fourier harmonics. 4 is a good default. */
  yHarmonics?: number;
  /** Optional aspect ratio (z/x stretch). 1=round, 0.6=oval, 1.4=tall. */
  aspect?: number;
}

export interface ProceduralRoadResult {
  controlPoints: TrackControlPoint[];
  segments: TrackSegment[];
  estimatedLength: number;
  /** Realised peak instantaneous gradient (informational). */
  maxGradient: number;
}

// ---- per-world default profiles --------------------------------------
//
// Lengths are REAL cycling distances. A weekend club ride is 60-100 km;
// a Tour de France stage is 150-220 km. Procedural is the entire point —
// hand-authoring 100 km of switchbacks is insane.
//
// Y swing: at long L the gradient-bounded amplitude budget grows linearly.
// A 100 km alpine route with 10% peak grade naturally produces ~1200 m of
// vertical relief — exactly what you'd expect on a Pyrenean stage.
// `heightRange` is now ONLY the centre-of-mass altitude; the actual
// peaks/valleys can swing far outside it (and they should, on a Tour
// stage that crosses a pass).

export const ROAD_PROFILES: Record<string, RoadProfile> = {
  alpine: {
    targetLengthM: 80_000, topology: "loop",
    twistiness: 0.55, hilliness: 0.85,             // ~10% peak grade
    heightRange: [200, 800], aspect: 0.8,
  },
  fjord: {
    targetLengthM: 50_000, topology: "loop",
    twistiness: 0.45, hilliness: 0.25,             // ~3% peak grade
    heightRange: [10, 60],  aspect: 0.6,
  },
  desert: {
    targetLengthM: 100_000, topology: "loop",
    twistiness: 0.30, hilliness: 0.18,             // ~2.2% peak (TT-style)
    heightRange: [30, 80],  aspect: 0.7,
  },
  sunset_dunes: {
    targetLengthM: 70_000, topology: "loop",
    twistiness: 0.50, hilliness: 0.70,             // ~8.4% peak grade
    heightRange: [50, 350], aspect: 1.0,
  },
  volcanic: {
    targetLengthM: 60_000, topology: "loop",
    twistiness: 0.40, hilliness: 0.55,             // ~6.6% peak grade
    heightRange: [200, 600], aspect: 1.0,
  },
};

/** Hard cap on total CPs — a 200km route at 250m/CP is 800, capped here. */
export const MAX_CPS = 600;
/** Target spacing between CPs in metres along the loop. */
export const TARGET_CP_SPACING_M = 250;

// ---- PRNG ------------------------------------------------------------
function mulberry32(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- generator -------------------------------------------------------

export interface GenerateRoadOptions {
  seed: number;
  /** Either a name from ROAD_PROFILES, or pass `profile` directly. */
  world?: string;
  /** Override profile fields explicitly. */
  profile?: Partial<RoadProfile>;
}

interface Harmonic { k: number; a: number; phi: number; }

export function generateRoad(opts: GenerateRoadOptions): ProceduralRoadResult {
  const base: RoadProfile = opts.world && ROAD_PROFILES[opts.world]
    ? ROAD_PROFILES[opts.world]
    : ROAD_PROFILES.alpine;
  const p: RoadProfile = { ...base, ...opts.profile } as RoadProfile;

  const rand = mulberry32(opts.seed);
  // CP count: target ~250m per CP, clamped to [40, MAX_CPS].
  // Long routes need fewer CPs per metre — the spline interpolates
  // between them smoothly, and a 100 km loop with 1250 CPs is JSON
  // bloat for no visual gain.
  const N = p.cps ?? Math.max(40, Math.min(MAX_CPS, Math.round(p.targetLengthM / TARGET_CP_SPACING_M)));
  const r0 = p.targetLengthM / (2 * Math.PI);
  const aspect = p.aspect ?? 1.0;
  const Kxz  = p.xzHarmonics ?? 4;
  const Khy  = p.yHarmonics  ?? 4;

  // ---- step 1: XZ harmonics -------------------------------------
  const xzHarms: Harmonic[] = [];
  const xzCandidates = [2, 3, 4, 5, 6, 7];
  for (let i = 0; i < Kxz; i++) {
    const k = xzCandidates[i % xzCandidates.length];
    const amp = p.twistiness * (0.4 + rand() * 0.6) / Math.sqrt(k);
    xzHarms.push({ k, a: amp, phi: rand() * Math.PI * 2 });
  }

  // ---- step 2: build XZ + horizontal arclength prefix -----------
  const xz: { x: number; z: number }[] = new Array(N);
  for (let i = 0; i < N; i++) {
    const t = (i / N) * Math.PI * 2;
    if (p.topology === "figure8") {
      let mod = 1.0;
      for (const h of xzHarms) mod += 0.18 * h.a * Math.sin(h.k * t + h.phi);
      xz[i] = {
        x: Math.cos(t) * r0 * mod,
        z: Math.sin(2 * t) * r0 * 0.7 * aspect * mod,
      };
    } else {
      let r = 1.0;
      for (const h of xzHarms) r += h.a * Math.sin(h.k * t + h.phi);
      r = Math.max(0.55, r);
      xz[i] = { x: Math.cos(t) * r * r0, z: Math.sin(t) * r * r0 * aspect };
    }
  }
  // Horizontal arclength prefix sums (metres along road, projected).
  const arc: number[] = new Array(N + 1);
  arc[0] = 0;
  for (let i = 0; i < N; i++) {
    const a = xz[i], b = xz[(i + 1) % N];
    arc[i + 1] = arc[i] + Math.hypot(a.x - b.x, a.z - b.z);
  }
  const L = arc[N];

  // ---- step 3: gradient-bounded Y harmonics ---------------------
  // Per-harmonic budget: bᵢ · kᵢ · (2π/L) ≤ MAX_GRADE · hilliness / Khy.
  // Worst-case constructive sum = MAX_GRADE · hilliness.
  const yCandidates = [1, 2, 3, 5];     // mostly low frequencies — long climbs
  const yHarms: Harmonic[] = [];
  for (let i = 0; i < Khy; i++) {
    const k = yCandidates[i % yCandidates.length];
    const budget = (MAX_GRADE * p.hilliness * L) / (2 * Math.PI * k * Khy);
    // 60-100% of budget, randomised per seed.
    const amp = budget * (0.6 + rand() * 0.4);
    yHarms.push({ k, a: amp, phi: rand() * Math.PI * 2 });
  }

  // ---- step 4: sample Y at each CP using its arclength ----------
  //
  // First sample the harmonic profile, then offset so the route's
  // LOWEST point sits at heightRange[0]. This way the route's centre
  // floats up into the world's heights rather than always being
  // anchored at the (heightRange[0]+heightRange[1])/2 midpoint, which
  // for a long route would put the loop's valley well below sea level.
  const yRaw: number[] = new Array(N);
  let yMin = Infinity;
  for (let i = 0; i < N; i++) {
    const s = arc[i];
    const u = s / L;
    let y = 0;
    for (const h of yHarms) y += h.a * Math.sin(h.k * u * Math.PI * 2 + h.phi);
    yRaw[i] = y;
    if (y < yMin) yMin = y;
  }
  // Shift so the minimum lands at heightRange[0] (the world's "valley
  // floor" altitude for that biome).
  const yOffset = p.heightRange[0] - yMin;
  const cps: TrackControlPoint[] = new Array(N);
  for (let i = 0; i < N; i++) {
    cps[i] = { x: xz[i].x, y: yRaw[i] + yOffset, z: xz[i].z };
  }

  // ---- step 5: realised gradient + safety-net rescale -----------
  let maxGradient = 0;
  for (let i = 0; i < N; i++) {
    const a = cps[i], b = cps[(i + 1) % N];
    const dh = b.y - a.y;
    const ds = Math.hypot(b.x - a.x, b.z - a.z);
    if (ds < 1e-3) continue;
    maxGradient = Math.max(maxGradient, Math.abs(dh / ds));
  }
  if (maxGradient > SAFETY_GRADE) {
    // Rescale the harmonic part around heightRange[0] (the floor), not
    // a synthetic centre. This preserves the "valley floor sits at
    // heightRange[0]" anchor.
    const floor = p.heightRange[0];
    const scale = MAX_GRADE / maxGradient;
    for (let i = 0; i < N; i++) {
      cps[i].y = floor + (cps[i].y - floor) * scale;
    }
    maxGradient = 0;
    for (let i = 0; i < N; i++) {
      const a = cps[i], b = cps[(i + 1) % N];
      const dh = b.y - a.y;
      const ds = Math.hypot(b.x - a.x, b.z - a.z);
      if (ds < 1e-3) continue;
      maxGradient = Math.max(maxGradient, Math.abs(dh / ds));
    }
  }

  // ---- step 6: auto-segments ------------------------------------
  const segments = autoSegments(cps, arc);

  return { controlPoints: cps, segments, estimatedLength: L, maxGradient };
}

// ---- auto-segment detection ------------------------------------------

interface MonoRun { fromIdx: number; toIdx: number; deltaY: number; startS: number; endS: number; }

function longestMonotoneRun(cps: TrackControlPoint[], arc: number[], dir: 1 | -1): MonoRun {
  const N = cps.length;
  let best: MonoRun = { fromIdx: 0, toIdx: 0, deltaY: 0, startS: 0, endS: 0 };
  let runStart = 0;
  for (let i = 1; i <= N; i++) {
    const cur  = cps[i % N].y;
    const prev = cps[(i - 1) % N].y;
    const moving = (cur - prev) * dir > 0;
    if (!moving) {
      const fromIdx = runStart, toIdx = i - 1;
      const dY = cps[toIdx % N].y - cps[fromIdx % N].y;
      if ((dY * dir) > (best.deltaY * dir)) {
        best = { fromIdx, toIdx, deltaY: dY, startS: arc[fromIdx], endS: arc[toIdx] };
      }
      runStart = i - 1;
    }
  }
  return best;
}

function autoSegments(cps: TrackControlPoint[], arc: number[]): TrackSegment[] {
  const segs: TrackSegment[] = [];
  const climb   = longestMonotoneRun(cps, arc, +1);
  const descent = longestMonotoneRun(cps, arc, -1);
  if (climb.deltaY >= 15) {
    segs.push({
      id: "kom",
      name: `Climb (+${Math.round(climb.deltaY)} m)`,
      startS: climb.startS,
      endS: climb.endS,
      kind: "kom",
    });
  }
  if (-descent.deltaY >= 15) {
    segs.push({
      id: "descent",
      name: `Descent (${Math.round(descent.deltaY)} m)`,
      startS: descent.startS,
      endS: descent.endS,
      kind: "descent",
    });
  }
  return segs;
}
