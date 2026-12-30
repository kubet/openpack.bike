import { afterAll, expect, test } from "bun:test";

// A workout's choices hold for its session: the rider's own saved settings, their pace partner and
// the end of the workout as the rider ends it (the 2026-10-05 review's cases).
const memory = new Map<string, string>();
(globalThis as { window?: unknown }).window ??= { addEventListener() {}, removeEventListener() {} };
(globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) };
const wp = await import("./workoutPlayer");
const { liveRef, useGame } = await import("./store");
const { useSensors } = await import("./ble/state");
const { bleManager } = await import("./ble/manager");
const { builtIn, rampTest, stepStart } = await import("@shared/workout");
const { CoachAdapter } = await import("./coachAdapter");

const ergTrainer = () => useSensors.setState({ mode: "trainer", devices: [{ id: "t", name: "T", kind: "ftms", protocol: "FTMS", controllable: true, capabilities: { power: true, cadence: false, hr: false, simulation: true, erg: true, controller: false } as never }], sources: { power: "t", cadence: null, hr: null, control: "t" } });
const w = () => wp.useWorkout.getState();
// The stores are the test run's: left as found (no trainer, the ride over) for the files after.
afterAll(() => { wp.stopWorkout(); liveRef.inputSource = "keyboard"; useSensors.setState({ mode: "keyboard", devices: [], sources: { power: null, cadence: null, hr: null, control: null }, rideActive: false, controlPreference: "auto", ergWatts: 150 }); });

test("▶ on the last step ends the workout", () => {
  useGame.getState().setFtp(200); liveRef.myWeightKg = 70;
  wp.startWorkout("two", { name: "Two", steps: [{ duration: 60, from: .5, to: .5 }, { duration: 60, from: .6, to: .6 }] });
  for (let i = 0; i < 1100; i++) wp.tickWorkout(.1, true);
  wp.skipStep(1);
  wp.tickWorkout(.1, true);
  expect(w().done).toBe(true);
  wp.stopWorkout();
});

test("a shift during an ERG workout saves the rider's own feel, not the workout's ERG", () => {
  memory.clear();
  useSensors.getState().setControlPreference("route");
  ergTrainer();
  useGame.getState().setFtp(250);
  wp.startWorkout("w", { name: "W", steps: [{ duration: 600, from: 1.2, to: 1.2 }] });
  wp.tickWorkout(.1, true);
  expect(useSensors.getState().controlPreference).toBe("erg");
  bleManager.shift(1);
  expect(JSON.parse(memory.get("op:rideControl")!).controlPreference).toBe("route");
  wp.stopWorkout();
  const saved = JSON.parse(memory.get("op:rideControl")!);
  expect(saved.controlPreference).toBe("route");
  expect(saved.ergWatts).not.toBe(305);
});

test("chasing a workout's targets holds the pace partner for the session: the saved one stays", () => {
  memory.clear();
  useGame.getState().setPacerWkg(2.5);
  useSensors.setState({ mode: "keyboard", devices: [], sources: { power: null, cadence: null, hr: null, control: null } });
  useGame.getState().setFtp(300); liveRef.myWeightKg = 70;
  wp.startWorkout("w", { name: "W", steps: [{ duration: 600, from: 1, to: 1 }] }, "chase");
  wp.tickWorkout(.1, true);
  expect(useGame.getState().pacerWkg).toBeCloseTo(4.3, 1);
  expect(memory.get("op:pacer")).toBe("2.5");
  wp.stopWorkout();
  expect(useGame.getState().pacerWkg).toBe(2.5);
});

test("a ramp test the rider stops shows its FTP to save, and counts as done", () => {
  useGame.getState().setFtp(250); liveRef.myWeightKg = 70;
  wp.startWorkout("ramp-test", rampTest(250));
  liveRef.myPower = 330; liveRef.inputSource = "trainer";
  for (let i = 0; i < 6000; i++) wp.tickWorkout(.1, true);
  wp.endWorkout();
  expect(w().workout).not.toBeNull();
  expect(w().done).toBe(true);
  expect(w().newFtp).toBe(248);
  wp.stopWorkout();
  // Any other workout: Stop stops it.
  wp.startWorkout("w", { name: "W", steps: [{ duration: 600, from: .6, to: .6 }] });
  wp.endWorkout();
  expect(w().workout).toBeNull();
});

test("a ramp test on the keyboard measures no FTP; a minute broken by keyboard seconds isn't one; its warm-up isn't the test", () => {
  useGame.getState().setFtp(250);
  wp.startWorkout("ramp-test", rampTest(250));
  // Its 5 easy minutes, measured: no FTP from them (a test stopped there offered 75 % of the warm-up).
  liveRef.myPower = 330; liveRef.inputSource = "trainer";
  for (let i = 0; i < 3000; i++) wp.tickWorkout(.1, true);
  expect(w().newFtp).toBeNull();
  liveRef.inputSource = "keyboard";
  for (let i = 0; i < 1200; i++) wp.tickWorkout(.1, true);
  expect(w().newFtp).toBeNull();
  // 50 s on the trainer after the keyboard: still no measured minute.
  liveRef.inputSource = "trainer";
  for (let i = 0; i < 500; i++) wp.tickWorkout(.1, true);
  expect(w().newFtp).toBeNull();
  for (let i = 0; i < 100; i++) wp.tickWorkout(.1, true);
  expect(w().newFtp).toBe(248);
  // Saved mid-test and resumed (a reload): its best minute carries on.
  const saved = wp.workoutSnapshot()!;
  expect(saved.best).toBeCloseTo(330, 5);
  wp.resumeWorkout(saved);
  expect(w().newFtp).toBe(248);
  // A basic trainer's power, guessed from wheel speed, isn't measured: no minute from it.
  wp.stopWorkout(); wp.startWorkout("ramp-test", rampTest(250));
  useSensors.setState({ mode: "trainer", devices: [{ id: "w", name: "W", kind: "ftms", protocol: "FTMS", controllable: false, estimated: true, capabilities: { power: true, cadence: false, hr: false, simulation: false, erg: false, controller: false } as never } as never], sources: { power: "w", cadence: null, hr: null, control: null } });
  for (let i = 0; i < 700; i++) wp.tickWorkout(.1, true);
  expect(w().newFtp).toBeNull();
  useSensors.setState({ mode: "keyboard", devices: [], sources: { power: null, cadence: null, hr: null, control: null } });
  // Stopped with none: done, saying why (the panel's "No FTP"), nothing to save.
  wp.stopWorkout(); wp.startWorkout("ramp-test", rampTest(250)); liveRef.inputSource = "keyboard";
  for (let i = 0; i < 1200; i++) wp.tickWorkout(.1, true);
  wp.endWorkout();
  expect(w().done).toBe(true);
  expect(w().newFtp).toBeNull();
  wp.stopWorkout();
});

test("the 20-minute test: its FTP is 95 % of the best measured 20 minutes; its free blocks show their average", () => {
  useGame.getState().setFtp(250); liveRef.myWeightKg = 70;
  const test20 = builtIn("ftp-test-20")!, block = test20.steps.findIndex(s => s.free && s.duration === 1200), from = stepStart(test20, block);
  wp.startWorkout("ftp-test-20", test20);
  liveRef.inputSource = "trainer"; liveRef.myPower = 200;
  for (let t = 1; t < from; t++) wp.tickWorkout(1, true);
  expect(w().freeAvg).toBeNull();
  // Over 40 minutes of warm-up, measured: no FTP from it (the test is its 20 free minutes).
  expect(w().newFtp).toBeNull();
  // 19 minutes at 300 W, then a minute on the keyboard: no 20 measured minutes in the block, no
  // FTP (not 20 minutes taking a minute of the 200 W before it).
  liveRef.myPower = 300;
  for (let t = 0; t < 19 * 60; t++) wp.tickWorkout(1, true);
  expect(w().freeAvg).toBeCloseTo(300, 5);
  liveRef.inputSource = "keyboard";
  for (let t = 0; t < 60; t++) wp.tickWorkout(1, true);
  expect(w().newFtp).toBeNull();
  wp.tickWorkout(1, true);
  expect(w().freeAvg).toBeNull();
  // Stopped with none: done, saying why, nothing to save.
  wp.endWorkout();
  expect(w().done).toBe(true);
  expect(w().newFtp).toBeNull();
  wp.stopWorkout();
  // Measured all through: 300 W × 95 %.
  wp.startWorkout("ftp-test-20", test20);
  liveRef.inputSource = "trainer"; liveRef.myPower = 200;
  for (let t = 1; t < from; t++) wp.tickWorkout(1, true);
  liveRef.myPower = 300;
  for (let t = 0; t < 1200; t++) wp.tickWorkout(1, true);
  expect(w().newFtp).toBe(285);
  // Saved mid-test and resumed: its best carries on; one saved as a ramp test's bestMinute too.
  const saved = wp.workoutSnapshot()!;
  expect(saved.best).toBeCloseTo(300, 5);
  wp.resumeWorkout(saved);
  expect(w().newFtp).toBe(285);
  wp.resumeWorkout({ ...saved, id: "ramp-test", best: undefined, bestMinute: 320 });
  expect(w().newFtp).toBe(240);
  wp.stopWorkout(); liveRef.inputSource = "keyboard";
});

test("a strap gone quiet raises no effort on its old number", () => {
  const coach = new CoachAdapter({ model: false });
  const effort = { label: "Effort", duration: 300, from: .9, to: .9, work: true as const, hr: [.8, .9] as [number, number] };
  const rest = { label: "Easy", duration: 120, from: .55, to: .55, rest: true as const, hr: [.6, .72] as [number, number] };
  for (let t = 0; t < 300; t++) coach.step({ dt: 1, index: 0, step: effort, left: 300 - t, hr: t < 20 ? 120 : undefined, hrMax: 185, power: 230, target: 230, bias: 1 });
  const next = coach.step({ dt: 1, index: 1, step: rest, left: 120, hrMax: 185, power: 130, target: 130, bias: 1 });
  expect(next?.bias ?? 0).toBe(0);
});

test("a resumed workout rides in chase until the trainer is back, then in ERG as it asked", () => {
  useSensors.setState({ mode: "trainer", devices: [], sources: { power: null, cadence: null, hr: null, control: null } });
  useGame.getState().setFtp(200); liveRef.myWeightKg = 80;
  wp.resumeWorkout({ id: "sweet-spot-3x10", workout: { name: "S", steps: [{ duration: 600, from: .9, to: .9 }] }, elapsed: 100, mode: "erg", bias: 1 } as never);
  expect(w().mode).toBe("chase");
  ergTrainer();
  for (let i = 0; i < 50; i++) wp.tickWorkout(.1, true);
  expect(w().mode).toBe("erg");
  wp.stopWorkout();
});

test("the ride over, a workout's end gives the rider's feel back without waking the trainer", () => {
  useSensors.setState({ controlPreference: "route", ergWatts: 150, rideActive: true });
  ergTrainer();
  useGame.getState().setFtp(250);
  wp.startWorkout("w", { name: "W", steps: [{ duration: 600, from: 1, to: 1 }] });
  wp.tickWorkout(.1, true);
  const calls: string[] = [], real = bleManager.configureControl.bind(bleManager);
  bleManager.configureControl = (async (p: never) => { calls.push(p); }) as typeof bleManager.configureControl;
  try {
    useSensors.setState({ rideActive: false });
    wp.stopWorkout();
  } finally { bleManager.configureControl = real; }
  expect(calls).toEqual([]);
  expect(useSensors.getState().controlPreference).toBe("route");
});

test("the room's group workout leaves the rider's own FTP test alone; a session skipped through isn't done", () => {
  useGame.getState().setFtp(250);
  wp.startWorkout("ramp-test", rampTest(250));
  wp.followGroup({ id: 7, workout: { name: "Sweet spot", steps: [{ duration: 600, from: .9, to: .9 }] }, host: "b", startAt: Date.now(), pausedAt: null } as never);
  expect(w().id).toBe("ramp-test");
  wp.stopWorkout();
  // Skipped to the end: done, but only its seconds ridden (not "well ridden", not the plan's).
  wp.startWorkout("w", { name: "W", steps: [{ duration: 600, from: .6, to: .6 }, { duration: 600, from: .6, to: .6 }] });
  for (let i = 0; i < 100; i++) wp.tickWorkout(.1, true);
  wp.skipStep(1); wp.skipStep(1); wp.tickWorkout(.1, true);
  expect(w().done).toBe(true);
  expect(w().ridden).toBeLessThan(15);
  wp.stopWorkout();
});

test("the session ridden stays the ride's once it is done and closed; a new ride has none", () => {
  useGame.setState({ rideStartTime: 1000 });
  wp.startWorkout("coach-hard-30", { name: "Hard 30", steps: [{ duration: 60, from: .6, to: .6 }] });
  for (let i = 0; i < 700; i++) wp.tickWorkout(.1, true);
  expect(w().done).toBe(true);
  wp.stopWorkout();
  expect(wp.rideSession()).toBe("coach-hard-30");
  useGame.setState({ rideStartTime: 2000 });
  expect(wp.rideSession()).toBeUndefined();
});

test("a workout's hardest targets, chased without a trainer: the pace partner rides them (over 5 W/kg)", () => {
  useSensors.setState({ mode: "keyboard", devices: [], sources: { power: null, cadence: null, hr: null, control: null } });
  useGame.getState().setFtp(300); liveRef.myWeightKg = 70;
  wp.startWorkout("w", { name: "W", steps: [{ duration: 60, from: 1.5, to: 1.5 }] }, "chase");
  wp.tickWorkout(.1, true);
  expect(useGame.getState().pacerWkg).toBeCloseTo(6.4, 5);
  wp.stopWorkout();
});
