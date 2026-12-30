import { expect, test } from "bun:test";
import { SNAP_ENTRY_BYTES, SNAP_HEAD_BYTES, readSnapFrame, snapEntry, snapFrame } from "./snapshotCodec";

test("a frame reads back as written: the JSON snapshot's numbers, 18 bytes a rider", () => {
  const riders = [
    { slot: 0, s: 1234.57, v: 8.12, lap: 3, power: 231, draft: 12, cadence: 90 },
    { slot: 7, s: 0, v: 0, lap: 0, power: 0, draft: 0, tow: -3.4, celebrating: true },
    { slot: 65535, s: 99999.99, v: 22, lap: 100, power: 2500, draft: 410, cadence: 0, tow: 40 },
  ];
  const frame = snapFrame(123456, 1_750_000_000_050, riders.map(snapEntry));
  expect(frame.length).toBe(SNAP_HEAD_BYTES + 3 * SNAP_ENTRY_BYTES);
  expect(readSnapFrame(frame)).toEqual({ tick: 123456, ts: 1_750_000_000_050, riders });
  // From an ArrayBuffer too (a WebSocket's), and one sliced out of a larger buffer.
  expect(readSnapFrame(frame.slice().buffer)!.riders.length).toBe(3);
  const padded = new Uint8Array(frame.length + 4); padded.set(frame, 4);
  expect(readSnapFrame(padded.subarray(4))!.tick).toBe(123456);
});

test("out of range values are held at the format's ends; a frame cut short, or not a snapshot, reads as null", () => {
  const [r] = readSnapFrame(snapFrame(1, 0, [snapEntry({ slot: 1, s: -5, v: -1, lap: -2, power: 99999, draft: -3, cadence: 300, tow: 9999 })]))!.riders;
  expect(r).toEqual({ slot: 1, s: 0, v: 0, lap: 0, power: 65535, draft: 0, cadence: 254, tow: 3276.7 });
  const frame = snapFrame(1, 0, [snapEntry({ slot: 1, s: 1, v: 1, lap: 0, power: 1, draft: 0 })]);
  expect(readSnapFrame(frame.subarray(0, frame.length - 1))).toBeNull();
  expect(readSnapFrame(new TextEncoder().encode('{"t":"snap"}'))).toBeNull();
});
