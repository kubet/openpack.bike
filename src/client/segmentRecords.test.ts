import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mergeBests, rankWords, recordCount, recordEffort, rideSegments, segmentBests } from "./segmentRecords";

const store = new Map<string, string>(), original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)), removeItem: (k: string) => void store.delete(k), clear: () => store.clear(), key: () => null, length: 0 } });
afterAll(() => { if (original) Object.defineProperty(globalThis, "localStorage", original); else delete (globalThis as { localStorage?: unknown }).localStorage; });

describe("segmentRecords", () => {
  beforeEach(() => store.clear());

  test("the first effort is a record; later ones rank among the three best, slower ones not at all", () => {
    expect(recordEffort("harbour_crit", "quay_kick", 70_000)).toBe(1);
    expect(recordEffort("harbour_crit", "quay_kick", 75_000)).toBe(2);
    expect(recordEffort("harbour_crit", "quay_kick", 68_000)).toBe(1);
    expect(recordEffort("harbour_crit", "quay_kick", 72_000)).toBe(3);
    expect(recordEffort("harbour_crit", "quay_kick", 80_000)).toBe(0);
    expect(segmentBests("harbour_crit", "quay_kick")).toEqual([68_000, 70_000, 72_000]);
    // Each segment and route on its own.
    expect(segmentBests("harbour_crit", "harbour_line")).toEqual([]);
  });

  test("a tie with a kept time ranks behind it, to the tenth the clock shows", () => {
    recordEffort("r", "s", 60_000);
    expect(recordEffort("r", "s", 60_000)).toBe(2);
    recordEffort("q", "s", 39_520);
    expect(recordEffort("q", "s", 39_480)).toBe(2);
    expect(recordEffort("q", "s", 39_400)).toBe(1);
  });

  test("the best kept before the three best starts the list", () => {
    store.set("op:seg:harbour_crit:quay_kick", "71000");
    expect(segmentBests("harbour_crit", "quay_kick")).toEqual([71_000]);
    expect(recordEffort("harbour_crit", "quay_kick", 73_000)).toBe(2);
  });

  test("times ridden elsewhere join the best kept here, each shown time once", () => {
    recordEffort("r", "s", 70_000);
    // 70 250 is the 70 000 effort as the room timed it.
    mergeBests("r", "s", [65_000, 70_250, 90_000, 72_000]);
    expect(segmentBests("r", "s")).toEqual([65_000, 70_000, 72_000]);
    expect(recordEffort("r", "s", 66_000)).toBe(2);
  });

  test("in words", () => {
    expect([1, 2, 3, 0, undefined].map(rankWords)).toEqual(["personal record", "2nd best", "3rd best", null, null]);
  });
});

describe("rideSegments", () => {
  test("each segment once, in the order ridden: how often, the best time, the best place reached", () => {
    const efforts = [
      { id: "line", name: "Harbour Line", ms: 41_000, rank: 0 },
      { id: "kick", name: "Quay Kick", ms: 75_000, rank: 2 },
      { id: "line", name: "Harbour Line", ms: 40_000, rank: 1 },
      { id: "kick", name: "Quay Kick", ms: 72_000, rank: 3 },
    ];
    expect(rideSegments(efforts)).toEqual([
      { id: "line", name: "Harbour Line", count: 2, bestMs: 40_000, rank: 1 },
      { id: "kick", name: "Quay Kick", count: 2, bestMs: 72_000, rank: 2 },
    ]);
    expect(recordCount(efforts)).toBe(1);
    expect(recordCount(undefined)).toBe(0);
  });
  test("the time beside a place is a placed effort's: a faster one that wasn't (the keyboard, towed) isn't the record", () => {
    const efforts = [{ id: "kom", name: "Climb", ms: 270_000, rank: 0 }, { id: "kom", name: "Climb", ms: 300_000, rank: 1 }];
    expect(rideSegments(efforts)).toEqual([{ id: "kom", name: "Climb", count: 2, bestMs: 300_000, rank: 1 }]);
    // None placed: the best time, and no place.
    expect(rideSegments([{ id: "s", name: "S", ms: 50_000, rank: 0 }, { id: "s", name: "S", ms: 48_000, rank: 0 }])).toEqual([{ id: "s", name: "S", count: 2, bestMs: 48_000, rank: 0 }]);
  });
});

// Two efforts 0.2 s apart here were merged into one by the account's same two times: a later 30.5
// was then told "2nd best". Each account time is one effort here.
test("an account's times match one effort each here", async () => {
  const { mergeBests, segmentBests } = await import("./segmentRecords");
  localStorage.setItem("op:segTop:merge-route:sprint", JSON.stringify([30000, 30200, 31000]));
  mergeBests("merge-route", "sprint", [30000, 30200]);
  expect(segmentBests("merge-route", "sprint")).toEqual([30000, 30200, 31000]);
  mergeBests("merge-route", "sprint", [29900, 32000]);
  expect(segmentBests("merge-route", "sprint")).toEqual([29900, 30200, 31000]);
  // The account's newest first: each pairs with its own effort, not the first one near it.
  localStorage.setItem("op:segTop:merge-route:kom", JSON.stringify([30000, 30250, 30500]));
  mergeBests("merge-route", "kom", [30250, 30500, 30000]);
  expect(segmentBests("merge-route", "kom")).toEqual([30000, 30250, 30500]);
});

// A segment bettered on two laps is one record, as the summary counts it ("2 PRs" in the history).
test("records are counted by segment", () => {
  expect(recordCount([{ id: "sprint", rank: 1 }, { id: "sprint", rank: 1 }, { id: "kom", rank: 2 }])).toBe(1);
});
