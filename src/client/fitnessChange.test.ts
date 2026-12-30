import { expect, test } from "bun:test";
import { cardFtp, changeText, fitnessTrend, loadMissing, noFtp, noPower } from "./fitnessChange";
import type { Fitness, PowerModel } from "./accountAnalysis";

test("what changed names only the changes past the model's error", () => {
  const since = new Date(2026, 7, 22).getTime();
  expect(changeText({ since, cp: { from: 268.2, to: 279.4, beyond: true }, wPrime: { from: 21000, to: 20000, beyond: false } })).toMatch(/^Since (22 Aug|Aug 22): critical power up 11 W \(268 → 279\), more than the model's error\.$/);
  expect(changeText({ since, cp: { from: 280, to: 270, beyond: true }, wPrime: { from: 21000, to: 17500, beyond: true } })).toContain("critical power down 10 W (280 → 270); W′ down 3.5 kJ (21.0 → 17.5)");
  expect(changeText({ since, cp: { from: 280, to: 281, beyond: false }, wPrime: { from: 1, to: 1, beyond: false } })).toBe("");
});

// The change is the difference of the ends as said: 250.4 → 260.6 W reads up 11 W (250 → 261).
test("what changed adds up as it reads", () => {
  const since = new Date(2026, 7, 22).getTime();
  expect(changeText({ since, cp: { from: 250.4, to: 260.6, beyond: true }, wPrime: { from: 18440, to: 20460, beyond: true } })).toContain("critical power up 11 W (250 → 261); W′ up 2.1 kJ (18.4 → 20.5)");
});

// Keyboard rides only (no ride with power): no fitness, fatigue or form to say, not three zeros.
test("no load to show: the keyboard only, or power with no FTP", () => {
  const pmc = [{ day: "2026-10-09", tss: 0, ctl: 0, atl: 0, tsb: 0, ramp: 0 }];
  const f = (o: Partial<Fitness>) => ({ rides: 5, curve90: [], curveAll: [], model: { ok: false }, pmc, ...o }) as unknown as Fitness;
  expect(noPower(f({ powerRides: 0, noLoad: 0 }))).toBe(true);
  expect(noFtp(f({ powerRides: 3, noLoad: 3 }))).toBe(true);
  expect(noPower(f({ powerRides: 3, noLoad: 3 }))).toBe(false);
  expect(noPower(f({ powerRides: 0, pmc: [{ ...pmc[0], tss: 40 }] }))).toBe(false);
  expect(noPower(f({}))).toBe(false);
  // A basic trainer's rides, no FTP set: no curve, but power: the FTP is what's missing.
  expect(loadMissing(f({ powerRides: 0, powerLoads: 3, noLoad: 3 }))).toBe("ftp");
  expect(loadMissing(f({ powerRides: 0, powerLoads: 0, noLoad: 0 }))).toBe("power");
  // Back after 200 days (rides let go, their load past the chart): power, so the zeros are honest.
  expect(loadMissing(f({ rides: 3, powerRides: 0, powerLoads: 3, noLoad: 0 }))).toBeNull();
});

// The Rides card's FTP is the one the routes ("your 230 W FTP" / "the 200 W default FTP"), workouts and
// Ride Lab use: the one set; with none set, the model's, said as an estimate; with neither, none.
test("the card's FTP: the one set, else the model's as an estimate, else none", () => {
  const model = (eftp: number, ok = true) => ({ ok, eftp, eftpHalf: 9 }) as PowerModel;
  expect(cardFtp(model(262.4), 230, true)).toEqual({ watts: 230, est: false });
  expect(cardFtp(model(262.4), 200, false)).toEqual({ watts: 262, est: true });
  expect(cardFtp(model(0, false), 200, false)).toBeNull();
  expect(cardFtp(model(0, false), 230, true)).toEqual({ watts: 230, est: false });
  // A model with no FTP yet (no hard 12-20 minutes): the estimate's cell, not measured yet.
  expect(cardFtp(model(0), 200, false)).toEqual({ watts: null, est: true });
});

// Fitness in one number: the six weeks' change of the 6-week load, with its arrow; with under six
// weeks of days, or too little load then, today's load whole (no percentage from nothing).
test("fitness in one number: the six weeks' change, else today's load", () => {
  const days = (n: number, ctl: (i: number) => number) => Array.from({ length: n }, (_, i) => ({ day: new Date(Date.UTC(2026, 7, 1) + i * 864e5).toISOString().slice(0, 10), tss: 0, ctl: ctl(i), atl: 0, tsb: 0, ramp: 0 }));
  // 43 days: today and the day six weeks before it; 40 → 44.8 is up 12 %.
  expect(fitnessTrend(days(60, i => i < 17 ? 30 : i === 17 ? 40 : i === 59 ? 44.8 : 42))).toEqual({ label: "Fitness · 6 weeks", value: "▲ 12", unit: "%" });
  expect(fitnessTrend(days(43, i => i === 0 ? 50 : 41))).toEqual({ label: "Fitness · 6 weeks", value: "▼ 18", unit: "%" });
  expect(fitnessTrend(days(43, () => 40))).toEqual({ label: "Fitness · 6 weeks", value: "0", unit: "%" });
  // Under six weeks of days: today's load.
  expect(fitnessTrend(days(42, () => 40.4))).toEqual({ label: "Fitness", value: "40" });
  // Nothing six weeks ago (as shown: 0.3 reads 0): no percentage from nothing.
  expect(fitnessTrend(days(50, i => i < 10 ? 0.3 : 25.6))).toEqual({ label: "Fitness", value: "26" });
  // Too little six weeks ago: a new rider's first ride (1.4) or a long break's last (9.9) gives no
  // percentage (1.4 -> 22.4 read "▲ 1500 %"); from 10 it does.
  expect(fitnessTrend(days(43, i => i === 0 ? 1.4 : 22.4))).toEqual({ label: "Fitness", value: "22" });
  expect(fitnessTrend(days(43, i => i === 0 ? 9.9 : 22.4))).toEqual({ label: "Fitness", value: "22" });
  expect(fitnessTrend(days(43, i => i === 0 ? 10 : 22.4))).toEqual({ label: "Fitness · 6 weeks", value: "▲ 124", unit: "%" });
  expect(fitnessTrend([])).toBeNull();
});
