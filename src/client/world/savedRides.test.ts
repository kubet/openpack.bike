import { expect, test } from "bun:test";

// A browser's ride store in memory (the calls savedRides.ts makes), counting the full reads.
const rows = new Map<string, any>();
let fullReads = 0;
function request<T>(result: () => T, tx: { done: () => void }) {
  const r = { result: undefined as T | undefined };
  queueMicrotask(() => { r.result = result(); tx.done(); });
  return r;
}
(globalThis as any).localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
(globalThis as any).indexedDB = {
  open() {
    const req: any = {};
    const db = {
      objectStoreNames: { contains: () => true },
      transaction() {
        const tx: any = { done: () => tx.oncomplete?.() };
        tx.objectStore = () => ({
          put: (v: any) => request(() => { rows.set(v.id, v); }, tx),
          get: (id: string) => request(() => rows.get(id), tx),
          delete: (id: string) => request(() => { rows.delete(id); }, tx),
          count: () => request(() => rows.size, tx),
          getAll: () => request(() => { fullReads++; return [...rows.values()]; }, tx),
        });
        return tx;
      },
    };
    queueMicrotask(() => { req.result = db; req.onsuccess?.(); });
    return req;
  },
};
const { ghostRoutes, measuredRide, pruneSavedRides, putSavedRide, ridersRide, ridesToRace } = await import("./savedRides");
type SavedRide = import("../rideRecorder").SavedRide;

test("pruning reads the rides back only when there is one to let go, and lets the oldest go", async () => {
  for (let i = 0; i < 3; i++) await putSavedRide({ id: `r${i}`, savedAt: i } as never);
  await pruneSavedRides(3);
  expect(fullReads).toBe(0);
  await putSavedRide({ id: "r3", savedAt: 3 } as never);
  await pruneSavedRides(3);
  expect(fullReads).toBe(1);
  expect([...rows.keys()].sort()).toEqual(["r1", "r2", "r3"]);
});

test("a ride kept here is for its own rider, or one ridden signed out; anyone's while who is here isn't known", () => {
  expect(ridersRide({ owner: "ana" }, "signedIn", "ana")).toBe(true);
  expect(ridersRide({ owner: "ana" }, "signedIn", "ben")).toBe(false);
  expect(ridersRide({ owner: "ana" }, "guest")).toBe(false);
  expect(ridersRide({}, "signedIn", "ben")).toBe(true);
  expect(ridersRide({}, "guest")).toBe(true);
  expect(ridersRide({ owner: "ana" }, "checking")).toBe(true);
  expect(ridersRide({ owner: "ana" }, "offline")).toBe(true);
});

test("your best to race is your own ride on measured power; a keyboard ride or another account's isn't", () => {
  const ride = (id: string, mps: number, src: "t" | "k" | "e", owner?: string) => ({ id, map: "loop", routeLength: 4000, savedAt: Number(id.slice(1)), stats: { distance: mps * 600, time: 600 }, samples: Array.from({ length: 60 }, (_, i) => ({ t: i * 10000, d: i * mps * 10, alt: 0, v: mps, ...(src === "k" ? {} : { p: 200 }), src })), events: [], ...(owner ? { owner } : {}) }) as unknown as SavedRide;
  const rides = [ride("r1", 14, "k"), ride("r2", 12, "t", "u-other"), ride("r3", 10, "e"), ride("r4", 9, "t", "u-me"), ride("r5", 8, "t")];
  const { here, best } = ridesToRace(rides, "loop", 4000, "signedIn", "u-me");
  expect(here.map(r => r.id)).toEqual(["r5", "r4", "r3", "r1"]);
  expect(best.map(r => r.id)).toEqual(["r4", "r5"]);
  expect(measuredRide(ride("x", 9, "k"))).toBe(false);
  // A 40-second ride left early is no ride to race; a 4-minute one to a climb's finish is.
  expect(ridesToRace([...rides, { ...ride("r6", 9, "t"), stats: { distance: 360, time: 40 } } as SavedRide], "loop", 4000, "signedIn", "u-me").here[0].id).toBe("r5");
  expect(ridesToRace([...rides, { ...ride("r7", 9, "t"), stats: { distance: 2160, time: 240, measured: 2160 }, finished: true } as SavedRide], "loop", 4000, "signedIn", "u-me").best[0].id).toBe("r7");
  // The ride's own measured metres: towed by the group 90 % of the way, it isn't measured.
  expect(measuredRide({ ...ride("y", 9, "t"), stats: { distance: 5400, time: 600, measured: 540 } } as SavedRide)).toBe(false);
});

test("the routes listed with a ghost to race are those with your best: a keyboard ride lists none", async () => {
  rows.clear();
  const at = (src: "t" | "k") => ({ t: 0, d: 0, alt: 0, v: 9, ...(src === "t" ? { p: 250 } : {}), src });
  await putSavedRide({ id: "g1", map: "kb-loop", routeLength: 4000, savedAt: 1, stats: { distance: 5400, time: 600 }, samples: [at("k"), at("k")], events: [] } as never);
  await putSavedRide({ id: "g2", map: "trainer-loop", routeLength: 4000, savedAt: 2, stats: { distance: 5400, time: 600, measured: 5400 }, samples: [at("t"), at("t")], events: [] } as never);
  await putSavedRide({ id: "g3", map: "climb", routeLength: 2000, savedAt: 3, finished: true, stats: { distance: 2000, time: 250, measured: 2000 }, samples: [at("t"), at("t")], events: [] } as never);
  const listed = await ghostRoutes();
  expect(listed.get("climb")).toEqual([2000]);
  expect(listed.has("kb-loop")).toBe(false);
  expect(listed.get("trainer-loop")).toEqual([4000]);
});
