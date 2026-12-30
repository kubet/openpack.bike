import { expect, test } from "bun:test";
import { Room } from "./room";
import type { MapData } from "@shared/mapFormat";
import { SEGMENT_MAX_S } from "@shared/segments";
import { TICK_RATE } from "@shared/protocol";

// The fallback room times segments as the Go room does (backend/internal/game/segments.go): a
// climb's top and the descent after it overlap on most generated maps, and both are timed.
test("overlapping segments are each timed, from their own start to their own end", () => {
  const room = new Room({ length: 2000, closed: true, controlPoints: [{ x: 0, y: 0, z: 0 }, { x: 500, y: 0, z: 0 }, { x: 500, y: 0, z: 500 }, { x: 0, y: 0, z: 500 }],
    meta: { weather: "sunny", segments: [{ id: "kom", name: "Climb", startS: 100, endS: 400, kind: "kom" }, { id: "descent", name: "Descent", startS: 380, endS: 700, kind: "descent" }] } } as unknown as MapData);
  const messages: { t: string; id?: string; ms?: number }[] = [];
  const ws = { data: { id: "ana" }, send: (raw: string) => messages.push(JSON.parse(raw)) } as unknown as Parameters<Room["add"]>[0];
  const rider = room.add(ws, "Ana");
  rider.s = 90;
  const step = () => (room as unknown as { step(): void }).step();
  for (let i = 0; i < 6000 && rider.s < 720; i++) { room.handle(rider, { t: "input", pedal: 0, brake: 0, seq: i, trainer: { power: 280, cadence: 90 } }); step(); }
  const timed = messages.filter(m => m.t === "segment");
  expect(timed.map(m => m.id)).toEqual(["kom", "descent"]);
  expect(timed.every(m => (m.ms ?? 0) > 5000)).toBe(true);
});

// A rider stopped on a segment and left connected: past SEGMENT_MAX_S it is ridden out untimed and
// its seconds let go (as the Go room's segmentMaxS).
test("a rider parked on a segment lets it go", () => {
  const room = new Room({ length: 2000, closed: true, controlPoints: [{ x: 0, y: 0, z: 0 }, { x: 500, y: 0, z: 0 }, { x: 500, y: 0, z: 500 }, { x: 0, y: 0, z: 500 }],
    meta: { weather: "sunny", segments: [{ id: "s", name: "Sprint", startS: 100, endS: 600, kind: "sprint" }] } } as unknown as MapData);
  const messages: { t: string; id?: string }[] = [];
  const ws = { data: { id: "ana" }, send: (raw: string) => messages.push(JSON.parse(raw)) } as unknown as Parameters<Room["add"]>[0];
  const rider = room.add(ws, "Ana");
  rider.s = 90;
  const step = () => (room as unknown as { step(): void }).step();
  let i = 0;
  for (; i < 2000 && rider.s < 150; i++) { room.handle(rider, { t: "input", pedal: 0, brake: 0, seq: i, trainer: { power: 280, cadence: 90 } }); step(); }
  const seg = rider.segments?.get("s");
  expect(!!seg && !seg.partial && seg.runner.samples.length > 0).toBe(true);
  seg!.startTick -= SEGMENT_MAX_S * TICK_RATE;
  room.handle(rider, { t: "input", pedal: 0, brake: 0, seq: i++, trainer: { power: 280, cadence: 90 } }); step();
  expect([seg!.partial, seg!.runner.samples.length]).toEqual([true, 0]);
  for (; i < 6000 && rider.s < 620; i++) { room.handle(rider, { t: "input", pedal: 0, brake: 0, seq: i, trainer: { power: 280, cadence: 90 } }); step(); }
  expect(messages.filter(m => m.t === "segment")).toEqual([]);
});
