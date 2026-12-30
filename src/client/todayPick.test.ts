import { expect, test } from "bun:test";
import { mergeRides, todayPick } from "./todayPick";
import { dayKey } from "./todayPickState";
import type { LoggedRide } from "./world/rideLog";

// Sunday 4 October 2026, 18:00 local.
const now = new Date(2026, 9, 4, 18, 0).getTime(), H = 36e5;
const ride = (hoursAgo: number, o: Partial<LoggedRide> = {}): LoggedRide => ({ at: now - hoursAgo * H, route: "harbour_crit", title: "Harbour Crit", distance: 15000, time: 1800, climb: 20, power: 180, laps: 4, measured: 1, ftp: 250, np: 190, ...o });
/** An easy ride ten days back, so the history is past the cold start. */
const before = ride(240);

test("cold start: a steady 30 calibration ride, and a second before intervals (keyboard watts don't count)", () => {
  expect(todayPick([], now, 250)).toEqual({ goal: "steady", minutes: 30, reason: "No rides logged yet: Steady 30 today, to calibrate." });
  expect(todayPick([ride(30, { measured: 0, session: "coach-hard-30" })], now, 250).reason).toBe("No rides logged yet: Steady 30 today, to calibrate.");
  expect(todayPick([ride(30)], now, 250)).toEqual({ goal: "steady", minutes: 30, reason: "One ride logged so far: Steady 30 today, then Hard." });
});

test("48 h between hard days: the day after one, a shorter steady ride, saying which and how long ago", () => {
  expect(todayPick([ride(30, { session: "coach-hard-45", time: 2700 }), before], now, 250)).toEqual({ goal: "steady", minutes: 30, reason: "Yesterday's Hard 45: Steady 30 today, 48 h between hard days." });
  // Hard by its numbers counts too (NP 230 W over FTP 250: 0.92, 40 minutes).
  expect(todayPick([ride(20, { np: 230, time: 2400 }), before], now, 250).goal).toBe("steady");
});

test("two days on: intervals at the rider's usual length; the week's second may be All out, with a strap", () => {
  const rides = [ride(26), ride(75, { session: "coach-hard-30" }), ride(170, { session: "coach-steady-30" })];
  expect(todayPick(rides, now, 250, true)).toEqual({ goal: "allout", minutes: 30, reason: "Thursday's Hard 30, 3 days ago: All out 30 today." });
  expect(todayPick(rides, now, 250, false)).toEqual({ goal: "hard", minutes: 30, reason: "Thursday's Hard 30 was 3 days ago: Hard 30 today." });
  expect(todayPick([ride(26), ride(50)], now, 250).reason).toBe("No hard session in your recent rides: Hard 30 today.");
});

test("two hard sessions in 7 days: steady", () => {
  const busy = [ride(60, { session: "coach-allout-30" }), ride(110, { session: "coach-hard-30" })];
  expect(todayPick(busy, now, 250, true)).toEqual({ goal: "steady", minutes: 30, reason: "2 hard sessions in 7 days: Steady 30 today." });
});

test("days off: 4-7 no All out; 8-14 a steady ride first; over 14 two", () => {
  expect(todayPick([ride(5 * 24, { session: "coach-hard-30" }), ride(9 * 24, { session: "coach-hard-30" })], now, 250, true).goal).toBe("hard");
  expect(todayPick([ride(9 * 24, { session: "coach-hard-60" }), ride(12 * 24)], now, 250)).toEqual({ goal: "steady", minutes: 45, reason: "9 days since your last ride: Steady 45 to come back in." });
  expect(todayPick([ride(16 * 24), ride(20 * 24)], now, 250)).toEqual({ goal: "steady", minutes: 30, reason: "16 days since your last ride: Steady 30, twice before Hard." });
  expect(todayPick([ride(26), ride(26 + 17 * 24), ride(30 + 17 * 24)], now, 250)).toEqual({ goal: "steady", minutes: 30, reason: "Back after 17 days: Steady 30 once more before Hard." });
  // The second ride back: intervals again.
  expect(todayPick([ride(26), ride(75), ride(75 + 17 * 24)], now, 250).goal).toBe("hard");
});

test("an account's rides from other devices count, and one ride logged both ways counts once", () => {
  const local = [ride(26)], account = [{ at: now - 26 * H + 4 * 60e3, time: 1800, np: 200, ftp: 250, measured: 1 }, { at: now - 30 * H, time: 2700, np: 230, ftp: 250, measured: 1, session: "coach-hard-45" }];
  const merged = mergeRides(local, account);
  expect(merged.length).toBe(2);
  expect(merged[0].route).toBe("harbour_crit");
  // The Hard ridden on the laptop yesterday makes the phone's pick steady too.
  expect(todayPick(merged, now, 250).reason).toBe("Yesterday's Hard 45: Steady 30 today, 48 h between hard days.");
});

test("one pick all day: the spacing is read at noon, so morning and evening agree; a ride saved today moves it", () => {
  const morning = new Date(2026, 9, 4, 7, 0).getTime(), evening = new Date(2026, 9, 4, 22, 0).getTime();
  // A Hard on Friday at 14:00: 46 h before Sunday noon (steady), 56 h before Sunday evening.
  const rides = [ride(0, { at: new Date(2026, 9, 2, 14, 0).getTime(), session: "coach-hard-30" }), before];
  expect(todayPick(rides, morning, 250)).toEqual(todayPick(rides, evening, 250));
  expect(todayPick(rides, evening, 250).goal).toBe("steady");
  // Ridden hard this morning: the evening's pick is steady and says so.
  expect(todayPick([ride(0, { at: morning + 36e5, session: "coach-hard-30" }), ride(72)], evening, 250).reason).toBe("Today's Hard 30: Steady 30 today, 48 h between hard days.");
});

test("tomorrow's, as the ride summary says it: today's Hard means steady tomorrow; the same pick tomorrow's home shows", () => {
  const rides = [ride(1, { session: "coach-hard-30" }), ride(74)];
  expect(todayPick(rides, now, 250, false, 1)).toEqual({ goal: "steady", minutes: 30, reason: "Today's Hard 30: Steady 30 tomorrow, 48 h between hard days." });
  const tomorrow = now + 24 * H;
  expect(todayPick(rides, tomorrow, 250).goal).toBe(todayPick(rides, now, 250, false, 1).goal);
  // After an easy ride with the last Hard three days back: Hard tomorrow.
  expect(todayPick([ride(1), ride(74, { session: "coach-hard-30" })], now, 250, false, 1).reason).toBe("Thursday's Hard 30 was 3 days ago: Hard 30 tomorrow.");
});


test("the rider's word: flat legs today turn a hard pick steady; flat 3 of the last 5 days, a short steady; never up", () => {
  const rides = [ride(72, { session: "coach-hard-45", time: 2700 }), before], day = (hoursAgo: number) => dayKey(now - hoursAgo * H);
  expect(todayPick(rides, now, 250).goal).toBe("hard");
  expect(todayPick(rides, now, 250, false, 0, [day(0)])).toEqual({ goal: "steady", minutes: 30, reason: "Flat legs today: Steady 30 today, no hard session." });
  expect(todayPick(rides, now, 250, false, 0, [day(0), day(24), day(72)])).toEqual({ goal: "steady", minutes: 20, reason: "Flat legs 3 of the last 5 days: Steady 20 today." });
  // Flat on other days only: today's pick stands; a steady pick stays as it is.
  expect(todayPick(rides, now, 250, false, 0, [day(24), day(48)]).goal).toBe("hard");
  const steady = todayPick([ride(20, { session: "coach-hard-45", time: 2700 }), before], now, 250);
  expect(todayPick([ride(20, { session: "coach-hard-45", time: 2700 }), before], now, 250, false, 0, [day(0)])).toEqual(steady);
  // Tomorrow's pick isn't today's word.
  expect(todayPick(rides, now, 250, false, 1, [day(0)]).goal).not.toBe("steady");
});

test("a Work me out session left early is a ride like any other; a reload's second entry and the account's are one ride", () => {
  // 4 minutes of a Hard 45: not a hard day.
  expect(todayPick([ride(26, { session: "coach-hard-45", time: 240, np: 180 }), before], now, 250).goal).toBe("hard");
  // The same ride logged here and on the account (its id) counts once, however far apart its ends.
  const local = [ride(30, { id: "rec-1", session: "coach-hard-45", time: 2700 }), before];
  const merged = mergeRides(local, [{ id: "rec-1", at: now - 30 * H - 20 * 60e3, time: 2700, np: 230, ftp: 250, measured: 1, session: "coach-hard-45" }]);
  expect(merged.length).toBe(2);
});

test("days: back after more than two weeks by the calendar (11 pm to 7 am is a day), and tomorrow across a clock change", () => {
  // Last ride 1 Sep 23:00, then 16 Sep 07:00: 15 calendar days apart, so a second steady ride.
  const sep16 = new Date(2026, 8, 16, 7, 0).getTime(), sep17 = new Date(2026, 8, 17, 18, 0).getTime();
  const rides = [ride(0, { at: sep16 }), ride(0, { at: new Date(2026, 8, 1, 23, 0).getTime() }), ride(0, { at: new Date(2026, 7, 25, 18, 0).getTime() })];
  expect(todayPick(rides, sep17, 250).reason).toBe("Back after 15 days: Steady 30 once more before Hard.");
  // Tomorrow from 23:30 before the October clock change is Sunday, named as such.
  const sat = new Date(2026, 9, 24, 23, 30).getTime(), thu = new Date(2026, 9, 22, 18, 0).getTime();
  expect(todayPick([ride(0, { at: thu, session: "coach-hard-30" }), ride(0, { at: thu - 9 * 864e5 })], sat, 250, false, 1).reason).toBe("Thursday's Hard 30 was 2 days ago: Hard 30 tomorrow.");
});
