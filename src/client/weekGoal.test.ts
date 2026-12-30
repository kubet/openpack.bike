import { expect, test } from "bun:test";
import { cleanGoal, hoursText, weekLine, weekRidden, weekRides, weekStart, weekTicker } from "./weekGoal";

const at = (day: number, h = 0, m = 0) => new Date(2026, 9, day, h, m).getTime(); // October 2026: the 5th a Monday

test("the week runs from Monday 00:00 in the rider's own time", () => {
  expect(weekStart(at(7, 0, 30))).toBe(at(5));
  expect(weekStart(at(11, 23, 59))).toBe(at(5));
  expect(weekStart(at(12))).toBe(at(12));
  // Sunday night's ride is last week's; Monday's first minutes are this week's.
  expect(weekRidden([{ at: at(4, 23), s: 3600 }, { at: at(5, 0, 10), s: 1800 }, { at: at(7, 18), s: 3600 }], at(7, 20))).toBe(5400);
  expect(weekRidden(undefined, at(7))).toBe(0);
});

test("the week against its goal, in words; the home's line in capitals with a streak", () => {
  expect(hoursText(7800)).toBe("2 h 10");
  expect(hoursText(14400)).toBe("4 h");
  expect(hoursText(2700)).toBe("45 min");
  expect(weekLine(7800, 4)).toBe("2 h 10 of 4 h · 1 h 50 to go");
  expect(weekLine(15600, 4)).toBe("Goal met ✓ · 4 h 20 of 4 h");
  expect(weekLine(14390, 4)).toBe("Goal met ✓ · 4 h of 4 h");
  expect(weekTicker(7800, 4, 3)).toBe("2 H 10 OF 4 H · 1 H 50 TO GO · 3-WEEK STREAK");
  expect(weekTicker(3000, null, 1)).toBe("50 MIN THIS WEEK");
  expect(weekTicker(0, null, 6)).toBeNull();
  expect(weekTicker(0, 6)).toBe("6 H TO GO");
});

test("a goal is 1 to 30 hours in half hours; anything else is none", () => {
  expect(cleanGoal("4")).toBe(4);
  expect(cleanGoal(3.3)).toBe(3.5);
  for (const v of ["none", "", "0", "100", null, undefined, "x"]) expect(cleanGoal(v)).toBeNull();
});

// The Rides card's week is the weekly goal's: the account's pedalled rides (GET /me's week, from any
// device; the keyboard's are never in it), counted and summed from Monday; a guest has none.
test("the card's week: the weekly goal's rides, counted, and their time", () => {
  const week = [{ at: at(4, 23), s: 3600 }, { at: at(5, 0, 10), s: 1800 }, { at: at(7, 18), s: 4200 }];
  expect(weekRides(week, at(7, 20))).toEqual({ rides: 2, s: 6000 });
  expect(weekRides(week, at(7, 20)).s).toBe(weekRidden(week, at(7, 20)));
  expect(weekRides(undefined, at(7))).toEqual({ rides: 0, s: 0 });
});
