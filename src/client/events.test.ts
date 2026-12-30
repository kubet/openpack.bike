import { expect, test } from "bun:test";
import { EVENT_OPENS_MS, eventCalendar, eventOpen, eventWhat, eventWhen, type RideEvent } from "./events";

const race: RideEvent = { id: "06gfktthd3aq5tq5skqqfrp8zm", map: "alpine_loop", kind: "race", distance: 20000, startAt: Date.UTC(2026, 9, 3, 18, 30), room: "tfq5hmq2bt", by: "Ana", riders: 4 };

test("a ride can be joined from ten minutes before its start until half an hour after", () => {
  expect(eventOpen(race, race.startAt - EVENT_OPENS_MS - 1)).toBe(false);
  expect(eventOpen(race, race.startAt - EVENT_OPENS_MS)).toBe(true);
  expect(eventOpen(race, race.startAt + 29 * 60000)).toBe(true);
  expect(eventOpen(race, race.startAt + 30 * 60000)).toBe(false);
});

test("its calendar file: an hour from the start in UTC, the link, a reminder ten minutes before, text escaped", () => {
  const ics = eventCalendar(race, "Race · 20 km · Alpine Loop, the long one", "https://openpack.app/?event=06gfk", Date.UTC(2026, 9, 2));
  const lines = ics.split("\r\n");
  expect(lines[0]).toBe("BEGIN:VCALENDAR");
  expect(lines).toContain("DTSTART:20261003T183000Z");
  expect(lines).toContain("DURATION:PT1H");
  expect(lines).toContain("URL:https://openpack.app/?event=06gfk");
  expect(lines).toContain("TRIGGER:-PT10M");
  expect(lines).toContain("SUMMARY:openpack · Race · 20 km · Alpine Loop\\, the long one");
  expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
});

test("what and when, in words", () => {
  expect(eventWhat(race, m => `${m / 1000} km`)).toBe("Race · 20 km");
  expect(eventWhat({ ...race, kind: "group", together: true }, String)).toBe("Group ride · together");
  const now = new Date(2026, 9, 2, 12, 0).getTime();
  // The time in the rider's own format (19:30, 7:30 PM…).
  expect(eventWhen(new Date(2026, 9, 2, 19, 30).getTime(), now)).toMatch(/^Today \S/);
  expect(eventWhen(new Date(2026, 9, 3, 7, 0).getTime(), now)).toMatch(/^Tomorrow \S/);
  expect(eventWhen(new Date(2026, 9, 10, 10, 0).getTime(), now)).not.toMatch(/^(Today|Tomorrow)/);
});

test("tomorrow is the next calendar day, on the eve of a clock change too", () => {
  const tz = process.env.TZ;
  process.env.TZ = "Europe/Belgrade";
  try {
    // 23:30 before the clocks go forward (a 23-hour day): 24 h on is already the day after.
    expect(eventWhen(new Date("2027-03-28T19:00:00+02:00").getTime(), new Date("2027-03-27T23:30:00+01:00").getTime())).toMatch(/^Tomorrow /);
    // The night they go back (a 25-hour day).
    expect(eventWhen(new Date("2026-10-26T07:00:00+01:00").getTime(), new Date("2026-10-25T00:30:00+02:00").getTime())).toMatch(/^Tomorrow /);
  } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
});
