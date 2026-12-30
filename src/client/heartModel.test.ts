import { expect, test } from "bun:test";
import { HeartModel, priorHeart } from "./heartModel";

/** A heart that is first order (a, b, τ) with a little noise, ridden through steps of power. */
function ride(model: HeartModel, steps: [number, number][], heart: { a: number; b: number; tau: number }, seed = 1) {
  let hr = heart.a + heart.b * steps[0][1], r = seed;
  const noise = () => { r = (r * 16807) % 2147483647; return (r / 2147483647 - .5) * 3; };
  for (const [seconds, power] of steps) for (let t = 0; t < seconds; t++) {
    hr += (heart.a + heart.b * power - hr) / heart.tau;
    model.add(hr + noise(), power);
  }
  return hr;
}
/** A Work me out Hard session for a 250 W FTP: warm-up, 3-minute efforts with 2 easy minutes. */
const session: [number, number][] = [[240, 140], [60, 175], ...Array(5).fill(0).flatMap((): [number, number][] => [[180, 270], [120, 138]])];

test("the heart's response is learned from a session: offset, gain and speed", () => {
  const heart = { a: 80, b: .36, tau: 50 }, m = new HeartModel(priorHeart(190, 250));
  ride(m, session, heart);
  const p = m.params()!;
  expect(m.trusted()).toBe(true);
  expect(Math.abs(p.a + p.b * 270 - (heart.a + heart.b * 270))).toBeLessThan(4); // the steady heart in an effort
  expect(Math.abs(p.tau - heart.tau)).toBeLessThan(15);
});

test("it predicts where an effort takes the heart, and the power that holds it under a ceiling", () => {
  const heart = { a: 70, b: .42, tau: 45 }, m = new HeartModel(priorHeart(185, 220));
  const hr = ride(m, session, heart);
  // From the end of a recovery, 3 minutes at 270 W.
  const truth = heart.a + heart.b * 270 + (hr - heart.a - heart.b * 270) * Math.exp(-180 / heart.tau);
  expect(Math.abs(m.predict(hr, 270, 180) - truth)).toBeLessThan(4);
  const p = m.powerFor(hr, 170, 180)!;
  const reached = heart.a + heart.b * p + (hr - heart.a - heart.b * p) * Math.exp(-180 / heart.tau);
  expect(Math.abs(reached - 170)).toBeLessThan(4);
});

test("untrusted until it has ridden a while; a strap's dropout doesn't teach it a jump", () => {
  const m = new HeartModel(priorHeart(190, 250));
  ride(m, [[60, 150]], { a: 80, b: .36, tau: 50 });
  expect(m.trusted()).toBe(false);
  // A strap that reads 60 after a gap (losing contact): the fit never sees a 100 bpm fall in 5 s.
  const heart = { a: 80, b: .36, tau: 50 }, n = new HeartModel(priorHeart(190, 250));
  ride(n, session, heart);
  const before = n.predict(150, 270, 180);
  n.gap(); for (let t = 0; t < 5; t++) n.add(60, 270);
  n.gap(); ride(n, [[30, 270]], heart);
  expect(Math.abs(n.predict(150, 270, 180) - before)).toBeLessThan(3);
});
