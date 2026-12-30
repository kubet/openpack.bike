import { expect, test } from "bun:test";
import { chartMetrics, rideHero } from "./ridePage";

// The chart offers what the ride has, Power first: a trainer ride all four; a keyboard ride (no
// measured power, its seconds null) no Power; a field with no value anywhere, not offered.
test("the chart offers the metrics the ride has, Power first", () => {
  expect(chartMetrics({ v: [9, 10], c: [88, 90], hr: [140, null], p: [null, 250] })).toEqual(["p", "hr", "c", "v"]);
  expect(chartMetrics({ p: [null, null], hr: [], v: [8, 9] })).toEqual(["v"]);
  expect(chartMetrics({ p: [undefined, NaN], c: [80], v: [null] })).toEqual(["c"]);
  expect(chartMetrics({})).toEqual([]);
});

// The four on top: distance, time, climb, and average power; a ride with no measured power has its
// average speed there instead (not 0 W), and More numbers then has no second speed.
test("the hero's fourth number: average power, else average speed", () => {
  const ride = { distanceM: 10_791, time: "20:00", climbM: 60.4, avgSpeedMs: 9 };
  const power = rideHero({ ...ride, avgPowerW: 187.5 }, "metric");
  expect(power.hero).toEqual([
    { label: "Distance", value: "10.8", unit: "km" }, { label: "Time", value: "20:00" },
    { label: "Climb", value: "60", unit: "m" }, { label: "Avg power", value: "188", unit: "W" },
  ]);
  expect(power.more).toEqual([{ label: "Avg speed", value: "32.4", unit: "km/h" }]);
  const keyboard = rideHero({ ...ride, avgPowerW: null }, "imperial");
  expect(keyboard.hero.map(t => t.label)).toEqual(["Distance", "Time", "Climb", "Avg speed"]);
  expect(keyboard.hero[3]).toEqual({ label: "Avg speed", value: "20.1", unit: "mph" });
  expect(keyboard.more).toEqual([]);
  // A ride with no time to divide by: no speed made up.
  expect(rideHero({ ...ride, avgPowerW: null, avgSpeedMs: null }, "metric").hero[3]).toEqual({ label: "Avg speed", value: "—", unit: "km/h" });
});
