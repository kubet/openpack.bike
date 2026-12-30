import { expect, test } from "bun:test";

const memory = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) };
const { rideXpFrom } = await import("./rideXp");

// A ride begun at 1 200 XP and saved part-way (the account at 1 450), then continued after a reload:
// its XP still counts from 1 200, not 1 450. Another ride counts from its own start.
test("a continued ride counts its XP from where it first began", () => {
  expect(rideXpFrom("ride-a", { xp: 1200, level: 4 })).toEqual({ xp: 1200, level: 4 });
  expect(rideXpFrom("ride-a", { xp: 1450, level: 5 })).toEqual({ xp: 1200, level: 4 });
  expect(rideXpFrom("ride-b", { xp: 1600, level: 5 })).toEqual({ xp: 1600, level: 5 });
  // Signed into an account with less XP than the one kept: that one's start isn't this account's.
  expect(rideXpFrom("ride-b", { xp: 300, level: 2 })).toEqual({ xp: 300, level: 2 });
  expect(rideXpFrom(undefined, { xp: 10, level: 1 })).toEqual({ xp: 10, level: 1 });
});
