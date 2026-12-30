// Calories a ride burned: an estimate, from what the ride measured.
//
// From power (a power meter or trainer, or a basic trainer's estimate): the body's energy use rises in
// a straight line with the work rate, from a baseline (Ettema & Lorås 2009, "Efficiency in cycling: a
// review": about 91% of the variance in energy expenditure is the work rate). So the body burns
// BASELINE_W_PER_KG × weight plus the power over its delta efficiency: trained cyclists measure
// 18.3–25.6% (Coyle et al. 1992); 24% puts gross efficiency at about 19% at 150 W and 21% at 250 W
// for a 75 kg rider, as those studies find, where "1 kJ is 1 kcal" (a flat 24%) says less for an easy
// ride than it cost. Coasting burns what resting does.
//
// From heart rate, with no power: Keytel et al. 2005 (Journal of Sports Sciences), from heart rate,
// weight, age and sex (r = 0.857 against measured energy use without VO2max; steady exercise at 57–90%
// of maximum heart rate, ages 18–45). Height doesn't enter either: power or heart rate carries it.
//
// Keyboard riding with no heart rate: none. The game's watts aren't the rider's.

export const DELTA_EFFICIENCY = .24;
/** Energy use at the zero-work intercept (the resting body and the legs turning), W per kg. */
export const BASELINE_W_PER_KG = 2;
/** At rest (and coasting): about 1 kcal per kg an hour. */
export const REST_W_PER_KG = 1.16;
export const J_PER_KCAL = 4184;

/** The body's energy use (W) while making `power` W on the pedals. */
export function metabolicWattsFromPower(power: number, weightKg: number): number {
  return power > 0 ? BASELINE_W_PER_KG * weightKg + power / DELTA_EFFICIENCY : REST_W_PER_KG * weightKg;
}

export type Sex = "female" | "male";
/** The body's energy use (W) at a heart rate (Keytel et al. 2005, without VO2max); never below rest. */
export function metabolicWattsFromHeartRate(hr: number, weightKg: number, age: number, sex: Sex): number {
  const kjPerMin = sex === "male" ? -55.0969 + .6309 * hr + .1988 * weightKg + .2017 * age : -20.4022 + .4472 * hr - .1263 * weightKg + .074 * age;
  return Math.max(REST_W_PER_KG * weightKg, kjPerMin * 1000 / 60);
}
