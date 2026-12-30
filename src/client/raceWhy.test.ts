import { expect, test } from "bun:test";
import { raceTrace, raceWhy, recordRaceTick, wPrimeBalance, type RaceSecond, type RaceTrace } from "./raceWhy";

const km = (m: number) => `${(m / 1000).toFixed(1)} km`;
/** A 5 km race a second apart: the winner at 10 m/s throughout; `me` at `speed(d)`. */
function race(speed: (d: number) => number, drafting: (s: number) => boolean) {
  const t: number[] = [], winner: number[] = [], mine: number[] = [], seconds: RaceSecond[] = [];
  let a = 0, b = 0;
  for (let s = 0; s <= 700; s++) {
    t.push(s * 1000); winner.push(Math.min(5000, a)); mine.push(Math.min(5000, b));
    // The road climbs 6 % from 2.0 to 3.0 km.
    seconds.push({ t: s * 1000, p: 250, dr: drafting(s) ? 60 : 5, d: 100 + b, alt: b < 2000 ? 0 : b < 3000 ? (b - 2000) * .06 : 60 });
    a += 10; b += speed(b);
  }
  const tr: RaceTrace = { id: 1, startAt: 0, distance: 5000, t, progress: { me: mine, mara: winner } };
  return { tr, seconds, finish: (p: number[]) => t[p.findIndex(x => x >= 5000)] };
}

test("lost: where the gap to the winner grew most, with the road's grade there, and the time out of the draft", () => {
  const { tr, seconds, finish } = race(d => d >= 2000 && d < 3000 ? 7 : 10, s => s % 5 < 2);
  const line = raceWhy(tr, { id: "me", finishMs: finish(tr.progress.me) }, { id: "mara", name: "Mara", finishMs: finish(tr.progress.mara) }, seconds, km);
  expect(line).toMatch(/^Lost (4[0-9]) s to Mara from 2\.0 km to 3\.0 km \(6 % up\); 60 % of the race out of the draft\.$/);
});

test("won: where the winner won it, against the second", () => {
  const { tr, seconds, finish } = race(d => d >= 3000 && d < 4000 ? 13 : 10, () => true);
  const line = raceWhy(tr, { id: "me", finishMs: finish(tr.progress.me) }, { id: "mara", name: "Mara", finishMs: finish(tr.progress.mara) }, seconds, km);
  expect(line).toMatch(/^Won it from 3\.0 km to 4\.0 km: \+2[0-9] s on Mara; 0 % of the race out of the draft\.$/);
});

test("too little to say: no rival and no draft data, nothing", () => {
  const { tr, finish } = race(() => 10, () => false);
  expect(raceWhy(tr, { id: "me", finishMs: finish(tr.progress.me) }, null, [], km)).toBeNull();
  // A gap that never grew past 2 s says nothing about where.
  const even = race(() => 10, () => true);
  expect(raceWhy(even.tr, { id: "me", finishMs: even.finish(even.tr.progress.me) + 1 }, { id: "mara", name: "Mara", finishMs: even.finish(even.tr.progress.mara) }, even.seconds, km)).toBe("0 % of the race out of the draft.");
});

test("W′ into the final: said when little was left, on the rider's own recovery rate", () => {
  const { tr, seconds, finish } = race(d => d >= 2000 && d < 3000 ? 7 : 10, s => s % 5 < 2), me = { id: "me", finishMs: finish(tr.progress.me) }, mara = { id: "mara", name: "Mara", finishMs: finish(tr.progress.mara) };
  expect(raceWhy(tr, me, mara, seconds, km, { share: .08, toGo: 1000 })).toMatch(/^Lost 4[0-9] s to Mara from 2\.0 km to 3\.0 km \(6 % up\); W′ at 8 % with 1\.0 km to go; 60 % of the race out of the draft\.$/);
  expect(raceWhy(tr, me, mara, seconds, km, { share: .5, toGo: 1000 })).not.toMatch(/W′/);
  // The balance: 100 s at CP + 100 W from 20 kJ leaves 10 kJ; 60 s at CP − 100 W brings back
  // 10 kJ·(1 − e^(−R·100·60/20000)), faster at R 2; a 61 s pause recovers 60 s at 0 W.
  const s = (n: number, p: number, from: number) => Array.from({ length: n }, (_, i) => ({ t: (from + i) * 1000, p }));
  const m = { cp: 250, wPrime: 20000 }, ride = [...s(100, 350, 0), ...s(60, 150, 100)];
  expect(wPrimeBalance(ride, m)[99]).toBe(10000);
  expect(wPrimeBalance(ride, m)[159]).toBeCloseTo(20000 - 10000 * Math.exp(-100 * 60 / 20000), 6);
  expect(wPrimeBalance(ride, { ...m, recovery: 2 })[159]).toBeCloseTo(20000 - 10000 * Math.exp(-2 * 100 * 60 / 20000), 6);
  const paused = [...s(100, 350, 0), { t: 160_000, p: 250 }];
  expect(wPrimeBalance(paused, m)[100]).toBeCloseTo(20000 - 10000 * Math.exp(-250 * 60 / 20000), 6);
});

test("a second race with the same id (a new quick race room counts from 1 again) starts a new trace", () => {
  const race = (startAt: number) => ({ id: 1, startAt, phase: "racing", distance: 3000, entrants: [{ id: "me", name: "Me", origin: 0, offset: 0 }] }) as unknown as Parameters<typeof recordRaceTick>[0];
  recordRaceTick(race(1_000_000), 1_000_000 + 60_000, () => 600);
  expect(raceTrace()!.t).toEqual([60_000]);
  // Five minutes later, a new room's race 1: recorded from its own start, not dropped as "earlier".
  recordRaceTick(race(1_300_000), 1_300_000 + 2_000, () => 20);
  expect(raceTrace()!.startAt).toBe(1_300_000);
  expect(raceTrace()!.t).toEqual([2_000]);
});

test("W′ balance: a 2 s step in an effort is two seconds of it (a pause is over 2.5 s, as the backend)", () => {
  const m = { cp: 250, wPrime: 20000 };
  const bal = wPrimeBalance([{ t: 0, p: 350 }, { t: 2_000, p: 350 }], m);
  expect(bal[1]).toBe(20000 - 100 - 200);
});
