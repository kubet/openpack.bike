// Metric or imperial, for everything a rider reads: speed, distance, climbing, weight. The ride's
// numbers stay metric underneath (physics, files, the server); only what is shown changes. Chosen
// in Rider & bike (and by picking lb at the first-ride setup); the US starts on imperial.
import { create } from "zustand";

export type Units = "metric" | "imperial";
export const UNITS_KEY = "op:units";
export const M_PER_MI = 1609.344, FT_PER_M = 3.280839895, LB_PER_KG = 2.20462262, MPH_PER_MPS = 2.2369362921;

export const isUnits = (v: unknown): v is Units => v === "metric" || v === "imperial";
function initial(): Units {
  try { const v = localStorage.getItem(UNITS_KEY); if (isUnits(v)) return v; } catch { /* storage blocked */ }
  return typeof navigator !== "undefined" && /^en-US$/i.test(navigator.language) ? "imperial" : "metric";
}
export const useUnits = create<{ units: Units; setUnits(units: Units): void }>(set => ({
  units: initial(),
  setUnits: units => { try { localStorage.setItem(UNITS_KEY, units); } catch { /* kept for this visit */ } set({ units }); },
}));

/** Metres as km or mi. */
export const distance = (m: number, u: Units) => u === "imperial" ? m / M_PER_MI : m / 1000;
export const distanceUnit = (u: Units) => u === "imperial" ? "mi" : "km";
/** m/s as km/h or mph. */
export const speed = (mps: number, u: Units) => u === "imperial" ? mps * MPH_PER_MPS : mps * 3.6;
export const speedUnit = (u: Units) => u === "imperial" ? "mph" : "km/h";
/** Metres climbed as m or ft. */
export const climb = (m: number, u: Units) => u === "imperial" ? m * FT_PER_M : m;
export const climbUnit = (u: Units) => u === "imperial" ? "ft" : "m";
/** kg as kg or lb. */
export const weight = (kg: number, u: Units) => u === "imperial" ? kg * LB_PER_KG : kg;
/** "71 kg" / "157 lb" (to the half kilo, the whole pound). */
/** A weight typed in the rider's units, as kg to the tenth; the whole pound already shown for `kg`
 *  keeps it (70.0 kg shows as 154 lb, and 154 typed again read 69.9: a weight change). */
export const typedWeight = (value: number, u: Units, kg: number) => u !== "imperial" ? value : value === Math.round(kg * LB_PER_KG) ? kg : Math.round(value / LB_PER_KG * 10) / 10;
export const fmtWeight = (kg: number, u: Units) => u === "imperial" ? `${Math.round(kg * LB_PER_KG)} lb` : `${Math.round(kg * 10) / 10} kg`;

/** A race's distance: whole when it is whole in the rider's units ("3 mi", "5 km"), else to a tenth. */
export const fmtRaceDistance = (m: number, u: Units) => { const v = distance(m, u); return `${Math.abs(v - Math.round(v)) < .05 ? Math.round(v) : v.toFixed(1)} ${distanceUnit(u)}`; };
/** "12.34 km" / "7.67 mi". */
export const fmtDistance = (m: number, u: Units, digits = 2) => `${distance(m, u).toFixed(digits)} ${distanceUnit(u)}`;
/** "412 m" / "1352 ft". */
export const fmtClimb = (m: number, u: Units) => `${Math.round(climb(m, u))} ${climbUnit(u)}`;
/** A short length (a gap to a wheel): metres, or feet. */
export const fmtShort = (m: number, u: Units) => `${Math.round(climb(m, u))} ${climbUnit(u)}`;
/** "32.4 km/h" / "20.1 mph". */
export const fmtSpeed = (mps: number, u: Units, digits = 1) => `${speed(mps, u).toFixed(digits)} ${speedUnit(u)}`;
/** A gap on the road: short in m or ft (to 10), longer in km or mi. */
export function fmtGap(m: number, u: Units): string {
  if (u === "imperial") return m < 0.2 * M_PER_MI ? `${Math.round(m * FT_PER_M / 10) * 10} ft` : `${(m / M_PER_MI).toFixed(1)} mi`;
  // (From 995 m: it would read "1000 m".)
  return m < 995 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
}
/** A distance ahead (a climb in, to its top), at least 10 m: rounded in the rider's unit only (rounded
 *  to 10 m first, 105 m read 360 ft, not 340). */
export const fmtAhead = (m: number, u: Units) => fmtGap(Math.max(10, m), u);
/** A gap to a rider, signed, or "wheel" when it rounds to nothing (not "+0 m"). */
export function fmtRiderGap(m: number, u: Units): string {
  const text = fmtGap(Math.abs(m), u);
  return Math.abs(m) < 3 || /^0 /.test(text) ? "wheel" : `${m > 0 ? "+" : "−"}${text}`;
}
