import { expect, test } from "bun:test";

// Minimal localStorage and window for the stores.
const memory = new Map<string, string>();
(globalThis as { window?: unknown }).window ??= { addEventListener() {}, removeEventListener() {} };
(globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) };
const { extendStep, repeatStep, resumeWorkout, skipStep, startWorkout, stopWorkout, tickWorkout, useWorkout, workoutSnapshot, setBias, followGroup, GROUP_WORKOUT_ID } = await import("./workoutPlayer");
const { liveRef, useGame } = await import("./store");

test("chasing a workout: the pace partner rides each target, a paused ride pauses it, and stopping gives the rider's pacer back", () => {
  const game = useGame.getState();
  game.setFtp(250); game.setPacerWkg(3.3); liveRef.myWeightKg = 62.5;
  startWorkout("t", { name: "Test", steps: [{ duration: 10, from: .5, to: .5 }, { duration: 10, from: 1, to: 1 }, { duration: 5, from: 0, to: 0, free: true }] });
  // No trainer with ERG here: the targets go to the pace partner.
  expect(useWorkout.getState().mode).toBe("chase");
  tickWorkout(.1, true);
  expect(useGame.getState().pacerWkg).toBe(2);          // 125 W at 62.5 kg
  for (let i = 0; i < 100; i++) tickWorkout(.1, true);
  expect(useGame.getState().pacerWkg).toBe(4);          // 250 W
  const at = useWorkout.getState().elapsed;
  tickWorkout(.1, false);
  expect(useWorkout.getState().elapsed).toBe(at);       // paused ride, paused workout
  skipStep(-1);
  tickWorkout(.1, true);
  expect(useGame.getState().pacerWkg).toBe(2);
  skipStep(2); tickWorkout(.1, true);
  expect(useGame.getState().pacerWkg).toBeNull();       // free ride: no pacer to chase
  stopWorkout();
  expect(useGame.getState().pacerWkg).toBe(3.3);
  expect(useWorkout.getState().workout).toBeNull();
});

test("a saved ride's workout carries on at its step, and still gives the rider's own pacer back", () => {
  const game = useGame.getState();
  game.setFtp(200); game.setPacerWkg(2.5); liveRef.myWeightKg = 80;
  const workout = { name: "Blocks", steps: [{ duration: 60, from: .6, to: .6 }, { duration: 60, from: 1, to: 1 }] };
  startWorkout("blocks", workout);
  setBias(1.1);
  for (let i = 0; i < 700; i++) tickWorkout(.1, true);
  const saved = workoutSnapshot()!;
  expect(saved.elapsed).toBeCloseTo(70, 6);
  expect(saved.before?.pacer).toBe(2.5);
  // The page reloads: the stores start fresh, the saved ride brings the workout back.
  stopWorkout(); game.setPacerWkg(null); useWorkout.setState({ workout: null, id: null, elapsed: 0, bias: 1 });
  resumeWorkout(saved);
  expect(useWorkout.getState().elapsed).toBeCloseTo(70, 6);
  expect(useWorkout.getState().bias).toBe(1.1);
  tickWorkout(.1, true);
  expect(useGame.getState().pacerWkg).toBe(2.8);                   // 200 W × 110 % at 80 kg, in 0.1 W/kg steps
  stopWorkout();
  expect(useGame.getState().pacerWkg).toBe(2.5);                   // the rider's own, from before the reload
  // A corrupt save is ignored.
  resumeWorkout({ ...saved, workout: { name: "x", steps: [] } });
  expect(useWorkout.getState().workout).toBeNull();
});

test("a step can be ridden again, or made a minute longer", () => {
  startWorkout("two", { name: "Two", steps: [{ duration: 60, from: .5, to: .5 }, { duration: 60, from: .9, to: .9 }] });
  for (let i = 0; i < 900; i++) tickWorkout(.1, true);                 // 30 s into step 2
  repeatStep();
  expect(useWorkout.getState().elapsed).toBe(60);
  extendStep(60);
  expect(useWorkout.getState().workout!.steps.map(s => s.duration)).toEqual([60, 120]);
  expect(workoutSnapshot()!.workout.steps[1].duration).toBe(120);
  stopWorkout();
});

test("a room's group workout: ridden on the room's clock (paused, sought), left for good, a new one taken up",()=>{
  const game=useGame.getState();game.setFtp(200);liveRef.myWeightKg=70;liveRef.serverOffset=0;
  const steps=[{duration:60,from:.5,to:.5},{duration:60,from:1,to:1}],now=Date.now();
  followGroup({id:1,workout:{name:"Room",steps},host:"h",startAt:now-30_000,pausedAt:null});
  expect(useWorkout.getState().id).toBe(GROUP_WORKOUT_ID);
  tickWorkout(.1,false); // this rider's ride paused: the room's clock runs on
  expect(useWorkout.getState().elapsed).toBeCloseTo(30,0);expect(useGame.getState().pacerWkg).toBe(1.4); // 100 W at 70 kg, to the tenth
  followGroup({id:1,workout:{name:"Room",steps},host:"h",startAt:now-70_000,pausedAt:now-5_000}); // sought on, paused
  tickWorkout(.1,true);expect(useWorkout.getState().elapsed).toBeCloseTo(65,0);expect(useGame.getState().pacerWkg).toBe(2.9);
  stopWorkout(); // left
  followGroup({id:1,workout:{name:"Room",steps},host:"h",startAt:now-70_000,pausedAt:null});
  expect(useWorkout.getState().workout).toBeNull();
  followGroup({id:2,workout:{name:"Next",steps:[{duration:"x"},{duration:30,from:.6,to:.6}]} as never,host:"h",startAt:now,pausedAt:null});
  expect(useWorkout.getState().workout?.steps).toEqual([{duration:30,from:.6,to:.6}]); // what couldn't be ridden is dropped
  followGroup(null);expect(useWorkout.getState().workout).toBeNull();
});

// A deploy mid group workout: the new room had none (group: null), and its host's start again (id 1
// in a room started anew) was taken for the one the rider had left.
test("a group workout the room ended is none this rider left: a room started anew, its first is ridden",()=>{
  useGame.getState().setFtp(200);liveRef.serverOffset=0;
  const steps=[{duration:600,from:.6,to:.6}],now=Date.now();
  followGroup({id:1,workout:{name:"Room",steps},host:"h",startAt:now-30_000,pausedAt:null});
  followGroup(null);
  expect(useWorkout.getState().workout).toBeNull();
  followGroup({id:1,workout:{name:"Room",steps},host:"h2",startAt:now,pausedAt:null});
  expect(useWorkout.getState().id).toBe(GROUP_WORKOUT_ID);
  stopWorkout();
});

test("a group workout ridden to its end: its card stays when the room ends it; a newcomer then isn't handed a finished one",()=>{
  useGame.getState().setFtp(200);liveRef.serverOffset=0;
  const steps=[{duration:60,from:.5,to:.5}],now=Date.now();
  followGroup({id:7,workout:{name:"Short",steps},host:"h",startAt:now-50_000,pausedAt:null});
  followGroup({id:7,workout:{name:"Short",steps},host:"h",startAt:now-61_000,pausedAt:null}); // the room's clock past its end
  tickWorkout(.1,true);
  expect(useWorkout.getState().done).toBe(true);
  followGroup(null); // the room ends it
  expect(useWorkout.getState().workout?.name).toBe("Short");expect(useWorkout.getState().done).toBe(true);
  stopWorkout(); // closed
  followGroup({id:8,workout:{name:"Over",steps},host:"h",startAt:now-65_000,pausedAt:null});
  expect(useWorkout.getState().workout).toBeNull();
});

const { builtIn, stepStart: startOf, rampTest } = await import("@shared/workout");
const { endWorkout } = await import("./workoutPlayer");
/** Seconds of HUD ticks at these watts (the ride's clock running, or held: paused). */
const pedal = (seconds: number, watts: number, counting = true) => { liveRef.myPower = watts; for (let t = 0; t < seconds; t++) tickWorkout(1, counting); };

test("a 20-minute FTP test is 20 minutes on: a pause or a lost signal in it breaks it", () => {
  const test20 = builtIn("ftp-test-20")!, from = startOf(test20, test20.steps.findIndex(s => s.free && s.duration === 1200));
  useGame.getState().setFtp(250); liveRef.inputSource = "trainer"; liveRef.inputSignal = "live";
  // 10 minutes at 320 W, the menu open 10 minutes (paused), 10 more: two efforts, no FTP.
  startWorkout("ftp-test-20", test20); pedal(from - 1, 150);
  pedal(600, 320); pedal(600, 0, false); pedal(600, 320);
  expect(useWorkout.getState().newFtp).toBeNull();
  stopWorkout();
  // 20 minutes at 300 W with the power signal lost for a minute of it: no FTP (it offered 271 W).
  startWorkout("ftp-test-20", test20); pedal(from - 1, 150);
  pedal(570, 300); liveRef.inputSignal = "stale"; pedal(60, 0); liveRef.inputSignal = "live"; pedal(570, 300);
  expect(useWorkout.getState().newFtp).toBeNull();
  stopWorkout();
  // Whole: 95 % of it.
  startWorkout("ftp-test-20", test20); pedal(from - 1, 150); pedal(1200, 300);
  expect(useWorkout.getState().newFtp).toBe(285);
  stopWorkout();
});

test("a ramp test shows the FTP that saving it keeps, resumed after a reload too", () => {
  useGame.getState().setFtp(400); liveRef.inputSource = "trainer"; liveRef.inputSignal = "live";
  startWorkout("ramp-test", rampTest(400)); pedal(300, 150); pedal(120, 860);
  const saved = workoutSnapshot()!;
  endWorkout();
  const shown = useWorkout.getState().newFtp!;
  useGame.getState().setFtp(shown);
  expect(useGame.getState().myFtp).toBe(shown);
  stopWorkout(); useGame.getState().setFtp(400);
  resumeWorkout(saved);
  expect(useWorkout.getState().newFtp).toBe(shown);
  stopWorkout();
});

test("a room's group workout ridden to its end says how long it was ridden", () => {
  stopWorkout(); useGame.getState().setFtp(200); liveRef.serverOffset = 0;
  followGroup({ id: 41, workout: { name: "Room", steps: [{ duration: 600, from: .6, to: .6 }] }, host: "h", startAt: Date.now(), pausedAt: null } as never);
  expect(useWorkout.getState().id).toBe(GROUP_WORKOUT_ID);
  for (let t = 0; t < 605 && !useWorkout.getState().done; t++) { liveRef.serverOffset += 1000; pedal(1, 120); }
  expect(useWorkout.getState().done).toBe(true);
  expect(useWorkout.getState().ridden).toBeGreaterThan(590);
  followGroup(null); stopWorkout(); liveRef.serverOffset = 0;
  // HUD ticks of 0.1 s that land unevenly on the room's clock (40 and 160 ms): ridden whole all the same.
  followGroup({ id: 42, workout: { name: "Room", steps: [{ duration: 600, from: .6, to: .6 }] }, host: "h", startAt: Date.now(), pausedAt: null } as never);
  for (let t = 0; t < 6100 && !useWorkout.getState().done; t++) { liveRef.serverOffset += t % 2 ? 160 : 40; liveRef.myPower = 120; tickWorkout(.1, true); }
  expect(useWorkout.getState().done).toBe(true);
  expect(useWorkout.getState().ridden).toBeGreaterThan(590);
  followGroup(null); stopWorkout(); liveRef.serverOffset = 0;
});
