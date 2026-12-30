import { expect, test } from "bun:test";
import { J_PER_KCAL, metabolicWattsFromHeartRate, metabolicWattsFromPower } from "./calories";

const hourKcal = (watts: number) => watts * 3600 / J_PER_KCAL;
test("from power: efficiency rises with the work rate, as the studies find (about 19% at 150 W, 21% at 250 W)", () => {
  const ge = (p: number) => p / metabolicWattsFromPower(p, 75);
  expect(ge(150)).toBeGreaterThan(.185); expect(ge(150)).toBeLessThan(.2);
  expect(ge(250)).toBeGreaterThan(.205); expect(ge(250)).toBeLessThan(.215);
  // An hour at 200 W (720 kJ of work) for a 75 kg rider: about 846 kcal, not the flat rule's 720.
  expect(Math.round(hourKcal(metabolicWattsFromPower(200, 75)))).toBe(846);
  // Coasting: resting, about 1 kcal per kg an hour.
  expect(Math.round(hourKcal(metabolicWattsFromPower(0, 75)))).toBe(75);
});
test("from heart rate (Keytel 2005): the published equations, never below rest", () => {
  // A 35-year-old 75 kg man at 140 bpm: −55.0969 + 88.326 + 14.91 + 7.0595 = 55.2 kJ/min, 792 kcal an hour.
  expect(Math.round(hourKcal(metabolicWattsFromHeartRate(140, 75, 35, "male")))).toBe(792);
  // A 35-year-old 60 kg woman at 140 bpm: −20.4022 + 62.608 − 7.578 + 2.59 = 37.2 kJ/min, 534 kcal an hour.
  expect(Math.round(hourKcal(metabolicWattsFromHeartRate(140, 60, 35, "female")))).toBe(534);
  expect(metabolicWattsFromHeartRate(40, 70, 30, "male")).toBeCloseTo(1.16 * 70, 5);
});
