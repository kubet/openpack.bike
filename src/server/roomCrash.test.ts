import { expect, test } from "bun:test";
import { Room } from "./room";
import type { MapData } from "@shared/mapFormat";

const LOOP = { length: 1200, controlPoints: Array.from({ length: 24 }, (_, i) => { const a = i / 24 * Math.PI * 2; return { x: Math.cos(a) * 191, y: 0, z: Math.sin(a) * 191 }; }), meta: { weather: "sunny" } } as MapData;

// A tick that throws ends its room alone (thrown from the room's timer it ended the process: the
// site and every ride on it): the room stops, its riders' connections close and the server is told
// to forget it, so they come back to a new one.
test("a room whose tick throws ends alone", async () => {
  const room = new Room(LOOP), closed: number[] = [];
  room.add({ data: { id: "a" }, send() {}, close(code: number) { closed.push(code); }, readyState: 1 } as never, "Ana");
  let forgot = 0;
  room.onCrash = () => forgot++;
  (room as unknown as { simulate(): void }).simulate = () => { throw new Error("a tick that throws"); };
  room.start();
  await Bun.sleep(150);
  room.stop();
  expect(room.crashed).toBe(true);
  expect(closed).toEqual([1011]);
  expect(forgot).toBe(1);
});
