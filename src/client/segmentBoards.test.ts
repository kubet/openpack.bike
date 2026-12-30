import { expect, test } from "bun:test";
import { accountBests, boardFor, historyLine, lapClock, placeLine, type Board } from "./segmentBoards";

test("which board a segment's official time counts on, or why on none", () => {
  expect(boardFor({ id: "s", ms: 1, verdict: "verified" })).toEqual({ cat: "trainer" });
  // Ridden lighter than the week's weight: verified, the rider's own, on no board (and why).
  expect(boardFor({ id: "s", ms: 1, verdict: "verified", lighter: true })).toEqual({ none: "Lighter than your weight this week (a lower one counts after 7 days)." });
  // The keyboard is for play: on no board.
  expect(boardFor({ id: "s", ms: 1, cat: "kb", verdict: "unmeasured" })).toEqual({ none: "the keyboard is for play" });
  expect(boardFor({ id: "s", ms: 1, verdict: "estimated" })).toEqual({ none: "power estimated from wheel speed" });
  expect(boardFor({ id: "s", ms: 1, verdict: "unmeasured" })).toEqual({ none: "too little measured power" });
  expect(boardFor({ id: "s", ms: 1, verdict: "flagged", flag: "Power was set by hand, not measured." })).toEqual({ none: "Power was set by hand, not measured." });
  expect(boardFor({ id: "s", ms: 1, cat: "kb", verdict: "flagged", flag: "Rode 12 s on a trainer in the keyboard category." })).toEqual({ none: "the keyboard is for play" });
});

test("your place on the day's board, and who is fastest when it isn't you", () => {
  const clock = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  const board: Board = { rows: [{ rank: 1, name: "Ana", ms: 61200, at: 0 }, { rank: 2, name: "Ben", ms: 62500, at: 0, you: true }], riders: 12, you: { rank: 2, name: "Ben", ms: 62500, at: 0, you: true } };
  expect(placeLine(board, clock, false)).toBe("2nd of 12 today · fastest 61.2s Ana");
  expect(placeLine({ ...board, rows: [board.rows[1]], you: { ...board.you!, rank: 1 } }, clock, true)).toBe("1st of 12 today on the keyboard");
  expect(placeLine({ rows: [], riders: 0 }, clock, false)).toBeNull();
});

test("your efforts in a line: best and last, each with its power and drafting when known", () => {
  const e = (ms: number, avgW?: number, draftPct?: number) => ({ segment: "s", cat: "trainer" as const, ms, at: 0, ...(avgW ? { avgW } : {}), ...(draftPct !== undefined ? { draftPct } : {}) });
  expect(historyLine([], lapClock)).toBeNull();
  expect(historyLine([e(61000, 395.4, 4)], lapClock)).toBe("You: 1:01.0 at 395 W, 4% drafting");
  expect(historyLine([e(63000, 380, 0), e(58000, 410, 62), e(60000)], lapClock)).toBe("You, 3 times: best 0:58.0 at 410 W, 62% drafting · last 1:03.0 at 380 W, 0% drafting");
  expect(historyLine([e(58000), e(60000)], lapClock)).toBe("You, 2 times: best 0:58.0");
});

test("the account's bests to beat: trainer times only (a keyboard time is play, never a record)", () => {
  const bests = accountBests([
    { segment: "kom", cat: "kb", ms: 540_000, at: 3 },
    { segment: "kom", cat: "trainer", ms: 760_000, at: 2 },
    { segment: "kom", cat: "trainer", ms: 785_000, at: 1 },
    { segment: "sprint", cat: "kb", ms: 30_000, at: 1 },
  ]);
  expect([...bests]).toEqual([["kom", [760_000, 785_000]]]);
});
