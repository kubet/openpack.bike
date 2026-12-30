import { expect, test } from "bun:test";
import { inputMean, normalizeHud, normalizedPower, rollingMean } from "./hudPrefs";

test("HUD settings from storage or another device are made safe", () => {
  expect(normalizeHud({ scale: 1.4, power: "3s", map: false })).toEqual({ scale: 1.4, power: "3s", map: false, profile: true, riders: true, voice: false, coach: true, coachRide: "auto", status: 0, fields: ["cadence", "hr", "lap"], mini: true });
  expect(normalizeHud({ scale: 9, power: "loud", riders: "no", voice: true, coach: "maybe", status: 120, fields: ["np", "bogus", "np", "hr"], mini: false })).toEqual({ scale: 1, power: "instant", map: true, profile: true, riders: true, voice: true, coach: true, coachRide: "auto", status: 120, fields: ["np", "hr"], mini: false });
  expect(normalizeHud({ coach: false }).coach).toBe(false);
  expect([normalizeHud({ coachRide: "hard" }).coachRide, normalizeHud({ coachRide: "insane" }).coachRide]).toEqual(["hard", "auto"]);
  expect(normalizeHud({ status: 7 }).status).toBe(0);
  expect(normalizeHud(null).scale).toBe(1);
});

test("3 s power is the mean of the last three seconds", () => {
  const w: [number, number][] = [];
  expect(rollingMean(w, 0, 100)).toBe(100);
  expect(rollingMean(w, 1000, 200)).toBe(150);
  expect(rollingMean(w, 2000, 300)).toBe(200);
  // At 3.5 s the first sample (0 s) is older than 3 s and drops out.
  expect(rollingMean(w, 3500, 400)).toBe(300);
});

test("normalized power: steady riding is its average; the same work in surges reads higher", () => {
  const steady = normalizedPower(), surges = normalizedPower();
  for (let i = 0; i < 6000; i++) { steady.add(200); surges.add(Math.floor(i / 600) % 2 ? 350 : 50); }
  expect(steady.value()).toBeCloseTo(200, 6);
  // 10 minutes on/off, 350/50 W: average 200 W, NP well above.
  expect(surges.value()!).toBeGreaterThan(250);
  expect(normalizedPower().value()).toBeNull();
});

test("3 s power starts afresh on a switch of input: no keyboard watts in the trainer's (nor its zone)", () => {
  const w: { input?: string; samples: [number, number][] } = { samples: [] };
  for (let t = 0; t < 3000; t += 100) inputMean(w, "keyboard", t, 300);
  expect(inputMean(w, "trainer", 3000, 120)).toBe(120);
  expect(inputMean(w, "trainer", 3100, 140)).toBe(130);
});
