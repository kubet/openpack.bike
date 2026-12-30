import { expect, test } from "bun:test";
import { population, simulate, type SimRider } from "./coachSim";
import { coachWorkout } from "@shared/coachPlan";
import { CoachAdapter } from "./coachAdapter";

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
function compare(goal: "hard" | "allout", riders: SimRider[]) {
  const old = riders.map(r => simulate(goal, 30, r, { model: false })), v2 = riders.map(r => simulate(goal, 30, r, { model: true }));
  return { old: { over: mean(old.map(s => s.overBpmS)), inBand: mean(old.map(s => s.inBand)), kj: mean(old.map(s => s.kj)) }, v2: { over: mean(v2.map(s => s.overBpmS)), inBand: mean(v2.map(s => s.inBand)), kj: mean(v2.map(s => s.kj)) } };
}

test("a coach that knows the heart keeps efforts in their band better than the rules alone, the work the same", () => {
  for (const goal of ["hard", "allout"] as const) {
    const { old, v2 } = compare(goal, population());
    expect(v2.over).toBeLessThan(.85 * old.over);
    expect(v2.inBand).toBeGreaterThan(old.inBand);
    expect(Math.abs(v2.kj / old.kj - 1)).toBeLessThan(.03);
  }
});

test("a maximum guessed 20 over the rider's real one doesn't push them past their band", () => {
  // Real max 165, guessed 185: the top of each band read as a low heart, and every effort was raised
  // (over the band: 1,105 bpm-seconds on the hard session, 173 all out).
  const rider: SimRider = { ftp: 250, hrMax: 165, tau: 50, ftpSet: 225, hrMaxGuess: 185, seed: 3 };
  expect(simulate("hard", 30, rider, { model: true }).overBpmS).toBeLessThan(600);
  expect(simulate("allout", 30, { ...rider, ftpSet: 250 }, { model: true }).overBpmS).toBeLessThan(100);
});

test("with the maximum heart rate right, it takes most of the overshoot off a session set too hard", () => {
  // FTP set 5-12 % high, maximum known: the old rule acts after the heart has crossed; this before.
  const riders = population().filter(r => r.hrMaxGuess === r.hrMax && r.ftpSet > r.ftp);
  const { old, v2 } = compare("hard", riders);
  expect(v2.over).toBeLessThan(.6 * old.over);
});

test("the warm-up against the rider's usual heart: 8 bpm over eases the session, 3 over doesn't", () => {
  const rider: SimRider = { ftp: 250, hrMax: 186, tau: 50, ftpSet: 250, hrMaxGuess: 186 };
  const usual = simulate("hard", 30, rider, { model: true }).usual!;
  expect(usual).not.toBeNull();
  const warm = (lift: number) => {
    const steps = coachWorkout("hard", 30).steps, c = new CoachAdapter({ heart: usual, ftp: 250, hrMax: 186 });
    // The rider's heart today: the usual one plus `lift` beats, through the warm-up and into the next step.
    let hr = usual.a + usual.b * 125 + lift;
    for (let index = 0; index < 2; index++) for (let into = 0; into < steps[index].duration; into++) {
      const s = steps[index], p = (s.from + (s.to - s.from) * into / s.duration) * 250;
      hr += (usual.a + lift + usual.b * p - hr) / usual.tau;
      const a = c.step({ dt: 1, index, step: s, left: s.duration - into, hr, hrMax: 186, power: p, target: p, bias: 1 });
      if (a?.note) return a;
    }
    return null;
  };
  const high = warm(8);
  expect(high?.bias).toBe(-.05);
  expect(high?.note).toMatch(/^Heart 8 bpm over your usual at \d+ W · easing 5 %$/);
  expect(warm(3)).toBeNull();
});

test("without a heart-rate strap, the rider's W′ keeps a session set too hard from failing its efforts", () => {
  // Hard, FTP set 12 % high, no strap (the coach is blind but for the legs): efforts run W′ out.
  const riders = population().filter(r => r.ftpSet === 250 && r.hrMaxGuess === r.hrMax).map(r => ({ ...r, ftpSet: 280, cp: 258, wPrime: 14000, noStrap: true }));
  const run = (guard: boolean) => riders.map(r => simulate("hard", 30, r, { model: true, ...(guard ? { power: { cp: r.cp!, wPrime: r.wPrime! } } : {}) }));
  const blind = run(false), guarded = run(true);
  expect(blind.reduce((n, s) => n + s.failed, 0)).toBeGreaterThan(0);
  expect(guarded.reduce((n, s) => n + s.failed, 0)).toBe(0);
  expect(Math.abs(mean(guarded.map(s => s.kj)) / mean(blind.map(s => s.kj)) - 1)).toBeLessThan(.05);
});

test("a guard at the rider's own W′ recovery lets a fast recoverer ride the session a guard at Skiba's rate eases", () => {
  // The same riders, their W′ back twice as fast as Skiba's model has it (recovery.go fits it from
  // their interval rides): at the model's rate the guard eases efforts they could ride.
  const riders = population().filter(r => r.ftpSet === 250 && r.hrMaxGuess === r.hrMax).map(r => ({ ...r, ftpSet: 280, cp: 258, wPrime: 14000, recovery: 2, noStrap: true }));
  const run = (recovery: number) => riders.map(r => simulate("hard", 30, r, { model: true, power: { cp: r.cp, wPrime: r.wPrime, recovery } }));
  const standard = run(1), own = run(2);
  expect(own.reduce((n, s) => n + s.failed, 0)).toBe(0);
  expect(mean(own.map(s => s.easings))).toBeLessThan(mean(standard.map(s => s.easings)));
  expect(mean(own.map(s => s.kj))).toBeGreaterThan(mean(standard.map(s => s.kj)));
});
