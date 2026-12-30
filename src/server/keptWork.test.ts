import { expect, test } from "bun:test";
import { KeptWork } from "./keptWork";
import { Pace } from "./routePlanner";

test("kept work: the last asked stay, the least recently asked go first past the count", async () => {
  let made = 0;
  const kept = new KeptWork<string>(2, null), make = (k: string) => () => { made++; return k.toUpperCase(); };
  await kept.get("a", () => true, make("a")); await kept.get("b", () => true, make("b"));
  await kept.get("a", () => true, make("a")); // asked again: now the newest
  await kept.get("c", () => true, make("c")); // b goes, not a
  expect(made).toBe(3);
  expect(await kept.get("a", () => true, make("a"))).toBe("A");
  expect(made).toBe(3);
  await kept.get("b", () => true, make("b"));
  expect(made).toBe(4);
  expect(kept.size).toBe(2);
  // A value that no longer holds is made again.
  expect(await kept.get("b", () => false, () => "B2")).toBe("B2");
});

test("kept work: new work is paced between everyone, kept values still served; our own asks unpaced", async () => {
  const kept = new KeptWork<number>(100, new Pace(0, 2));
  expect(await kept.get("r1", () => true, () => 1)).toBe(1);
  expect(await kept.get("r2", () => true, () => 2)).toBe(2);
  expect(await kept.get("r3", () => true, () => 3)).toBeUndefined();
  expect(await kept.get("r1", () => true, () => 9)).toBe(1);
  expect(await kept.get("r3", () => true, () => 3, false)).toBe(3);
});

test("a day's pace: 40 new routes from one address, then about one every 36 minutes", () => {
  const day = new Pace(40 / 86_400, 40), t0 = 1_800_000_000_000;
  for (let i = 0; i < 40; i++) expect(day.take("203.0.113.9", t0 + i * 10_000)).toBe(true);
  expect(day.take("203.0.113.9", t0 + 400_000)).toBe(false);
  expect(day.take("198.51.100.4", t0 + 400_000)).toBe(true);
  expect(day.take("203.0.113.9", t0 + 400_000 + 36 * 60_000)).toBe(true);
});
