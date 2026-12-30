import { afterAll, beforeEach, expect, test } from "bun:test";
import { earnBadge, lapRecord, lapStartOf, mergeBadges, routeBadges, wholeLap } from "./routeBadges";

const store = new Map<string, string>(), original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)), removeItem: (k: string) => void store.delete(k), key: () => null, length: 0 } });
afterAll(() => { if (original) Object.defineProperty(globalThis, "localStorage", original); else delete (globalThis as { localStorage?: unknown }).localStorage; });
beforeEach(() => store.clear());

test("a route ridden whole is done once: its first time is new, kept with when", () => {
  expect(routeBadges()).toEqual({});
  expect(earnBadge("harbour_crit", 1000)).toBe(true);
  expect(earnBadge("harbour_crit", 2000)).toBe(false);
  expect(earnBadge("summit_road", 3000)).toBe(true);
  expect(routeBadges()).toEqual({ harbour_crit: 1000, summit_road: 3000 });
});

test("a broken store reads as none", () => {
  store.set("op:badges", "not json");
  expect(routeBadges()).toEqual({});
  store.set("op:badges", "[1,2]");
  expect(routeBadges()).toEqual({});
});

test("the account's routes join this browser's, the earlier date kept", () => {
  earnBadge("harbour_crit", 5000);
  mergeBadges([{ map: "harbour_crit", at: 3000 }, { map: "summit_road", at: 4000 }]);
  expect(routeBadges()).toEqual({ harbour_crit: 3000, summit_road: 4000 });
  mergeBadges([{ map: "summit_road", at: 9000 }]);
  expect(routeBadges().summit_road).toBe(4000);
});

test("a lap ridden whole: all but a tenth of a short loop, at most 250 m of a long route", () => {
  expect(wholeLap(1000)).toBe(900);
  expect(wholeLap(3000)).toBe(2750);
  // Past 50 km, half a percent: a 20 s dropout (about 220 m) halfway round a 167 km day kept its badge.
  expect(wholeLap(50_000)).toBe(49_750);
  expect(wholeLap(167_000)).toBe(166_165);
});

// A ride continued at the line, 50 km of it on a trainer: a first lap then ridden on the keyboard
// adds no measured metres, and is no lap on measured power (it was: counted from 0).
test("a continued ride's first lap counts only its own measured metres", () => {
  const lap = lapStartOf({ laps: 25, distance: 50_000, climb: 300, measured: 50_000 });
  expect(lap).toEqual({ laps: 25, startDistance: 50_000, startClimb: 300, measuredAt: 50_000, towed: false });
  const keyboardLap = 50_000 - lap.measuredAt, trainerLap = 52_000 - lap.measuredAt;
  expect(keyboardLap >= wholeLap(2000)).toBe(false);
  expect(trainerLap >= wholeLap(2000)).toBe(true);
  // A new ride starts from nothing.
  expect(lapStartOf({ laps: 0, distance: 0, climb: 0 }).measuredAt).toBe(0);
});

// A group workout kept together: the group's pull made a 333 s lap of a rider who rides it alone in
// 352 s; it became their record and the ghost they race, out of reach. A towed lap is no record
// (as a towed segment is none); a whole lap of one's own is, if faster.
test("a lap the keep-together group pulled is no record", () => {
  expect(lapRecord(333_000, 352_000, true, false, true)).toBe(false);
  expect(lapRecord(333_000, 352_000, true, false, false)).toBe(true);
  expect(lapRecord(360_000, 352_000, true, false, false)).toBe(false);
  expect(lapRecord(333_000, 0, true, true, false)).toBe(false);
  expect(lapRecord(333_000, 0, false, false, false)).toBe(false);
  expect(lapRecord(333_000, 0, true, false, false)).toBe(true);
  expect(lapStartOf({ laps: 1, distance: 0, climb: 0 }).towed).toBe(false);
});
