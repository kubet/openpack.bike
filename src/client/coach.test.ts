import { expect, test } from "bun:test";

// Minimal localStorage and window for the stores.
const memory = new Map<string, string>();
(globalThis as { window?: unknown }).window ??= { addEventListener() {}, removeEventListener() {} };
(globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) };
const { startWorkout, stopWorkout } = await import("./workoutPlayer");
const { useGame } = await import("./store");
const { useSensors } = await import("./ble/state");
const { tickCoach, useCoach } = await import("./coach");
const { coachId, coachWorkout } = await import("@shared/coachPlan");

const heart = (bpm: number) => useSensors.setState({ devices: [{ id: "h", name: "H", kind: "hr" } as never], sources: { power: null, cadence: null, hr: "h", control: null }, readings: { h: { hr: { value: bpm, ts: performance.now() } } } });
const max = () => { const c = useCoach.getState(); return [c.hrMax, c.hrOwn]; };

test("the coach's maximum heart rate: a guess until the rider's own, set before or during the session, or held over it", () => {
  const game = useGame.getState();
  game.setFtp(250); game.setAgeSex(null, null); game.setHrMax(null);
  startWorkout(coachId("hard", 30), coachWorkout("hard", 30)); heart(140); tickCoach(1, true);
  expect(max()).toEqual([185, false]);
  // Set during the session: theirs from the next second (it stayed the guess until another session).
  game.setHrMax(165); tickCoach(1, true);
  expect(max()).toEqual([165, true]);
  game.setHrMax(null); tickCoach(1, true);
  expect(max()).toEqual([185, false]);
  // A heart held 15 s over the guess is theirs.
  for (let i = 0; i < 15; i++) { heart(190); tickCoach(1, true); }
  expect(max()).toEqual([190, true]);
  stopWorkout();
});
