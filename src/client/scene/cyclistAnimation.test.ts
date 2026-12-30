import { describe, expect, test } from "bun:test";
import * as THREE from "three";
import { CRANK_LEVEL_PHASES, CYCLING_BLEND_SAMPLES, CYCLING_CLIPS, CYCLING_DROPS_SAMPLES, CyclingAnimationClock, CyclistAnimator, cadenceFromPower, climbingCadence, cyclingBlendWeights, cyclingClipWeights, SEAT_BOUT_S, STAND_BOUT_S, STANDING_ROCK_ROLL, STANDING_ROCK_YAW } from "./cyclistAnimation";

describe("cycling animation blending", () => {
  test("standing effort rocks laterally on the pedal phase and settles when coasting", () => {
    const clock = new CyclingAnimationClock();
    clock.position = -1; clock.cadenceRpm = 90;
    const input = { speedMps: 9, cadenceRpm: 90, posture: "standing" as const };
    expect(clock.update(0, input).bikeRoll).toBeCloseTo(STANDING_ROCK_ROLL, 8);
    clock.phase = .5;
    expect(clock.update(0, input).bikeRoll).toBeCloseTo(-STANDING_ROCK_ROLL, 8);
    clock.phase = .25;
    expect(clock.update(0, input).bikeRoll).toBeCloseTo(0, 8);
    expect(clock.update(0, input).bikeYaw).toBeCloseTo(STANDING_ROCK_YAW, 8);
    clock.cadenceRpm = 0;
    expect(clock.update(0, { ...input, cadenceRpm: 0 }).bikeRoll).toBe(0);
    clock.position = 0; clock.cadenceRpm = 90;
    expect(clock.update(0, { ...input, posture: "seated" }).bikeRoll).toBe(0);
  });
  test("uses only adjacent phase-compatible poses with normalized weights", () => {
    for (let x = -1; x <= 1; x += 0.013) {
      const weights = cyclingBlendWeights(x);
      expect(weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
      const active = weights.flatMap((weight, i) => weight > 0 ? [i] : []);
      expect(active.length).toBeLessThanOrEqual(2);
      if (active.length === 2) expect(active[1] - active[0]).toBe(1);
    }
  });

  test("posture changes never reset the shared pedal phase", () => {
    const clock = new CyclingAnimationClock(.37);
    clock.cadenceRpm = 90;
    for (const posture of ["standing", "victory", "seated"] as const) {
      const before = clock.phase;
      clock.update(1 / 60, { speedMps: 10, cadenceRpm: 90, posture });
      expect(clock.phase).toBeCloseTo((before + .025) % 1, 9);
    }
  });

  test("can raise arms while the pedal clock is stopped", () => {
    const clock = new CyclingAnimationClock(.42);
    for (let i = 0; i < 180; i++) clock.update(1 / 60, { speedMps: 0, cadenceRpm: 0, posture: "victory" });
    expect(clock.phase).toBeCloseTo(.42, 10);
    expect(clock.position).toBeCloseTo(1, 4);
  });

  test("victory overrides a forced sprint and keeps a light pedal stroke while rolling", () => {
    const clock = new CyclingAnimationClock();
    for (let i = 0; i < 120; i++) clock.update(1 / 60, { speedMps: 8, powerW: 0, posture: "standing", celebrating: true });
    const sample = clock.update(0, { speedMps: 8, powerW: 0, posture: "standing", celebrating: true });
    expect(sample.posture).toBe("victory");
    expect(sample.cadenceRpm).toBeCloseTo(60, 2);
    expect(clock.update(0, { speedMps: 8, posture: "standing", celebrating: false }).posture).toBe("standing");
  });

  test("power hysteresis prevents standing/seated chatter", () => {
    const clock = new CyclingAnimationClock();
    for (let i = 0; i < 30; i++) clock.update(1 / 60, { speedMps: 8, powerW: 500 });
    expect(clock.update(0, { speedMps: 8, powerW: 280 }).posture).toBe("standing");
    for (let i = 0; i < 20; i++) clock.update(1 / 60, { speedMps: 8, powerW: 220 });
    expect(clock.update(0, { speedMps: 8, powerW: 280 }).posture).toBe("standing");
    for (let i = 0; i < 50; i++) clock.update(1 / 60, { speedMps: 8, powerW: 220 });
    expect(clock.update(0, { speedMps: 8, powerW: 220 }).posture).toBe("seated");
  });

  test("retargeting a transition is position-continuous and goes through seated", () => {
    const clock = new CyclingAnimationClock();
    for (let i = 0; i < 60; i++) clock.update(1 / 60, { speedMps: 8, posture: "standing" });
    const before = clock.position;
    clock.update(0, { speedMps: 8, posture: "victory" });
    expect(clock.position).toBe(before);
    let crossedSeated = false;
    for (let i = 0; i < 120; i++) {
      const old = clock.position;
      clock.update(1 / 60, { speedMps: 8, posture: "victory" });
      if (old <= 0 && clock.position >= 0) crossedSeated = true;
      expect(Math.abs(clock.position - old)).toBeLessThan(.15);
    }
    expect(crossedSeated).toBe(true);
  });

  test("wheel spin follows road speed even when pedalling is stopped", () => {
    const root = new THREE.Group();
    const rider = new THREE.Object3D(); rider.name = "Rider"; root.add(rider);
    const wheel = new THREE.Object3D(); wheel.name = "Empty_FrontWheel"; root.add(wheel);
    const clips = CYCLING_CLIPS.map((name, i) => new THREE.AnimationClip(name, 1, [
      new THREE.NumberKeyframeTrack("Rider.position[y]", [0, 1], [i, i]),
      new THREE.QuaternionKeyframeTrack("Empty_FrontWheel.quaternion", [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
    ]));
    const animator = new CyclistAnimator(root, clips, { wheelRadius: .5 });
    animator.update(.1, { speedMps: 5, cadenceRpm: 0 });
    expect(animator.clock.phase).toBe(0);
    expect(wheel.quaternion.angleTo(new THREE.Quaternion())).toBeCloseTo(1, 6);
    animator.dispose();
  });

  test("the drops branch carries Seated's share, two adjacent samples at a time", () => {
    expect(CYCLING_CLIPS.length).toBe(CYCLING_BLEND_SAMPLES.length + CYCLING_DROPS_SAMPLES.length);
    const seated = CYCLING_CLIPS.indexOf("Seated"), branch = [seated, ...CYCLING_DROPS_SAMPLES.map((s) => CYCLING_CLIPS.indexOf(s.name))];
    for (let d = 0; d <= 1; d += .01) {
      const weights = cyclingClipWeights(0, d);
      expect(weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
      const active = weights.flatMap((w, i) => w > 1e-12 ? [branch.indexOf(i)] : []);
      expect(active.every((k) => k >= 0)).toBe(true);
      expect(active.length).toBeLessThanOrEqual(2);
      if (active.length === 2) expect(active[1] - active[0]).toBe(1);
    }
    expect(cyclingClipWeights(0, 1)[CYCLING_CLIPS.indexOf("Drops")]).toBe(1);
    expect(cyclingClipWeights(-1, 0)).toEqual([...cyclingBlendWeights(-1), 0, 0, 0, 0]);
  });

  test("a steep pitch gets the rider out of the saddle at its foot, then in bouts, and seated where it eases", () => {
    const clock = new CyclingAnimationClock(.5), ride = (s: number, input: { speedMps: number; powerW: number; gradePct: number }) => { for (let t = 0; t < s; t += 1 / 30) clock.update(1 / 30, input); return clock.update(0, input).posture; };
    const pitch = { speedMps: 3.5, powerW: 220, gradePct: 8.5 };
    // 1 s up the pitch: standing; 9 s: seated; 33 s: into the next bout, standing again.
    expect(ride(1, pitch)).toBe("standing");
    expect(ride(STAND_BOUT_S, pitch)).toBe("seated");
    expect(ride(SEAT_BOUT_S, pitch)).toBe("standing");
    expect(ride(2, { ...pitch, gradePct: 5 })).toBe("seated");
    // Riders seeded apart rise together at the foot, then out of step.
    const riders = [.1, .9].map(phase => new CyclingAnimationClock(phase)), upAt = riders.map(() => -1);
    for (let t = 0; t < 40; t += 1 / 30) riders.forEach((r, i) => { if (r.update(1 / 30, pitch).posture === "standing" && t > STAND_BOUT_S + 1 && upAt[i] < 0) upAt[i] = t; });
    expect(Math.abs(upAt[0] - upAt[1])).toBeGreaterThan(5);
  });

  test("estimated legs turn slower uphill, slowest out of the saddle; a measured cadence is kept", () => {
    const flat = cadenceFromPower(220);
    expect(climbingCadence(flat, 0, false)).toBe(flat);
    expect(climbingCadence(flat, 8.5, false)).toBeCloseTo(flat - 19.5, 6);
    expect(climbingCadence(flat, 8.5, true)).toBe(68);
    expect(climbingCadence(flat, 25, false)).toBe(55);
    expect(climbingCadence(0, 8, true)).toBe(0);
    const clock = new CyclingAnimationClock();
    for (let i = 0; i < 120; i++) clock.update(1 / 30, { speedMps: 3, powerW: 220, cadenceRpm: 88, gradePct: 9 });
    expect(clock.cadenceRpm).toBeCloseTo(88, 1);
  });

  test("a gentle climb, a fast rider or coasting stays seated on any grade", () => {
    for (const input of [{ speedMps: 4, powerW: 220, gradePct: 6 }, { speedMps: 8.5, powerW: 220, gradePct: 9 }, { speedMps: 3, powerW: 40, gradePct: 9 }]) {
      const clock = new CyclingAnimationClock();
      for (let i = 0; i < 60; i++) clock.update(1 / 30, input);
      expect(clock.update(0, input).posture).toBe("seated");
    }
  });

  test("a fast descent takes the drops after a moment, and the road levelling gives them back", () => {
    const clock = new CyclingAnimationClock();
    const descent = { speedMps: 15, powerW: 60, gradePct: -6 };
    for (let i = 0; i < 30; i++) clock.update(1 / 60, descent);
    expect(clock.update(0, descent).posture).toBe("seated");
    for (let i = 0; i < 120; i++) clock.update(1 / 60, descent);
    const tucked = clock.update(0, descent);
    expect(tucked.posture).toBe("drops");
    expect(tucked.drops).toBeCloseTo(1, 3);
    // A sprint downhill stands; a slow descent stays on the hoods.
    for (const input of [{ speedMps: 15, powerW: 450, gradePct: -6 }, { speedMps: 8, powerW: 60, gradePct: -6 }]) {
      const other = new CyclingAnimationClock();
      for (let i = 0; i < 180; i++) other.update(1 / 60, input);
      expect(other.drops).toBe(0);
    }
    const level = { speedMps: 14, powerW: 60, gradePct: 0 };
    for (let i = 0; i < 20; i++) clock.update(1 / 60, level);
    expect(clock.update(0, level).posture).toBe("drops");
    for (let i = 0; i < 90; i++) clock.update(1 / 60, level);
    expect(clock.update(0, level).posture).toBe("seated");
    expect(clock.drops).toBeLessThan(.01);
  });

  test("from the drops the hands come back to the hoods before the rider stands", () => {
    const clock = new CyclingAnimationClock();
    for (let i = 0; i < 90; i++) clock.update(1 / 60, { speedMps: 12, cadenceRpm: 90, posture: "drops" });
    expect(clock.drops).toBeCloseTo(1, 3);
    let wasTucked = true;
    for (let i = 0; i < 120; i++) {
      clock.update(1 / 60, { speedMps: 12, cadenceRpm: 90, posture: "standing" });
      if (clock.position < -.05) expect(wasTucked).toBe(false);
      wasTucked = clock.drops > .02;
    }
    expect(clock.position).toBeCloseTo(-1, 3);
    expect(clock.drops).toBe(0);
  });

  test("coasting in the drops brings the pedals level the shorter way round", () => {
    for (const start of [.1, .3, .6, .8]) {
      const clock = new CyclingAnimationClock(start);
      for (let i = 0; i < 120; i++) clock.update(1 / 60, { speedMps: 15, cadenceRpm: 0, posture: "drops" });
      const gap = Math.min(...CRANK_LEVEL_PHASES.map((level) => Math.abs(((clock.phase - level + 1.5) % 1) - .5)));
      expect(gap).toBeLessThan(1e-6);
    }
    // On the hoods a stopped crank stays where it stopped.
    const hoods = new CyclingAnimationClock(.2);
    for (let i = 0; i < 60; i++) hoods.update(1 / 60, { speedMps: 15, cadenceRpm: 0, posture: "seated" });
    expect(hoods.phase).toBeCloseTo(.2, 12);
  });
});
