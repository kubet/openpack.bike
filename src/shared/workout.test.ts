import { expect, test } from "bun:test";
import { BUILT_IN, FTP_TESTS, RAMP_TEST_ID, WORKOUT_GROUPS, builtIn, parseErgMrc, parseZwo, rampTest, rampTestFtp, sanitizeWorkout, stepStart, workoutAt, workoutDuration, workoutGroup } from "./workout";

const ZWO = `<workout_file><author>Coach</author><name>Tuesday <![CDATA[VO2]]></name><description>Hard</description><sportType>bike</sportType>
<workout>
  <Warmup Duration="600" PowerLow="0.45" PowerHigh="0.75"/>
  <IntervalsT Repeat="3" OnDuration="180" OffDuration="120" OnPower="1.15" OffPower="0.5" Cadence="95"/>
  <SteadyState Duration="300" Power="0.88"></SteadyState>
  <FreeRide Duration="120"/>
  <Cooldown Duration="300" PowerLow="0.6" PowerHigh="0.4"/>
</workout></workout_file>`;

test("a .zwo workout reads into steps: ramps, repeated intervals, steady blocks and free riding", () => {
  const w = parseZwo(ZWO);
  expect(w.name).toBe("Tuesday VO2");
  expect(w.steps.length).toBe(1 + 6 + 1 + 1 + 1);
  expect(w.steps[1]).toEqual({ duration: 180, from: 1.15, to: 1.15, cadence: 95 });
  expect(w.steps[2]).toEqual({ duration: 120, from: .5, to: .5 });
  expect(w.steps[8].free).toBe(true);
  expect(workoutDuration(w)).toBe(600 + 3 * 300 + 300 + 120 + 300);
});

test("the target at any second: ramps interpolate, bias scales, free rides have none, and the end is null", () => {
  const w = parseZwo(ZWO), ftp = 250;
  expect(workoutAt(w, 0, ftp)!.watts).toBe(113);           // 45 % of 250
  expect(workoutAt(w, 300, ftp)!.watts).toBe(150);         // halfway up the warm-up: 60 %
  const first = workoutAt(w, 600, ftp)!;
  expect(first.watts).toBe(288); expect(first.left).toBe(180); expect(first.nextWatts).toBe(125);
  expect(workoutAt(w, 600, ftp, .9)!.watts).toBe(259);
  expect(workoutAt(w, stepStart(w, 8) + 10, ftp)!.watts).toBeNull();
  expect(workoutAt(w, workoutDuration(w), ftp)).toBeNull();
});

test(".erg is in watts, .mrc in percent; both become the same steps", () => {
  const erg = parseErgMrc(`[COURSE HEADER]\nDESCRIPTION = Short\nMINUTES WATTS\n[END COURSE HEADER]\n[COURSE DATA]\n0 100\n5 100\n5 250\n8 250\n8 100\n10 100\n[END COURSE DATA]`, 250);
  const mrc = parseErgMrc(`[COURSE HEADER]\nMINUTES PERCENT\n[END COURSE HEADER]\n[COURSE DATA]\n0 40\n5 40\n5 100\n8 100\n8 40\n10 40\n[END COURSE DATA]`, 250);
  expect(erg.name).toBe("Short");
  expect(erg.steps).toEqual([{ duration: 300, from: .4, to: .4 }, { duration: 180, from: 1, to: 1 }, { duration: 120, from: .4, to: .4 }]);
  expect(mrc.steps).toEqual(erg.steps);
});

test("files that can't be ridden are refused with a reason", () => {
  expect(() => parseZwo("<xml/>")).toThrow("no <workout>");
  expect(() => parseZwo("<workout></workout>")).toThrow("no steps");
  expect(() => parseZwo(`<workout><SteadyState Duration="60" Power="9"/></workout>`)).toThrow("can't be ridden");
  expect(() => parseErgMrc("hello", 200)).toThrow("[COURSE DATA]");
});

test("the ramp test climbs 20 W a minute; FTP is 75 % of the best minute", () => {
  const w = rampTest(250);
  expect(workoutAt(w, 300, 250)!.watts).toBe(130);
  expect(workoutAt(w, 360, 250)!.watts).toBe(150);
  expect(rampTestFtp(360)).toBe(270);
  for (const [id, built] of Object.entries(BUILT_IN)) expect(workoutDuration(built), id).toBeGreaterThan(20 * 60);
});

// The library: every built-in listed once under its kind of work, rideable as written, its hardest
// target in that kind's zone (shares of FTP), none over two hours and a quarter.
test("the workout library: each built-in in one group, sound, in its group's zone", () => {
  const listed = WORKOUT_GROUPS.flatMap(g => g.workouts.map(w => w.id));
  expect(new Set(listed).size).toBe(listed.length);
  expect(listed.filter(id => id !== RAMP_TEST_ID).sort()).toEqual(Object.keys(BUILT_IN).sort());
  const zone: Record<string, [number, number]> = { Endurance: [.6, .75], "Sweet spot": [.8, .94], Threshold: [.95, 1.1], "VO₂ max": [1.06, 1.2], Anaerobic: [1.2, 1.5], Recovery: [.5, .6] };
  for (const g of WORKOUT_GROUPS) for (const { id, short } of g.workouts) {
    if (id === RAMP_TEST_ID) continue;
    const w = BUILT_IN[id];
    expect(short.length, id).toBeLessThanOrEqual(12);
    expect(sanitizeWorkout(w)!.steps, id).toEqual(w.steps);
    expect(workoutDuration(w), id).toBeLessThanOrEqual(135 * 60);
    expect(workoutGroup(id), id).toBe(g);
    const hardest = Math.max(...w.steps.filter(s => !s.free).map(s => Math.max(s.from, s.to)));
    // (Sprints and all-out efforts are ridden free: no target to check.)
    if (zone[g.label] && !w.steps.some(s => s.free)) { expect(hardest, id).toBeGreaterThanOrEqual(zone[g.label][0]); expect(hardest, id).toBeLessThanOrEqual(zone[g.label][1]); }
  }
  // A link's id is anyone's text: only the built-ins' own.
  expect(builtIn("constructor")).toBeUndefined();
  expect(builtIn("toString")).toBeUndefined();
  expect(workoutGroup("constructor")).toBeUndefined();
});

test("the 20-minute FTP test: its 20 minutes ridden free with the words for them, FTP 95 % of the best 20", () => {
  const w = builtIn("ftp-test-20")!, block = w.steps.findIndex(s => s.free && s.duration === 1200);
  expect(block).toBeGreaterThan(0);
  const at = workoutAt(w, stepStart(w, block) + 5, 250)!;
  expect(at.watts).toBeNull();
  expect(at.message).toMatch(/^Twenty minutes/);
  expect(FTP_TESTS["ftp-test-20"]).toEqual({ seconds: 1200, share: .95, inFree: true });
  expect(workoutGroup("ftp-test-20")!.label).toBe("Tests");
});

test("a typed workout: steps, ramps, watts, free ride, cadence and repeated sets", async () => {
  const { parseTextWorkout, workoutDuration } = await import("./workout");
  const w = parseTextWorkout(`Warmup
- 10m ramp 50-75%
- 1m30s 95% 100rpm

Main set 3x
- 10m 90%
- 5m 55%

Cooldown
- 5m 150w
- 30s free`, 250);
  expect(w.steps.length).toBe(2 + 6 + 2);
  expect(w.steps[0]).toEqual({ duration: 600, from: .5, to: .75 });
  expect(w.steps[1]).toEqual({ duration: 90, from: .95, to: .95, cadence: 100 });
  expect(w.steps.slice(2, 8).map(s => [s.duration, s.from])).toEqual([[600, .9], [300, .55], [600, .9], [300, .55], [600, .9], [300, .55]]);
  expect(w.steps[8]).toEqual({ duration: 300, from: .6, to: .6 });
  expect(w.steps[9]).toMatchObject({ duration: 30, free: true });
  expect(workoutDuration(w)).toBe(600 + 90 + 3 * 900 + 300 + 30);
  // Mistakes say which line and what to write.
  expect(parseTextWorkout("- 2min 80%\n- 45sec 120%", 250).steps.map(s => s.duration)).toEqual([120, 45]);
  expect(() => parseTextWorkout("- 90%", 250)).toThrow("Line 1");
  expect(() => parseTextWorkout("- 10m hard", 250)).toThrow("give a target");
  expect(() => parseTextWorkout("Just a heading", 250)).toThrow("at least one step");
  expect(() => parseTextWorkout("100x\n- 10m 90%", 250)).toThrow("8 hours");
});

test("a .zwo's text events: timed in their step (an interval set's across its repeats), entities read, shown 10 s; a running workout refused", () => {
  const w = parseZwo(`<workout_file><name>Words</name><sportType>bike</sportType><workout>
    <Warmup Duration="300" PowerLow="0.5" PowerHigh="0.75"><textevent timeoffset="10" message="Easy &amp; steady"/><textevent timeoffset="290" message="Here we go"/></Warmup>
    <IntervalsT Repeat="2" OnDuration="60" OffDuration="30" PowerOnLow="1.0" PowerOnHigh="1.2" OffPower="0.5"><textevent timeoffset="5" message="First one"/><textevent timeoffset="95" message="Second one"/><textevent timeoffset="70" message="Rest"/></IntervalsT>
    <FreeRide Duration="60"/>
  </workout></workout_file>`);
  expect(w.steps.map(s => s.messages?.map(m => `${m.at} ${m.text}`) ?? [])).toEqual([["10 Easy & steady", "290 Here we go"], ["5 First one"], ["10 Rest"], ["5 Second one"], [], []]);
  // A ramped interval rides as the ramp.
  expect([w.steps[1].from, w.steps[1].to]).toEqual([1, 1.2]);
  expect(workoutAt(w, 12, 250)?.message).toBe("Easy & steady");
  expect(workoutAt(w, 25, 250)?.message).toBeNull();
  expect(workoutAt(w, 300 + 60 + 15, 250)?.message).toBe("Rest");
  expect(() => parseZwo(`<workout_file><sportType>run</sportType><workout><SteadyState Duration="60" Power="1"/></workout></workout_file>`)).toThrow(/running workout/);
  // Kept through a room's group workout, made safe.
  expect(sanitizeWorkout({ name: "x", steps: [{ duration: 60, from: .5, to: .5, messages: [{ at: 70, text: "too late" }, { at: 3, text: "  go  " }, { at: 1, text: 5 }] }] })!.steps[0].messages).toEqual([{ at: 3, text: "go" }]);
});

// A file's cadence read as written: "92.5" showed 92.5 rpm, "250" nagged to spin up the whole step.
test("a .zwo's cadence is whole rpm, and only a pedalled one", () => {
  const w = parseZwo(`<workout_file><name>c</name><workout><SteadyState Duration="60" Power="0.9" Cadence="92.5"/><SteadyState Duration="60" Power="0.9" Cadence="250"/><IntervalsT Repeat="1" OnDuration="30" OffDuration="30" OnPower="1" OffPower=".5" Cadence="49.6" CadenceResting="0"/></workout></workout_file>`);
  expect(w.steps.map(s => s.cadence)).toEqual([93, undefined, 50, undefined]);
});
