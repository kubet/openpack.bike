import { expect, test } from "bun:test";
import { checkEffort, type EffortSample } from "./honesty";

/** `seconds` of 1 Hz samples from `from` s: power by second, cadence by second. */
const ride = (seconds: number, power: (i: number) => number | undefined, cadence: (i: number) => number | undefined = () => 90, from = 0): EffortSample[] =>
  Array.from({ length: seconds }, (_, i) => ({ t: (from + i) * 1000, p: power(i), c: cadence(i) }));
const wobble = (w: number) => (i: number) => w + ((i * 37) % 11) - 5;

test("real rides pass, heavy riders' big watts included", () => {
  // An hour at 230 W, 75 kg.
  expect(checkEffort(ride(3600, wobble(230)), 75)).toEqual({ measured: true, verified: true, flags: [] });
  // A 119 kg rider holding 485 W for 5 minutes (the Reddit disqualification): 4.1 W/kg.
  expect(checkEffort(ride(1200, i => i < 300 ? 485 + (i % 7) : 250 + (i % 5)), 119).verified).toBe(true);
  // A strong sprint: 1,500 W for 5 s at 80 kg (18.8 W/kg).
  expect(checkEffort(ride(600, i => i >= 100 && i < 105 ? 1500 : 220 + (i % 9)), 80).verified).toBe(true);
  // ERG holding the target, but the reading moves: not sticky.
  expect(checkEffort(ride(900, i => 200 + (i % 3) - 1), 70).verified).toBe(true);
});

test("a keyboard ride has nothing measured to judge", () => {
  const h = checkEffort(ride(1800, () => undefined, () => undefined), 75);
  expect(h).toEqual({ measured: false, verified: false, flags: [] });
});

test("efforts no one can hold are flagged, by W/kg", () => {
  // 20 minutes at 500 W and 60 kg: 8.3 W/kg (the record is about 6.4).
  const h = checkEffort(ride(1500, wobble(500)), 60);
  expect(h.verified).toBe(false);
  expect(h.flags[0].rule).toBe("power");
  expect(h.flags[0].detail).toContain("5-minute");
  // A weight typed far too low: 280 W held 20 minutes at "38 kg" is 7.4 W/kg.
  expect(checkEffort(ride(1300, wobble(280)), 38).flags.map(f => f.rule)).toEqual(["power"]);
});

test("a weight typed in doesn't buy watts no one holds", () => {
  // 1,382 W for 5 minutes at "200 kg" is 6.9 W/kg, but no one holds 1,382 W for 5 minutes.
  const typed = checkEffort(ride(1200, i => i >= 300 && i < 600 ? 1382 : 250 + (i % 5)), 200);
  expect(typed.verified).toBe(false);
  expect(typed.flags[0].detail).toMatch(/^5-minute power of 1382 W \(6\.9 W\/kg at 200 kg\)/);
  // A 4 km segment ridden at it, judged on its own 274 s.
  expect(checkEffort(ride(274, () => 1382), 200, false, 10).flags[0].detail).toMatch(/^4 min 34 s power of 1382 W/);
});

test("spikes, sticky watts, power at 0 rpm and a weight change are flagged", () => {
  expect(checkEffort(ride(300, i => i === 150 ? 3100 : 200 + (i % 4)), 75).flags.map(f => f.rule)).toEqual(["spike"]);
  // 250 W to the unit for 90 s with no cadence at all.
  expect(checkEffort(ride(300, i => i < 90 ? 250 : 200 + (i % 4), () => undefined), 75).flags.map(f => f.rule)).toEqual(["sticky"]);
  // The same, but pedalling: a trainer smoothing its reading, not a fake.
  expect(checkEffort(ride(300, i => i < 90 ? 250 : 200 + (i % 4)), 75).verified).toBe(true);
  // A cadence sensor at 0 while 200 W flows for 3 minutes.
  expect(checkEffort(ride(600, wobble(200), i => i > 100 && i < 300 ? 0 : 88), 75).flags.map(f => f.rule)).toEqual(["cadence"]);
  expect(checkEffort(ride(300, wobble(200)), 75, true).flags.map(f => f.rule)).toEqual(["weight"]);
});

test("pauses split stretches: no window spans a gap", () => {
  // Two 3-minute blocks at 7.5 W/kg with a 10-minute pause: no 5-minute window exists.
  const a = ride(180, () => 525, () => 95), b = ride(180, () => 525 + 1, () => 95, 780);
  expect(checkEffort([...a, ...b], 70).verified).toBe(true);
});

test("a sprint of 3-4 s between keyboard seconds meets the 5-second limit; a 1-2 s blip is not judged", () => {
  const between = (n: number, p: number) => [...ride(30, () => 250), ...ride(3, () => undefined, () => undefined, 30), ...ride(n, () => p, () => 120, 33), ...ride(3, () => undefined, () => undefined, 33 + n), ...ride(30, () => 250, () => 90, 36 + n)];
  const cheat = checkEffort(between(4, 2500), 75);
  expect(cheat.verified).toBe(false);
  expect(cheat.flags[0].detail).toMatch(/^4-second power of 2500 W \(33\.3 W\/kg/);
  expect(checkEffort(between(4, 1400), 75).verified).toBe(true);
  expect(checkEffort(between(2, 2500), 75).flags.some(f => f.rule === "power")).toBe(false);
});

test("an effort shorter than a window is judged on its own length, and the limits include their edge", () => {
  const sec = (n: number, p: number) => Array.from({ length: n }, (_, i) => ({ t: i * 1000, p }));
  // 55 s at 25 W/kg: past the 5-second limit's reach, under the 60-second window, beyond anyone.
  const short = checkEffort(sec(55, 1875), 75, false, 10);
  expect(short.verified).toBe(false);
  expect(short.flags[0].detail).toMatch(/^55-second power of 1875 W/);
  // A stretch of odd length is said in minutes and seconds (it read "3.466666666666667-minute").
  const odd = checkEffort(Array.from({ length: 208 }, (_, i) => ({ t: i * 1000, p: 900, c: 95 })), 75);
  expect(odd.flags[0].detail).toMatch(/^3 min 28 s power of 900 W \(12\.0 W\/kg at 75 kg\)/);
  // 55 s at a strong but human 9 W/kg passes.
  expect(checkEffort(sec(55, 675), 75, false, 10).verified).toBe(true);
  // A minute at exactly the 60-second ceiling (2500 W at 200 kg) is past it.
  expect(checkEffort(sec(60, 2500), 200, false, 10).verified).toBe(false);
});
