import { expect, test } from "bun:test";

// A ride left by closing the tab is finished once it can't carry on by itself: the account gets it
// as finished (its apps hear of it), and it's marked ended; not reached, it's tried again later.
const memory = new Map<string, string>();
(globalThis as { window?: unknown }).window ??= { addEventListener() {}, removeEventListener() {} };
(globalThis as { localStorage?: unknown }).localStorage ??= { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) };
const { finishLeftRides, RESUME_WITHIN_MS, FINISH_LEFT_WITHIN_MS, ACCOUNT_MS, accountEvery } = await import("./rideAutosave");
const { useAccount } = await import("./account");

test("rides left by closing the tab are finished once too old to carry on", async () => {
  const now = 1_800_000_000_000, ride = (id: string, ago: number, more = {}) => ({ id, savedAt: now - ago, stats: { distance: 5000 }, ...more }) as never;
  const rides = [ride("open", RESUME_WITHIN_MS / 2), ride("left", RESUME_WITHIN_MS + 60_000), ride("done", RESUME_WITHIN_MS * 2, { ended: true }), ride("old", FINISH_LEFT_WITHIN_MS + 1), ride("short", RESUME_WITHIN_MS * 2, { stats: { distance: 50 } }), ride("offline", RESUME_WITHIN_MS * 3)];
  const synced: string[] = [], ended: string[] = [];
  const io = { list: async () => rides, sync: async (r: { id: string }, final = false) => { synced.push(`${r.id}${final ? ":final" : ""}`); return r.id === "offline" ? "No connection" : null; }, ended: async (id: string) => { ended.push(id); } };
  useAccount.setState({ status: "guest" });
  await finishLeftRides(now, io as never);
  expect(synced).toEqual([]);
  useAccount.setState({ status: "signedIn" });
  await finishLeftRides(now, io as never);
  expect(synced).toEqual(["left:final", "offline:final"]);
  expect(ended).toEqual(["left"]);
  useAccount.setState({ status: "guest" });
});

test("a ride left while the account couldn't be reached is sent again; another account's ride on this browser isn't", async () => {
  const now = 1_800_000_000_000, ride = (id: string, ago: number, more = {}) => ({ id, savedAt: now - ago, stats: { distance: 5000 }, ...more }) as never;
  const rides = [ride("left-offline", 60_000, { ended: true, unsent: true }), ride("left-sent", 60_000, { ended: true, unsent: false }), ride("theirs", RESUME_WITHIN_MS * 2, { owner: "u-ben" }), ride("mine", RESUME_WITHIN_MS * 2, { owner: "u-ana" }), ride("guest", RESUME_WITHIN_MS * 2)];
  const synced: string[] = [], ended: string[] = [];
  const io = { list: async () => rides, sync: async (r: { id: string }) => { synced.push(r.id); return null; }, ended: async (id: string, unsent?: boolean) => { ended.push(`${id}${unsent ? ":unsent" : ""}`); } };
  useAccount.setState({ status: "signedIn", user: { id: "u-ana" } as never });
  await finishLeftRides(now, io as never);
  expect(synced).toEqual(["left-offline", "mine", "guest"]);
  expect(ended).toEqual(["left-offline", "mine", "guest"]);
  useAccount.setState({ status: "guest", user: undefined });
});

test("leaving a ride while offline keeps it to send: ended, and unsent until the account has it", async () => {
  const { beginRecording, currentRecording } = await import("./rideRecorder"), { useGame } = await import("./store"), { leaveRide } = await import("./rideAutosave");
  beginRecording({ map: "oval", title: "Oval" });
  currentRecording()!.samples.push({ t: 1 } as never, { t: 2 } as never);
  useGame.setState({ rideDistance: 5000 });
  const marks: string[] = [];
  let online = false;
  const io = { save: async () => ({ id: "r1", samples: [{}, {}] }) as never, prune: async () => {}, sync: async () => online ? null : "No connection", ended: async (id: string, unsent = false) => { marks.push(`${id}:${unsent ? "unsent" : "sent"}`); } };
  useAccount.setState({ status: "signedIn", user: { id: "u-ana" } as never });
  await leaveRide(io);
  await new Promise(r => setTimeout(r, 5));
  expect(marks).toEqual(["r1:unsent"]);
  online = true; marks.length = 0;
  await leaveRide(io);
  await new Promise(r => setTimeout(r, 5));
  expect(marks).toEqual(["r1:unsent", "r1:sent"]);
  // The account not reached at all this visit: kept to send (marked sent, the next start skipped it
  // and its km, XP and week were lost); a guest's is no one's to send.
  let synced = 0; marks.length = 0;
  const quiet = { ...io, sync: async () => { synced++; return null; } };
  useAccount.setState({ status: "offline", user: undefined });
  await leaveRide(quiet);
  useAccount.setState({ status: "guest", user: undefined });
  await leaveRide(quiet);
  await new Promise(r => setTimeout(r, 5));
  expect(marks).toEqual(["r1:unsent", "r1:sent"]);
  expect(synced).toBe(0);
});

// The account gets a ride as it goes on every 5 minutes, then a tenth of the ride so far: each copy
// is the whole ride, and every 5 minutes for ten hours was 120 copies, 91 MiB sent and 71 ms of the
// main thread each at the end. Spaced so, their sum stays a few times the ride.
test("a long ride goes to the account less often as it grows", () => {
  expect(accountEvery(600)).toBe(ACCOUNT_MS);
  expect(accountEvery(10 * 3600)).toBe(3600_000);
  let t = 0, copies = 0, sent = 0;
  while (t < 10 * 3600) { t += accountEvery(t) / 1000; copies++; sent += Math.min(t, 10 * 3600); }
  expect(copies).toBeLessThan(40);
  expect(sent / (10 * 3600)).toBeLessThan(12);
});

// Ten hours in, the account's copies a tenth of the ride apart: paused (nothing new since its last
// save here), then the tab closed, the account never got its last hour. Hiding the tab sends the
// account a copy whenever its copy is behind this one.
test("a paused long ride's last stretch goes to the account when the tab is closed", async () => {
  const { startAutosave } = await import("./rideAutosave");
  const realNow = Date.now, realSet = globalThis.setInterval, realClear = globalThis.clearInterval, doc = (globalThis as { document?: unknown }).document;
  const on: Record<string, () => void> = {}, rec = { samples: [] as { t: number }[], savedAt: undefined as number | undefined }, synced: number[] = [];
  let now = 0, rideTime = 0, interval: (() => void) | null = null;
  const docFake = { visibilityState: "visible", addEventListener: (k: string, f: () => void) => { on[k] = f; }, removeEventListener() {} };
  Date.now = () => now;
  (globalThis as { setInterval: unknown }).setInterval = (f: () => void) => { interval = f; return 1; };
  (globalThis as { clearInterval: unknown }).clearInterval = () => {};
  (globalThis as { document?: unknown }).document = docFake;
  const settle = async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); };
  try {
    const stop = startAutosave({
      recording: () => rec as never, game: () => ({ rideDistance: 300_000, rideTime }) as never, prune: async () => {},
      save: async () => { rec.savedAt = now; return { id: "r", samples: rec.samples.slice() } as never; },
      sync: async ride => { synced.push(ride.samples.at(-1)!.t); return null; }, signedIn: () => true,
    });
    for (let s = 1; s <= 38_790; s++) { now = s * 1000; rideTime = s; rec.samples.push({ t: now }); if (s % 30 === 0) { interval!(); await settle(); } }
    for (let k = 0; k < 4; k++) { now += 30_000; interval!(); await settle(); }
    docFake.visibilityState = "hidden"; on.visibilitychange(); await settle();
    expect(synced.at(-1)).toBe(rec.samples.at(-1)!.t);
    expect(synced.length).toBeLessThan(40);
    // Nothing new since: hidden again, nothing more is sent.
    const sent = synced.length;
    now += 120_000; on.visibilitychange(); await settle();
    expect(synced.length).toBe(sent);
    stop();
  } finally { Date.now = realNow; globalThis.setInterval = realSet; globalThis.clearInterval = realClear; (globalThis as { document?: unknown }).document = doc; }
});

// The summary's Save (not the autosave's) holds the ride's last seconds: hidden after it, the account
// got the autosave's older copy (the API replaces a ride with each copy: up to 30 s lost).
test("a hidden tab after the summary's save sends the account that save, not an older one", async () => {
  const { startAutosave } = await import("./rideAutosave");
  const realNow = Date.now, realSet = globalThis.setInterval, realClear = globalThis.clearInterval, doc = (globalThis as { document?: unknown }).document;
  const on: Record<string, () => void> = {}, rec = { samples: [] as { t: number }[], savedAt: undefined as number | undefined }, synced: number[] = [];
  let now = 0, interval: (() => void) | null = null;
  const docFake = { visibilityState: "visible", addEventListener: (k: string, f: () => void) => { on[k] = f; }, removeEventListener() {} };
  Date.now = () => now;
  (globalThis as { setInterval: unknown }).setInterval = (f: () => void) => { interval = f; return 1; };
  (globalThis as { clearInterval: unknown }).clearInterval = () => {};
  (globalThis as { document?: unknown }).document = docFake;
  const settle = async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); };
  const save = () => { rec.savedAt = now; return { id: "r", samples: rec.samples.slice(), savedAt: now }; };
  try {
    const stop = startAutosave({
      recording: () => rec as never, game: () => ({ rideDistance: 60_000, rideTime: now / 1000 }) as never, prune: async () => {},
      save: async () => save() as never, sync: async ride => { synced.push(ride.samples.at(-1)!.t); return null; }, signedIn: () => true,
    });
    for (let s = 1; s <= 7200; s++) { now = s * 1000; rec.samples.push({ t: now }); if (s % 30 === 0) { interval!(); await settle(); } }
    for (let s = 7201; s <= 7225; s++) { now = s * 1000; rec.samples.push({ t: now }); }
    save(); // the summary's Save, by its own hand
    now += 60_000; docFake.visibilityState = "hidden"; on.visibilitychange(); await settle();
    expect(synced.at(-1)).toBe(7_225_000);
    stop();
  } finally { Date.now = realNow; globalThis.setInterval = realSet; globalThis.clearInterval = realClear; (globalThis as { document?: unknown }).document = doc; }
});
