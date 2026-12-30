import { expect, test } from "bun:test";
import { LATE_MS, OFFICIAL_WAIT_MS, SegmentOfficials } from "./segmentOfficials";

const verified = { id: "sprint", ms: 31_240, verdict: "verified" as const };

test("in a room, a segment's record goes by the room's official time and verdict, in either order", () => {
  const s = new SegmentOfficials();
  // The ride's end first (its clock 30.1 s), the room's word a trip later.
  expect(s.ended("sprint", 30_100, true, 1000, true)).toBeNull();
  expect(s.official(verified, 1150)).toEqual({ id: "sprint", ms: 31_240, counts: true, room: verified });
  // The room's word first.
  expect(s.official({ ...verified, ms: 40_000 }, 5000)).toBeNull();
  expect(s.ended("sprint", 39_800, true, 5100, true)).toMatchObject({ id: "sprint", ms: 40_000, counts: true });
});

// Ridden lighter than the week's weight: on no board, but the rider's own record (an honest weight
// lost this week denied every record for 7 days).
test("a time ridden lighter than the week's weight is still the rider's record", () => {
  const s = new SegmentOfficials();
  s.ended("sprint", 30_000, true, 0, true);
  expect(s.official({ ...verified, lighter: true }, 100)?.counts).toBe(true);
});

// Kept together (the group's pull in the time), flagged (a 2700 W glitch), estimated or on the
// keyboard: timed, but no record, whatever this browser's measured share said.
test("a towed, flagged, estimated or keyboard effort is no record", () => {
  const s = new SegmentOfficials();
  for (const word of [{ ...verified, towed: true as const }, { ...verified, verdict: "flagged" as const, flag: "Power over 2,600 W." }, { ...verified, verdict: "estimated" as const }, { ...verified, cat: "kb" as const, verdict: "unmeasured" as const }]) {
    expect(s.ended("sprint", 30_000, true, 0, true)).toBeNull();
    expect(s.official(word, 100)?.counts).toBe(false);
  }
});

test("the room's silence: still in it, the room didn't time it; off it, the ride's own rule", () => {
  const s = new SegmentOfficials();
  expect(s.ended("kom", 200_000, true, 0, true)).toBeNull();
  expect(s.expired(OFFICIAL_WAIT_MS, true)).toEqual([]);
  expect(s.expired(OFFICIAL_WAIT_MS + 1, true)).toEqual([{ id: "kom", ms: 200_000, counts: false }]);
  s.ended("kom", 200_000, true, 0, true);
  expect(s.expired(OFFICIAL_WAIT_MS + 1, false)).toEqual([{ id: "kom", ms: 200_000, counts: true }]);
  // Off a room: at once, by the ride's own rule.
  expect(s.ended("kom", 190_000, true, 0, false)).toEqual({ id: "kom", ms: 190_000, counts: true });
  expect(s.ended("kom", 190_000, false, 0, false)).toEqual({ id: "kom", ms: 190_000, counts: false });
  // A word too old for an end crossed later is let go.
  expect(s.official(verified, 0)).toBeNull();
  s.expired(OFFICIAL_WAIT_MS + 1, true);
  expect(s.ended("sprint", 30_000, true, OFFICIAL_WAIT_MS + 2, true)).toBeNull();
});

// A trip of seconds: the end was said without the room's word (no record); the word, a few
// seconds later, still counts: its time, and a record if it is one (it was on the board).
test("the room's word late for an end already said still counts", () => {
  const s = new SegmentOfficials();
  s.ended("sprint", 30_000, true, 0, true);
  expect(s.expired(OFFICIAL_WAIT_MS + 1, true)).toEqual([{ id: "sprint", ms: 30_000, counts: false }]);
  expect(s.official(verified, 3500)).toEqual({ id: "sprint", ms: 31_240, counts: true, room: verified, late: true });
  // Once only; and not when far later.
  expect(s.official(verified, 3600)).toBeNull();
  s.ended("kom", 30_000, true, 10_000, true);
  s.expired(10_000 + OFFICIAL_WAIT_MS + 1, true);
  s.expired(10_000 + OFFICIAL_WAIT_MS + LATE_MS + 2, true);
  expect(s.official({ ...verified, id: "kom" }, 10_000 + OFFICIAL_WAIT_MS + LATE_MS + 3)).toBeNull();
});

test("the room's word in before a drop still decides the end crossed off the room", () => {
  const s = new SegmentOfficials();
  expect(s.official({ ...verified, towed: true }, 0)).toBeNull();
  expect(s.ended("sprint", 30_000, true, 500, false)).toMatchObject({ ms: 31_240, counts: false });
});
