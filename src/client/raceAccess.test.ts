import { expect, test } from "bun:test";
import { onMeasuredPower, outAtTheGun, raceNeed } from "./raceAccess";

test("a race needs an account first, then measured power", () => {
  expect(raceNeed(false, false)).toBe("account");
  expect(raceNeed(false, true)).toBe("account");
  expect(raceNeed(true, false)).toBe("power");
  expect(raceNeed(true, true)).toBeNull();
});

test("measured power: the trainer input with a power source that measures, not a basic trainer's estimate", () => {
  expect(onMeasuredPower("trainer", "kickr", false)).toBe(true);
  expect(onMeasuredPower("trainer", "fluid", true)).toBe(false);
  expect(onMeasuredPower("keyboard", "kickr", false)).toBe(false);
  expect(onMeasuredPower("trainer", null, false)).toBe(false);
});

// Out at the gun (a trainer paired but giving no reading: the rooms keep a reading at the start), and
// told so: the race under way without you, or called off with you alone in it. Leaving before is not.
test("out at the gun: in the countdown, then the race going on without you or called off", () => {
  const race = (phase: "countdown" | "racing", ids: string[], id = 7) => ({ id, phase, distance: 1200, startS: 0, host: "me", startAt: 10_000, entrants: ids.map(e => ({ id: e, name: e, origin: 0, offset: 0 })) }) as never;
  const counting = race("countdown", ["me", "pack-0"]);
  expect(outAtTheGun(counting, null, "me", 10_000)).toBe(true);
  expect(outAtTheGun(counting, race("racing", ["pack-0"]), "me", 10_050)).toBe(true);
  expect(outAtTheGun(counting, race("racing", ["me", "pack-0"]), "me", 10_050)).toBe(false);
  expect(outAtTheGun(counting, null, "me", 4_000)).toBe(false);
  expect(outAtTheGun(counting, race("countdown", ["pack-0"]), "me", 4_000)).toBe(false);
  expect(outAtTheGun(race("countdown", ["pack-0"]), null, "me", 10_000)).toBe(false);
  expect(outAtTheGun(counting, race("countdown", ["me"], 8), "me", 10_000)).toBe(false);
  // Left on purpose in the countdown's last moment (alone in it, the race is called off): not out.
  expect(outAtTheGun(counting, null, "me", 9_700, 7)).toBe(false);
  expect(outAtTheGun(counting, null, "me", 9_700, 6)).toBe(true);
});
