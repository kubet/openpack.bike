import { expect, test } from "bun:test";
import { CHORDS, hz, MELODY } from "./menuLoop";

test("note names to pitch: A4 is 440 Hz, octaves double", () => {
  expect(hz("A4")).toBe(440);
  expect(hz("A5")).toBeCloseTo(880, 6);
  expect(hz("D2")).toBeCloseTo(73.416, 2);
  expect(hz("C#4")).toBeCloseTo(hz("Db4"), 9);
});

test("every note is in D minor (with the leading C#), and every tune note ends inside its bar", () => {
  const key = new Set(["D", "E", "F", "G", "A", "Bb", "C", "C#"]);
  const pitch = (n: string) => n.replace(/-?\d$/, "");
  for (const c of CHORDS) for (const n of [c.bass, ...c.keys]) expect(key.has(pitch(n))).toBe(true);
  for (const [bar, beat, beats, note] of MELODY) {
    expect(key.has(pitch(note))).toBe(true);
    expect(bar).toBeGreaterThanOrEqual(0); expect(bar).toBeLessThan(8);
    expect(beat + beats).toBeLessThanOrEqual(4);
  }
});
