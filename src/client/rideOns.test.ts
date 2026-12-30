import { expect, test } from "bun:test";
import { rideOnTarget, rideOnsLine } from "./rideOns";

test("a ride on goes to the nearest person within the riders list's reach, never a bot", () => {
  const loop = { length: 5000, closed: true };
  const peers = [{ id: "pack-0", bufS: [105] }, { id: "ana", bufS: [400] }, { id: "ben", bufS: [4900] }, { id: "cy", bufS: [] }];
  // Ben is 200 m behind over the line, Ana 300 m ahead; the bot right beside doesn't count.
  expect(rideOnTarget(peers, 100, loop)).toBe("ben");
  expect(rideOnTarget([{ id: "ana", bufS: [2000] }], 100, loop)).toBeNull();
  expect(rideOnTarget([], 100, loop)).toBeNull();
});

test("the summary's ride ons: who from (three names, then how many more), how many given; nothing with none", () => {
  expect(rideOnsLine([], 0)).toBeNull();
  expect(rideOnsLine(["Ana"], 0)).toBe("1 ride on from Ana");
  expect(rideOnsLine(["Ana", "Ben", "Ana"], 2)).toBe("3 ride ons from Ana, Ben · 2 given");
  expect(rideOnsLine(["A", "B", "C", "D", "E"], 0)).toBe("5 ride ons from A, B, C +2");
  expect(rideOnsLine([], 1)).toBe("1 given");
});
