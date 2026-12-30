import { expect, test } from "bun:test";
import { MAX_SPEED, ridePlan, routeSeconds, routeShape, steadySpeed, terrainOf } from "./routeTime";
import { BIKE, riderCdA } from "./bikes";

/** Physics samples every 8 m: a steady grade, and a headwind. */
const samples = (km: number, grade = 0, wind = 0) => { const n = Math.round(km * 125); return { grades: Array(n).fill(grade), winds: Array(n).fill(wind) }; };
const shapeOf = (km: number, grade = 0, closed = false, wind = 0) => { const s = samples(km, grade, wind); return routeShape(s.grades, s.winds, km * 1000, closed); };

test("steady speed matches known riding speeds and the game's cap", () => {
  const mass = 75 + BIKE.bikeKg, cdA = BIKE.dragCoef * .45;
  // 200 W on the flat on the hoods: about 32-33 km/h.
  expect(steadySpeed(200, 0, mass, cdA) * 3.6).toBeGreaterThan(31);
  expect(steadySpeed(200, 0, mass, cdA) * 3.6).toBeLessThan(35);
  // 250 W up 8%: about 11 km/h (a real climb pace).
  expect(steadySpeed(250, .08, mass, cdA) * 3.6).toBeGreaterThan(10);
  expect(steadySpeed(250, .08, mass, cdA) * 3.6).toBeLessThan(13);
  // A steep descent is held to the game's cap.
  expect(steadySpeed(150, -.15, mass, cdA)).toBe(MAX_SPEED);
  expect(steadySpeed(150, -.1, mass, cdA) * 3.6).toBeGreaterThan(65);
  // More power is never slower.
  expect(steadySpeed(300, .03, mass, cdA)).toBeGreaterThan(steadySpeed(200, .03, mass, cdA));
});

test("a route's shape keeps its climb, grades and wind, compact on long routes", () => {
  const up = shapeOf(2, .04);
  expect(up.climb).toBe(80);
  expect(up.grades.length).toBe(20);
  expect(up.grades.every(g => g === 40)).toBe(true);
  // Up then down: the climb counts the way up only; each step is its own mean.
  const out = samples(1, .03), back = samples(1, -.03);
  const loop = routeShape([...out.grades, ...back.grades], [...out.winds, ...back.winds], 2000, true);
  expect(loop.climb).toBe(30);
  expect(loop.grades.slice(0, 10).every(g => g === 30) && loop.grades.slice(10).every(g => g === -30)).toBe(true);
  expect(shapeOf(92).grades.length).toBe(120);
  expect(shapeOf(5, 0, false, 4.5).winds.every(w => w === 45)).toBe(true);
  expect(terrainOf(shapeOf(10, .002))).toBe("flat");
  expect(terrainOf(shapeOf(10, .01))).toBe("rolling");
  expect(terrainOf(shapeOf(10, .04))).toBe("hilly");
  // A long day: 1.3 % on average, but 2,080 m up (the Tour of the Peaks' kind).
  expect(terrainOf(shapeOf(160, .013))).toBe("hilly");
  expect(terrainOf(shapeOf(60, .012))).toBe("rolling");
  // 200 km at 0.55 %: under 6 m a km, but 1,100 m up.
  expect(terrainOf(shapeOf(200, .0055))).toBe("hilly");
  // 13.8 km at 5 m a km, but with a 600 m kick at 6 %: not flat (Sunset Circuit read as flat).
  const kick = (km: number, kickM: number, grade: number) => {
    const n = Math.round(km * 125), at = Math.round(n / 3), grades = Array.from({ length: n }, (_, i) => i >= at && i < at + kickM / 8 ? grade : 0);
    return routeShape(grades, Array(n).fill(0), km * 1000, true);
  };
  expect(terrainOf(kick(13.8, 600, .06))).toBe("rolling");
  expect(terrainOf(kick(13.8, 600, .03))).toBe("flat");
  // 11.5 km at 12 m a km with a 1.5 km climb at 6.5 %: a climb makes it hilly (Lighthouse Hills).
  expect(terrainOf(kick(11.5, 1500, .065))).toBe("hilly");
});

test("the plan fills the time with laps of a loop; a point-to-point is ridden once", () => {
  const flat = shapeOf(5, 0, true), lap = routeSeconds(flat, 150, 85, riderCdA(77));
  // 5 km flat at 150 W: about 10-11 minutes a lap.
  expect(lap / 60).toBeGreaterThan(9);
  expect(lap / 60).toBeLessThan(12);
  const plan = ridePlan(flat, lap, 45 * 60);
  expect(plan.laps).toBe(Math.round(45 * 60 / lap));
  expect(plan.off).toBeLessThan(.15);
  const once = ridePlan({ ...flat, closed: false }, lap, 45 * 60);
  expect(once.laps).toBe(1);
  expect(once.off).toBeGreaterThan(.7);
  // A climb takes longer than the same distance flat.
  expect(routeSeconds(shapeOf(5, .06, true), 150, 85, riderCdA(77))).toBeGreaterThan(lap);
  // So does riding into the wind.
  expect(routeSeconds(shapeOf(5, 0, true, 6), 150, 85, riderCdA(77))).toBeGreaterThan(lap * 1.2);
});
