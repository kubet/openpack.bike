import { expect, test } from "bun:test";
import { rideDays } from "./rideDays";
import { startOfDay } from "./dayLabel";

const at = (day: number, hour: number) => new Date(2026, 9, day, hour).getTime();
// A kept ride began at `hour` (its first second) and was saved `savedMin` minutes later.
const kept = (id: string, day: number, hour: number, savedMin = 30) => ({ id, savedAt: at(day, hour) + savedMin * 60_000, samples: [{ t: at(day, hour) }] });
const onAccount = (id: string, clientId: string, day: number, hour: number) => ({ id, clientId, startedAt: at(day, hour) });

test("the account's rides from other devices are in their day with the kept ones, newest first; a ride in both once, as kept", () => {
  const days = rideDays(
    // (Kept rides come newest first; the account's in any order.)
    [kept("evening", 12, 18), kept("morning", 12, 9), kept("yesterday", 11, 7)],
    [onAccount("s-older", "phone-2", 10, 8), onAccount("s-afternoon", "phone-1", 12, 15), onAccount("s-evening", "evening", 12, 17)],
  );
  const read = days.map(([day, rows]) => [day, rows.map(r => r.kept ? `kept ${r.ride.id}` : `account ${r.ride.id}`)]);
  expect(read).toEqual([
    // Same day, mixed, in time order; the evening ride (kept here and on the account) once, kept.
    [startOfDay(at(12, 0)), ["kept evening", "account s-afternoon", "kept morning"]],
    [startOfDay(at(11, 0)), ["kept yesterday"]],
    // A day with no ride kept here: the account's ride has its own day, not a list of its own.
    [startOfDay(at(10, 0)), ["account s-older"]],
  ]);
});

test("only the account's rides (a new browser): by day all the same", () => {
  const days = rideDays([], [onAccount("a", "x", 3, 9), onAccount("b", "y", 5, 9), onAccount("c", "z", 5, 20)]);
  expect(days.map(([day, rows]) => [day, rows.map(r => r.ride.id)])).toEqual([[startOfDay(at(5, 0)), ["c", "b"]], [startOfDay(at(3, 0)), ["a"]]]);
});

// Started Sunday 23:40, saved Monday 00:25: Sunday's ride at 23:40 (as the account and the week have
// it), not Monday's at 00:25. One with no seconds has only its save.
test("a kept ride is listed by when it began, not when it was saved", () => {
  const late = { id: "late", savedAt: new Date(2026, 9, 12, 0, 25).getTime(), samples: [{ t: new Date(2026, 9, 11, 23, 40).getTime() }] };
  const days = rideDays([late, { id: "empty", savedAt: at(12, 9), samples: [] }], []);
  expect(days.map(([day, rows]) => [day, rows.map(r => [r.ride.id, r.at])])).toEqual([
    [startOfDay(at(12, 0)), [["empty", at(12, 9)]]],
    [startOfDay(at(11, 0)), [["late", new Date(2026, 9, 11, 23, 40).getTime()]]],
  ]);
});
