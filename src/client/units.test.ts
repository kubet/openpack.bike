import { expect, test } from "bun:test";
import { fmtAhead, fmtClimb, fmtDistance, fmtGap, fmtRaceDistance, fmtRiderGap, fmtSpeed, fmtWeight, typedWeight, weight } from "./units";

test("metric and imperial read as riders say them", () => {
  expect(fmtDistance(16093.44, "imperial")).toBe("10.00 mi");
  expect(fmtDistance(12345, "metric")).toBe("12.35 km");
  expect(fmtSpeed(10, "metric")).toBe("36.0 km/h");
  expect(fmtSpeed(10, "imperial")).toBe("22.4 mph");
  expect(fmtClimb(100, "imperial")).toBe("328 ft");
  expect(fmtClimb(100, "metric")).toBe("100 m");
  expect(weight(72.5, "imperial")).toBeCloseTo(159.8, 1);
  expect(fmtGap(45, "metric")).toBe("50 m");
  expect(fmtGap(45, "imperial")).toBe("150 ft");
  expect(fmtGap(2400, "imperial")).toBe("1.5 mi");
  expect(fmtGap(2400, "metric")).toBe("2.4 km");
});

// A weight reads as it is kept, to the tenth: "You race at 72.5 kg" said 72.3; a pound entry kept
// unrounded read 72.57477926086054 kg.
test("a weight reads as it is kept", () => {
  expect(fmtWeight(72.3, "metric")).toBe("72.3 kg");
  expect(fmtWeight(72.57477926086054, "metric")).toBe("72.6 kg");
  expect(fmtWeight(72.6, "imperial")).toBe("160 lb");
});

// A race's distance read "Race · 3 mi" in the list and "RACE · 3.1 MI" in its panel; now one way.
test("a race's distance reads one way everywhere", () => {
  expect(fmtRaceDistance(5000, "imperial")).toBe("3.1 mi");
  expect(fmtRaceDistance(Math.round(3 * 1609.344), "imperial")).toBe("3 mi");
  expect(fmtRaceDistance(5000, "metric")).toBe("5 km");
  expect(fmtRaceDistance(1400, "metric")).toBe("1.4 km");
});

// A 70.0 kg rider is shown 154 lb; typing 154 again stored 69.9 kg, a weight change for their rides.
test("the pound already shown, typed again, keeps the weight; another is read to the tenth of a kg", () => {
  expect(typedWeight(154, "imperial", 70)).toBe(70);
  expect(typedWeight(155, "imperial", 70)).toBe(70.3);
  expect(typedWeight(71.5, "metric", 70)).toBe(71.5);
});

test("a distance ahead rounds in the rider's unit, a rider's gap that rounds to nothing is the wheel", () => {
  expect(fmtAhead(105, "imperial")).toBe("340 ft");
  expect(fmtAhead(105, "metric")).toBe("110 m");
  expect(fmtAhead(3, "metric")).toBe("10 m");
  expect(fmtAhead(1049, "metric")).toBe("1.0 km");
  expect(fmtAhead(997, "metric")).toBe("1.0 km");
  expect(fmtRiderGap(4, "metric")).toBe("wheel");
  expect(fmtRiderGap(4, "imperial")).toBe("+10 ft");
  expect(fmtRiderGap(-26, "metric")).toBe("−30 m");
});
