import { expect, test } from "bun:test";
import { goReads } from "./inbound";

test("a message reads as the Go rooms read it: a field of another type, and none of it is read", () => {
  expect(goReads({ t: "input", pedal: 0, brake: 0, seq: 3, trainer: { power: 200, cadence: 90, est: 1 } })).toBe(true);
  expect(goReads({ t: "input", trainer: null, appearance: { any: "thing" }, extra: [1] })).toBe(true);
  expect(goReads({ t: "input", pedal: 0, trainer: { power: 200, est: true } })).toBe(false);
  expect(goReads({ t: "input", trainer: { power: "200" } })).toBe(false);
  expect(goReads({ t: "input", trainer: [200] })).toBe(false);
  expect(goReads({ t: "input", seq: "4" })).toBe(false);
  expect(goReads({ t: "race", action: "start", tt: 1 })).toBe(false);
  expect(goReads({ t: 7 })).toBe(false);
  expect(goReads([{ t: "input" }])).toBe(false);
});
