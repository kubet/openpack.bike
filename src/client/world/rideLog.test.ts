import { expect, test } from "bun:test";
import { logRide, readRideLog, type LoggedRide } from "./rideLog";

const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };
const ride = (distance: number, at = 1): LoggedRide => ({ at, route: "r", title: "Loop", distance, time: 600, climb: 12, power: 210, laps: 1 });

test("rides are logged newest first, short ones skipped, the log capped", () => {
  const store = memory();
  expect(logRide(ride(150), store)).toBe(false);
  expect(logRide(ride(5000, 1), store)).toBe(true);
  expect(logRide(ride(8000, 2), store)).toBe(true);
  expect(readRideLog(store).map(r => r.distance)).toEqual([8000, 5000]);
  for (let i = 0; i < 40; i++) logRide(ride(1000 + i, 10 + i), store);
  expect(readRideLog(store)).toHaveLength(30);
  expect(readRideLog(store)[0].at).toBe(49);
});

test("a corrupt log reads as empty and is replaced on the next ride", () => {
  const store = memory(); store.setItem("op:rides", "{not json");
  expect(readRideLog(store)).toEqual([]);
  expect(logRide(ride(3000), store)).toBe(true);
  expect(readRideLog(store)).toHaveLength(1);
});

test("a ride logged again under its id (going on after its summary, picked up after a reload) is one entry", () => {
  const store = new Map<string, string>(), storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  const ride = { id: "rec-7", at: 1000, route: "harbour_crit", title: "Harbour Crit", distance: 5000, time: 600, climb: 10, power: 180, laps: 1 };
  logRide(ride, storage); logRide({ ...ride, at: 2000, distance: 9000 }, storage); logRide({ ...ride, id: "rec-8", at: 3000 }, storage);
  expect(readRideLog(storage).map(r => [r.id, r.distance])).toEqual([["rec-8", 5000], ["rec-7", 9000]]);
});
