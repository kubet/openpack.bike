import { expect, test } from "bun:test";
import { solarPosition, sunVector } from "./sun";

// Novi Sad, 45.25° N 19.85° E.
test("solar position matches the solstice geometry", () => {
  const summerNoon = solarPosition(45.25, 19.85, Date.UTC(2024, 5, 21, 10, 42));
  expect(summerNoon.elevation).toBeCloseTo(90 - 45.25 + 23.44, 0);
  expect(Math.abs(summerNoon.azimuth - 180)).toBeLessThan(2);
  const winterNoon = solarPosition(45.25, 19.85, Date.UTC(2024, 11, 21, 10, 39));
  expect(winterNoon.elevation).toBeCloseTo(90 - 45.25 - 23.44, 0);
  const summerMorning = solarPosition(45.25, 19.85, Date.UTC(2024, 5, 21, 5, 0));
  expect(summerMorning.elevation).toBeGreaterThan(15); expect(summerMorning.elevation).toBeLessThan(30);
  expect(summerMorning.azimuth).toBeGreaterThan(65); expect(summerMorning.azimuth).toBeLessThan(100);
  const summerEvening = solarPosition(45.25, 19.85, Date.UTC(2024, 5, 21, 17, 0));
  expect(summerEvening.azimuth).toBeGreaterThan(270); expect(summerEvening.azimuth).toBeLessThan(305);
});

test("the sun vector points east in the morning, south at noon, and never below dusk", () => {
  const morning = sunVector({ azimuth: 90, elevation: 20 }), noon = sunVector({ azimuth: 180, elevation: 60 }), night = sunVector({ azimuth: 330, elevation: -20 });
  expect(morning.x).toBeGreaterThan(.9);                  // east is +x
  expect(noon.z).toBeGreaterThan(.4);                     // south is +z
  expect(Math.asin(night.y) * 180 / Math.PI).toBeCloseTo(7, 5);
  for (const v of [morning, noon, night]) expect(Math.hypot(v.x, v.y, v.z)).toBeCloseTo(1, 6);
});
