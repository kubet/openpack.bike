// A race's pace plan from the rider's power model and the road (the race panel's countdown): ride
// harder up, easier down, by how much the grade asks, as fast as W′ balance allows (never below
// zero, Skiba's model), against the best even pace under the same limit. The plan stays within
// PLAN_LOW..PLAN_HIGH of that even pace: W′ balance alone would send a rider up every climb far
// over threshold and coast the rest, which the model forgives and legs don't (variable pacing's
// measured gains come from swings of this size). Physics are the game's (gravity, rolling, air;
// no draft: a plan for riding alone). Rules, not AI: every number computed.
import { AIR_DENSITY, DRIVETRAIN_EFFICIENCY, GRAVITY, ROLLING_RESISTANCE } from "./ridePhysics";

/** `recovery`: how fast W′ comes back against Skiba's model (1 unless the rider's rides show more). */
export interface PaceModel { cp: number; wPrime: number; pmax: number; recovery?: number }
/** The plan's power stays within these shares of the best even pace. */
export const PLAN_LOW = 0.8, PLAN_HIGH = 1.25;
export interface PacePlan {
  /** The best even pace (W) and its time (s). */
  evenW: number; evenS: number;
  /** The plan: power on the flat, and per unit of grade (W per 1.0 grade: +6 % adds 0.06 × this). */
  flatW: number; perGrade: number; planS: number;
  /** Its power on the course's typical climb and descent (the steepest tenth of each). */
  climbW: number; descentW: number;
}

interface Road { grades: number[]; headwinds: number[]; stepM: number }

function ride(road: Road, massKg: number, cdA: number, m: PaceModel, power: (grade: number) => number, dt: number): { s: number; wMin: number } {
  const total = road.grades.length * road.stepM;
  let v = 0.5, d = 0, t = 0, w = m.wPrime, wMin = w;
  while (d < total && t < 36000) {
    const i = Math.min(road.grades.length - 1, Math.floor(d / road.stepM)), g = road.grades[i], air = v + road.headwinds[i];
    const p = Math.min(m.pmax, Math.max(0, power(g)));
    const f = massKg * GRAVITY * (g + ROLLING_RESISTANCE) / Math.sqrt(1 + g * g) + 0.5 * AIR_DENSITY * cdA * air * Math.abs(air);
    v = Math.max(0.5, v + (p * DRIVETRAIN_EFFICIENCY / Math.max(v, 1) - f) / massKg * dt);
    d += v * dt; t += dt;
    w = p > m.cp ? w - (p - m.cp) * dt : w + (m.wPrime - w) * (1 - Math.exp(-(m.recovery ?? 1) * (m.cp - p) * dt / m.wPrime));
    if (w < wMin) wMin = w;
  }
  return { s: t, wMin };
}

/** The highest base power the shape allows with W′ balance never below zero. */
function fastest(road: Road, massKg: number, cdA: number, m: PaceModel, shape: (base: number, grade: number) => number, dt: number) {
  let lo = m.cp * 0.5, hi = m.pmax;
  for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (ride(road, massKg, cdA, m, g => shape(mid, g), dt).wMin >= 0) lo = mid; else hi = mid; }
  return { base: lo, ...ride(road, massKg, cdA, m, g => shape(lo, g), dt) };
}

/** The plan over the race's road (grades and headwinds every `stepM` m from its start), or null
 *  when the model can't ride it. */
export function pacePlan(grades: number[], headwinds: number[], stepM: number, massKg: number, cdA: number, m: PaceModel): PacePlan | null {
  if (!grades.length || !(m.cp > 0) || !(m.wPrime > 0) || !(m.pmax > m.cp)) return null;
  const road = { grades, headwinds, stepM }, dt = Math.max(0.5, grades.length * stepM / 20000);
  const even = fastest(road, massKg, cdA, m, b => b, dt), lo = even.base * PLAN_LOW, hi = Math.min(m.pmax, even.base * PLAN_HIGH);
  const shaped = (k: number) => (b: number, g: number) => Math.min(hi, Math.max(lo, b + k * g));
  let plan = { ...even, k: 0 };
  for (let k = 200; k <= 3000; k += 200) {
    const r = fastest(road, massKg, cdA, m, shaped(k), dt);
    if (r.s < plan.s) plan = { ...r, k };
  }
  const sorted = [...grades].sort((a, b) => a - b), tenth = Math.max(1, Math.floor(sorted.length / 10));
  const climb = sorted.slice(-tenth).reduce((a, g) => a + g, 0) / tenth, descent = sorted.slice(0, tenth).reduce((a, g) => a + g, 0) / tenth;
  const at = (g: number) => shaped(plan.k)(plan.base, g);
  return { evenW: even.base, evenS: even.s, flatW: at(0), perGrade: plan.k, planS: plan.s, climbW: at(Math.max(0, climb)), descentW: at(Math.min(0, descent)) };
}
