import { expect, test } from "bun:test";
import { bestsLine, powerBests } from "./powerBests";
import type { RideSample } from "./world/fitExport";

/** A ride a second a sample: `blocks` of [seconds, watts]. */
const ride = (blocks: [number, number][], o: { estimated?: boolean; keyboard?: boolean } = {}) => {
  const samples: RideSample[] = [];
  let t = 0;
  for (const [n, w] of blocks) for (let i = 0; i < n; i++) samples.push({ t: (t++) * 1000, d: t * 9, alt: 0, ...(o.keyboard ? { sp: w } : { p: w }) } as RideSample);
  return { samples, ...(o.estimated ? { estimated: true } : {}) };
};
const usual = ride([[600, 200], [300, 300], [1200, 250]]);

test("a best at 5 and 20 minutes, said once 3 earlier rides held them, the longest first", () => {
  const bests = powerBests(ride([[600, 200], [300, 312], [1200, 256]]), [usual, usual, usual]);
  // 20 min: the 312 W five and 15 at 256 W (270) against 300 W and 250 W (262.5, 263).
  expect(bests.map(b => [b.seconds, b.watts, b.by])).toEqual([[1200, 270, 7], [300, 312, 12], [60, 312, 12]]);
  expect(bestsLine(bests)).toBe("New bests: 20 min 270 W (+7), 5 min 312 W (+12)");
  expect(bestsLine(bests.slice(1, 2))).toBe("New best 5 min: 312 W, 12 W over your old");
});

test("nothing to say: too few earlier rides, no gain, estimated or keyboard power", () => {
  const better = ride([[600, 200], [300, 320], [1200, 260]]);
  expect(powerBests(better, [usual, usual])).toEqual([]);
  expect(powerBests(usual, [usual, usual, usual])).toEqual([]);
  expect(powerBests({ ...better, estimated: true }, [usual, usual, usual])).toEqual([]);
  expect(powerBests(ride([[600, 200], [300, 320], [1200, 260]], { keyboard: true }), [usual, usual, usual])).toEqual([]);
  // Earlier rides on estimated power don't count as earlier rides.
  expect(powerBests(better, [usual, usual, { ...usual, estimated: true }])).toEqual([]);
  expect(bestsLine([])).toBeNull();
});

test("signed in: the account's bests from every device are a bar too, its nearest shorter point where it has no exact one", () => {
  const better = ride([[600, 200], [300, 312], [1200, 256]]);
  // Two rides here aren't enough alone; the account's 8 are. Its 5 min best (305 W) is beaten; its
  // best at 1176 s (275 W, the point under 20 min) isn't by 270 W.
  const account = { rides: 8, curve: [{ s: 60, w: 330 }, { s: 300, w: 305 }, { s: 1176, w: 275 }, { s: 1224, w: 268 }] };
  expect(powerBests(better, [usual, usual], account).map(b => [b.seconds, b.by])).toEqual([[300, 7]]);
  expect(powerBests(better, [usual, usual]).length).toBe(0);
});
