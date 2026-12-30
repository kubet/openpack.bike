import { expect, test } from "bun:test";
import { categoryOf, ordinal, raceCategories, raceLap, raceLeft, raceStandings, raceTime } from "./raceStandings";
import type { RaceView } from "@shared/protocol";

const race = (phase: RaceView["phase"], entrants: RaceView["entrants"]): RaceView => ({ id: 1, phase, distance: 2000, startS: 0, host: "a", startAt: 0, entrants });

test("finishers by time, then the rest by distance from their own start", () => {
  const at: Record<string, { s: number; lap: number }> = { a: { s: 300, lap: 3 }, b: { s: 900, lap: 2 }, c: { s: 100, lap: 3 }, d: { s: 50, lap: 3 } };
  // A 1000 m loop; everyone started on lap 2 at 500 m, 2 m apart.
  const rows = raceStandings(race("racing", [
    { id: "a", name: "A", origin: 2500, offset: 0 },
    { id: "b", name: "B", origin: 2498, offset: -2 },
    { id: "c", name: "C", origin: 2496, offset: -4, finishMs: 200_000 },
    { id: "d", name: "D", origin: 2494, offset: -6, finishMs: 190_000 },
    { id: "gone", name: "Gone", origin: 0, offset: 0 },
  ]), id => at[id] ?? null, 1000, true, "b");
  expect(rows.map(r => r.id)).toEqual(["d", "c", "a", "b", "gone"]);
  expect(rows.map(r => r.place)).toEqual([1, 2, 3, 4, 5]);
  expect(rows[2].progress).toBe(800);
  expect(rows[3].progress).toBe(400);
  expect(rows[3].me).toBe(true);
  // In the countdown nobody has come anywhere yet.
  expect(raceStandings(race("countdown", [{ id: "a", name: "A", origin: 0, offset: 0 }]), id => at[id], 1000, true, null)[0].progress).toBe(0);
});

test("places and times read as people say them", () => {
  expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "101st"]);
  expect(raceTime(119_850)).toBe("1:59.8");
  expect(raceTime(59_960)).toBe("0:59.9");
  expect(raceTime(65_000)).toBe("1:05.0");
  expect(raceTime(3_725_000)).toBe("1:02:05");
});

test("a started race is placed one category at a time; a time that isn't its category's power is listed, not placed", () => {
  const at = () => null;
  const view = race("done", [
    { id: "kb1", name: "K1", cat: "kb", origin: 0, offset: 0, finishMs: 100_000, verdict: "unmeasured" },
    { id: "t1", name: "T1", origin: 0, offset: 0, finishMs: 110_000, verdict: "verified" },
    { id: "t2", name: "T2", origin: 0, offset: 0, finishMs: 105_000, verdict: "estimated" },
    { id: "kb2", name: "K2", cat: "kb", origin: 0, offset: 0, finishMs: 108_000, verdict: "flagged", flag: "Rode 30 s on a trainer in the keyboard category." },
    { id: "bot", name: "Bot", bot: true, origin: 0, offset: 0, finishMs: 120_000 },
  ]);
  expect(raceCategories(view)).toEqual(["trainer", "kb"]);
  expect(categoryOf(view.entrants[4])).toBeNull();
  const trainer = raceStandings(view, at, 1000, true, "t1", "trainer");
  expect(trainer.map(r => [r.id, r.place])).toEqual([["t2", 0], ["t1", 1], ["bot", 2]]);
  const kb = raceStandings(view, at, 1000, true, "kb1", "kb");
  expect(kb.map(r => [r.id, r.place])).toEqual([["kb1", 1], ["kb2", 0], ["bot", 2]]);
  // No categories in the countdown: everyone's in one list.
  expect(raceCategories(race("countdown", view.entrants))).toEqual([]);
  expect(raceStandings(race("countdown", view.entrants), at, 1000, true, null, "kb")).toHaveLength(5);
});

test("done, a rider who didn't finish isn't placed (never judged): only finishers are", () => {
  const race = { id: 1, startAt: 0, phase: "done", distance: 3000, entrants: [
    { id: "a", name: "Ana", origin: 0, offset: 0, finishMs: 300_000, verdict: "verified" },
    { id: "b", name: "Ben", origin: 0, offset: 0 },
    { id: "c", name: "Cleo", origin: 0, offset: 0, finishMs: 310_000, verdict: "flagged", flag: "x" },
  ] } as unknown as Parameters<typeof raceStandings>[0];
  const rows = raceStandings(race, id => id === "b" ? { s: 2900, lap: 0 } : null, 3000, true, "b", "trainer");
  expect(rows.map(r => [r.id, r.place])).toEqual([["a", 1], ["c", 0], ["b", 0]]);
});

test("a race of laps says which lap, a race of a distance doesn't", () => {
  // Five laps of the 3,157 m crit (its distance rounded to the metre).
  expect(raceLap(15785, 3157.04, true, 0)).toEqual({ lap: 1, of: 5 });
  expect(raceLap(15785, 3157.04, true, 6400)).toEqual({ lap: 3, of: 5 });
  expect(raceLap(15785, 3157.04, true, 15790)).toEqual({ lap: 5, of: 5 });
  // From the home page: five laps of Dune Rollers (8,498.3 m) as the route list's 8,498 m.
  expect(raceLap(42490, 8498.3, true, 100)).toEqual({ lap: 1, of: 5 });
  expect(raceLap(3157, 3157.04, true, 100)).toBeNull();
  expect(raceLap(5000, 3157.04, true, 100)).toBeNull();
  expect(raceLap(15785, 3157.04, false, 100)).toBeNull();
});

test("the road left to your line while you race: from your own start, laps and all; none when you don't race", () => {
  const race = { id: 1, phase: "racing", distance: 6000, startS: 900, host: "h", startAt: 0, entrants: [{ id: "me", name: "Me", origin: 900, offset: -5 }, { id: "done", name: "D", origin: 900, offset: 0, finishMs: 1 }] } as RaceView;
  // A 4 km loop: from 900 m round to 1,200 m on the next lap is 4,300 m ridden (less 5 m behind the line).
  expect(raceLeft(race, "me", { s: 1200, lap: 1 }, 4000, true)).toBe(6000 - (4000 + 1200 - 900 - 5));
  expect(raceLeft(race, "done", { s: 1200, lap: 1 }, 4000, true)).toBe(Infinity);
  expect(raceLeft(race, "someone", { s: 1200, lap: 1 }, 4000, true)).toBe(Infinity);
  expect(raceLeft({ ...race, phase: "countdown" }, "me", { s: 900, lap: 0 }, 4000, true)).toBe(Infinity);
  expect(raceLeft(null, "me", { s: 900, lap: 0 }, 4000, true)).toBe(Infinity);
});
