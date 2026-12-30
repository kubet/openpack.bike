// The bike everyone rides: one road bike, the same for every rider, so a ride is decided by the
// legs. (Bike tiers that were lighter and slipperier for some riders than others made every race
// and group ride unfair.) What differs between riders' bikes is paint: bikeAppearance.ts.
//
// Physics, real-world numbers:
//   • bikeKg: the bike alone. What moves is the rider's own weight plus the bike (systemMass), so
//     climbs follow the rider's real watts per kilo. A good aluminium or entry carbon road bike.
//   • dragCoef: dragCoef × FRONTAL_AREA ≈ 0.32 m² is the drag area of a 75 kg rider on the hoods
//     (upright ≈ 0.40, drops ≈ 0.28, time-trial bars ≈ 0.22); each rider's own scales with their
//     weight (riderCdA).
// At a steady 225 W on the flat a 75 kg rider does about 35.4 km/h (Zwift: 225 W, 75 kg ≈ 35.8).

import { FRONTAL_AREA } from "./ridePhysics";

export interface BikeStats {
  /** The bike's own weight (kg). */
  bikeKg: number;
  dragCoef: number;
}

export const BIKE: BikeStats = { bikeKg: 8, dragCoef: 0.72 };

/** A rider's weight as rooms accept it (kg): the default for anyone who hasn't set one, and the range. */
export const DEFAULT_RIDER_KG = 75, MIN_RIDER_KG = 30, MAX_RIDER_KG = 200;
export function riderKg(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(MIN_RIDER_KG, Math.min(MAX_RIDER_KG, value)) : DEFAULT_RIDER_KG;
}
/** Everything the rider moves: themselves and the bike (kg). */
export function systemMass(weightKg: number): number { return weightKg + BIKE.bikeKg; }

/** Frontal area of a road cyclist on the hoods (m²): the body's from its mass (Heil 2001: 0.00433 ·
 *  STA^0.172 · TA^0.0965 · M^0.762, seat-tube angle 74°, trunk 35° from horizontal) and the bike's
 *  0.12 (Heil 2002). */
const frontalArea = (kg: number) => 0.00433 * Math.pow(74, 0.172) * Math.pow(35, 0.0965) * Math.pow(Math.max(MIN_RIDER_KG, Math.min(MAX_RIDER_KG, kg)), 0.762) + 0.12;
/** A rider's drag area (CdA, m²): the bike's ≈ 0.32 for a 75 kg rider on the hoods, scaled with the
 *  frontal area their body mass gives: 50 kg ≈ 0.26, 60 ≈ 0.29, 95 ≈ 0.37, 110 ≈ 0.40. A heavier
 *  rider pushes more air, as on the road (Zwift too sizes the frontal area from the rider), so on the
 *  flat it is watts per drag area that counts. */
export function riderCdA(weightKg: number): number { return BIKE.dragCoef * FRONTAL_AREA * frontalArea(weightKg) / frontalArea(DEFAULT_RIDER_KG); }

/** Keyboard (and gamepad) riders all ride as one rider: 75 kg with a 220 W threshold, a typical
 *  amateur, whatever weight they entered. Their watts are the game's, not theirs, so their weight
 *  can't be theirs either: with fixed watts, a lighter stated weight would climb faster. The weight
 *  a person enters counts when a trainer or power meter supplies the watts. */
export const KEYBOARD_RIDER_KG = 75, KEYBOARD_THRESHOLD_W = 220;
