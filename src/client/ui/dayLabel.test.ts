import { expect, test } from "bun:test";
import { dayLabel } from "./dayLabel";

test("a ride the day before a clock change's Monday is still Yesterday (a 23 or 25 hour Sunday)", () => {
  const tz = process.env.TZ;
  process.env.TZ = "Europe/Belgrade";
  try {
    for (const [ride, now] of [["2026-10-25T10:00", "2026-10-26T10:00"], ["2026-03-29T10:00", "2026-03-30T10:00"], ["2026-10-24T10:00", "2026-10-25T10:00"]])
      expect(dayLabel(new Date(ride).getTime(), new Date(now).getTime())).toBe("Yesterday");
    expect(dayLabel(new Date("2026-10-26T00:30").getTime(), new Date("2026-10-26T23:30").getTime())).toBe("Today");
  } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
});
