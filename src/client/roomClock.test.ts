import { expect, test } from "bun:test";
import { FROZEN_MAX_S, ROOM_HOLDS_INPUT_S, RoomClock, rideFrozen, TRIP_WINDOW_MS } from "./roomClock";

// The room's clock 5 s ahead of this one; snapshots every 50 ms, 100 ms on the way and up to 200 ms
// more by jitter, then 5 s of nothing and the backlog at once.
test("snapshots are placed when they were sent, whatever their trip", () => {
  const clock = new RoomClock(), sent: number[] = [];
  for (let k = 0; k < 200; k++) {
    const ts = 5000 + k * 50, late = k === 0 ? 0 : (k * 73) % 200;
    sent.push(clock.sentAt(ts, ts - 5000 + 100 + late));
  }
  for (let k = 200; k < 300; k++) sent.push(clock.sentAt(5000 + k * 50, 15_100));
  const steps = sent.slice(1).map((t, i) => t - sent[i]);
  expect(steps.every(d => d === 50)).toBe(true);
});

test("a slower link for good is taken up once its quickest trip is a window old", () => {
  const clock = new RoomClock();
  expect(clock.sentAt(0, 100)).toBe(100);
  expect(clock.sentAt(50, 450)).toBe(150);
  expect(clock.sentAt(TRIP_WINDOW_MS + 300, TRIP_WINDOW_MS + 700)).toBe(TRIP_WINDOW_MS + 700);
});

test("a quicker trip later moves every later snapshot to it", () => {
  const clock = new RoomClock();
  expect(clock.sentAt(0, 300)).toBe(300);
  expect(clock.sentAt(50, 150)).toBe(150);
  expect(clock.sentAt(100, 400)).toBe(200);
});

test("a frozen page's seconds are ridden as the room rode them: the last watts while it held them, then coasting", () => {
  const ridden = (frozenS: number) => { let time = 0, work = 0; rideFrozen(frozenS, 250, (w, dt) => { time += dt; work += w * dt; }); return { time, work }; };
  const short = ridden(1.5), long = ridden(30);
  expect(short.time).toBeCloseTo(1.5, 6); expect(short.work).toBeCloseTo(375, 6);
  expect(long.time).toBeCloseTo(30, 6); expect(long.work).toBeCloseTo(250 * ROOM_HOLDS_INPUT_S, 6);
  expect(ridden(3600).time).toBeCloseTo(FROZEN_MAX_S, 6);
});
