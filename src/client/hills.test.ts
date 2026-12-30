import { expect, test } from "bun:test";
import { hillNow, routeHills } from "./hills";

// A 4 km loop: flat to 1 km, a 250 m kick at 3.5 % (8.75 m), flat, a 1 km climb at 6 %, then down
// it at 4 % (1.5 km) to the start; a bump of 1 m on the flat counts for nothing.
const heightAt = (s: number) => {
  const x = ((s % 4000) + 4000) % 4000;
  if (x < 1000) return 100 + (x > 400 && x < 450 ? 1 : 0);
  if (x < 1250) return 100 + (x - 1000) * .035;
  if (x < 1500) return 108.75;
  if (x < 2500) return 108.75 + (x - 1500) * .06;
  return Math.max(100, 168.75 - (x - 2500) * .04);
};

test("the road's hills: a short kick, a climb and its descent; no bump of a metre", () => {
  const hills = routeHills(heightAt, 4000, true);
  const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;
  expect(hills.length).toBe(3);
  expect(near(hills[0].startS, 1000, 75) && near(hills[0].endS, 1250, 75) && near(hills[0].gain, 8.75, 2)).toBe(true);
  expect(near(hills[1].startS, 1500, 75) && near(hills[1].endS, 2500, 75) && near(hills[1].gain, 60, 2)).toBe(true);
  expect(hills[2].gain < -60).toBe(true);
});

test("where the rider stands: the next hill, on one (to its top or bottom, the height left, how much done)", () => {
  const hills = routeHills(heightAt, 4000, true);
  const next = hillNow(hills, 700, 4000, true, heightAt);
  expect(next?.state === "next" && Math.abs(next.in - 300) < 80 && next.hill.gain > 0).toBe(true);
  const on = hillNow(hills, 2000, 4000, true, heightAt);
  expect(on?.state === "on" && Math.abs(on.toGo - 500) < 80 && Math.abs(on.left - 30) < 4 && Math.abs(on.done - .5) < .1).toBe(true);
  const down = hillNow(hills, 3000, 4000, true, heightAt);
  // (From 3,000 m the descent drops 48.75 m more to the start's 100 m.)
  expect(down?.state === "on" && down.hill.gain < 0 && Math.abs(down.left - 48.75) < 4).toBe(true);
  // A point-to-point road's hills don't wrap: past the last, nothing.
  const p2p = routeHills(s => Math.min(s, 1000) * .05, 3000, false);
  expect(p2p.length).toBe(1);
  expect(hillNow(p2p, 2500, 3000, false, s => Math.min(s, 1000) * .05)).toBeNull();
});

test("a hill runs from its real foot to its real top: not the easier road read into it at either end", () => {
  // Flat to 1 km, a 250 m kick at 6 %, flat again (it began 75 m early, at 0 %, its bar at 23 % at the foot).
  const kick = (s: number) => s < 1000 ? 0 : s < 1250 ? (s - 1000) * .06 : 15;
  const [h] = routeHills(kick, 3000, false);
  expect(Math.abs(h.startS - 1000) <= 25 && Math.abs(h.endS - 1250) <= 25).toBe(true);
  expect(hillNow([h], 950, 3000, false, kick)?.state).toBe("next");
  // A climb that eases to 0.5 % over its last 100 m tops out where the climbing ends ("TO TOP 100 m ↑ 0 m").
  const eases = (s: number) => s < 500 ? s * .06 : s < 600 ? 30 + (s - 500) * .005 : 30.5;
  expect(Math.abs(routeHills(eases, 2000, false)[0].endS - 500) <= 25).toBe(true);
  // A kick that counts on its whole run (8.6 m, soft at both ends) still counts, shown from where it
  // steepens: 7.6 m (trimmed first, Harbour Crit's kick fell under 8 m and its card went blank).
  const soft = (s: number) => s < 1000 ? 0 : s < 1050 ? (s - 1000) * .01 : s < 1280 ? .5 + (s - 1050) * .033 : s < 1330 ? 8.09 + (s - 1280) * .01 : 8.59;
  const [k] = routeHills(soft, 3000, false);
  expect(Math.abs(k.startS - 1050) <= 25 && Math.abs(k.gain - 7.6) < .6).toBe(true);
  // Over a sharp crest the descent drops all its 32 m (it began 25 m before the top: 30).
  const crest = (s: number) => s < 400 ? s * .08 : Math.max(0, 32 - (s - 400) * .08);
  const down = routeHills(crest, 1500, false).find(x => x.gain < 0)!;
  expect(Math.abs(down.gain + 32) < 1).toBe(true);
});

test("in a race the road ends at the line: a hill over it ends there, one past it isn't coming", () => {
  const hills = routeHills(heightAt, 4000, true);
  // On the 6 % climb at 2 km with the line 200 m on: 200 m and 12 m to go, not 500 m and 30 m.
  const on = hillNow(hills, 2000, 4000, true, heightAt, 200);
  expect(on?.state === "on" && Math.abs(on.toGo - 200) < 1 && Math.abs(on.left - 12) < 1).toBe(true);
  // The kick 300 m on, past a line 200 m away: nothing coming.
  expect(hillNow(hills, 700, 4000, true, heightAt, 200)).toBeNull();
  expect(hillNow(hills, 700, 4000, true, heightAt, 400)?.state).toBe("next");
  expect(hillNow(hills, 2000, 4000, true, heightAt, 0)).toBeNull();
});
