import { describe, expect, test } from "bun:test";
import { MARK_GAP, segmentMarks } from "./segmentMarks";

const brief = (marks: ReturnType<typeof segmentMarks>) => marks.map(m => `${m.s} ${m.role} ${m.kind}`);

describe("segmentMarks", () => {
  test("a loop: a start and an end per segment, none on the route's line or crowding another", () => {
    const marks = segmentMarks({ length: 3000, closed: true, segments: [
      { id: "line", name: "Harbour Line", kind: "sprint", startS: 0, endS: 500 },
      { id: "kick", name: "Quay Kick", kind: "kom", startS: 1000, endS: 1250 },
      { id: "close", name: "Close", kind: "sprint", startS: 1270, endS: 2000 },
      // Ends just short of the line, across the loop's seam from it.
      { id: "late", name: "Late", kind: "sprint", startS: 2600, endS: 2985 },
    ] });
    expect(brief(marks)).toEqual(["500 end sprint", "1000 start kom", "1250 end kom", "2000 end sprint", "2600 start sprint"]);
    for (const a of marks) for (const b of marks) if (a !== b) expect(Math.abs(a.s - b.s)).toBeGreaterThanOrEqual(MARK_GAP);
  });

  test("a long climb paints no kilometres on the road (the grade card says them, readable)", () => {
    const marks = segmentMarks({ length: 18100, closed: false, segments: [{ id: "top", name: "The Summit", kind: "kom", startS: 5000, endS: 8020 }] });
    expect(brief(marks)).toEqual(["5000 start kom", "8020 end kom"]);
  });

  test("a climb's hairpins are numbered down to its top, the last one 1; none outside a climb", () => {
    const marks = segmentMarks({ length: 18100, closed: false, segments: [{ id: "top", name: "The Summit", kind: "kom", startS: 5000, endS: 17800 }],
      hairpins: [4000, 5600, 6400, 7300, 8100, 9100, 10200] });
    expect(marks.filter(m => m.role === "hairpin").map(m => `${m.s} ${m.label}`)).toEqual(["5600 6", "6400 5", "7300 4", "8100 3", "9100 2", "10200 1"]);
  });
});
