import { describe, expect, test } from "bun:test";
import { amendSegmentEffort, beginRecording, currentRecording, noteRaceResult, noteSegmentEffort, recordTick, pendingResumeFor, setPendingResume, type SavedRide } from "./rideRecorder";

const point = (d: number) => () => ({ d, alt: 0, v: 5, p: 200 });

describe("ride recorder", () => {
  test("a new ride starts from nothing: the second under way when the last one was left stays with it", () => {
    beginRecording({ map: "oval", title: "Oval" });
    recordTick(1000, true, true, () => ({ d: 0, alt: 0, v: 8, p: 215, hr: 140, c: 90, src: "t" as const }));
    recordTick(2000, true, true, () => ({ d: 8, alt: 0, v: 8, p: 215, hr: 140, c: 90, src: "t" as const }));
    recordTick(2400, true, true, () => ({ d: 11, alt: 0, v: 8, p: 215, hr: 140, c: 90, src: "t" as const }));
    // Left mid-second; the next ride on the keyboard, no sensors.
    beginRecording({ map: "oval", title: "Oval" });
    recordTick(5000, true, true, () => ({ d: 0, alt: 0, v: 5, sp: 150, src: "k" as const }));
    const first = currentRecording()!.samples[0];
    expect(first.p).toBeUndefined();
    expect(first.hr).toBeUndefined();
    expect(first.c).toBeUndefined();
  });

  test("a ride carried on keeps its segment efforts", () => {
    beginRecording({ map: "oval", title: "Oval" });
    recordTick(1000, true, true, point(0));
    noteSegmentEffort({ id: "sprint", name: "Sprint", kind: "sprint", ms: 31000, rank: 1, at: 1500 } as never);
    const saved = { ...currentRecording()!, savedAt: 2000, s: 10, routeLength: 1000, closed: true, finished: false, stats: { distance: 10, time: 1, climb: 0, energy: 0, maxSpeed: 5, laps: 0, bestLapMs: 0 } } as unknown as SavedRide;
    beginRecording({ map: "oval", title: "Oval" }, saved);
    expect(currentRecording()!.efforts?.map(e => e.id)).toEqual(["sprint"]);
  });

  test("a late word for an effort past the cap leaves the kept efforts as they were", () => {
    beginRecording({ map: "oval", title: "Oval" });
    recordTick(1000, true, true, point(0));
    for (let i = 0; i < 200; i++) noteSegmentEffort({ id: i % 2 ? "kom" : "sprint", name: "S", kind: "sprint", ms: 30000 + i, rank: 0, at: i } as never);
    noteSegmentEffort({ id: "sprint", name: "S", kind: "sprint", ms: 25000, rank: 0, at: 300 } as never);
    amendSegmentEffort("sprint", 24900, 1);
    expect(currentRecording()!.efforts!.filter(e => e.ms === 24900 || e.rank === 1)).toEqual([]);
    // The 200th kept takes its late word.
    beginRecording({ map: "oval", title: "Oval" });
    recordTick(1000, true, true, point(0));
    for (let i = 0; i < 199; i++) noteSegmentEffort({ id: "kom", name: "S", kind: "kom", ms: 60000, rank: 0, at: i } as never);
    noteSegmentEffort({ id: "sprint", name: "S", kind: "sprint", ms: 30000, rank: 0, at: 300 } as never);
    amendSegmentEffort("sprint", 29500, 1);
    expect(currentRecording()!.efforts!.at(-1)).toMatchObject({ ms: 29500, rank: 1 });
  });

  test("starts on the first movement, one sample a second, pauses as timer events", () => {
    beginRecording({ map: "oval", title: "Oval" });
    recordTick(0, true, false, point(0));
    expect(currentRecording()!.samples).toHaveLength(0);
    for (let t = 1000; t <= 3950; t += 100) recordTick(t, true, true, point(t / 100));
    expect(currentRecording()!.samples.map(s => Math.floor(s.t / 1000))).toEqual([1, 2, 3]);
    recordTick(4000, false, true, point(40));
    recordTick(9000, false, false, point(40));
    recordTick(9100, true, false, point(40));
    recordTick(9200, true, true, point(41));
    expect(currentRecording()!.events).toEqual([{ t: 1000, kind: "start" }, { t: 4000, kind: "stop" }, { t: 9200, kind: "start" }]);
    expect(currentRecording()!.samples).toHaveLength(4);
  });

  test("power, cadence, heart rate and draft are the means of the second, not one tick's look", () => {
    beginRecording({ map: "oval", title: "Oval" });
    // 10 Hz ticks: 0 W for the first half of each second, 400 W for the second half; the strap only
    // answers on some ticks; the draft comes and goes.
    for (let t = 1000; t < 3000; t += 100) {
      const second = (t % 1000) >= 500;
      recordTick(t, true, true, () => ({ d: t / 100, alt: 0, v: 8, p: second ? 400 : 0, sp: second ? 400 : 0, ...(t % 300 === 0 ? { hr: 150 } : {}), dr: second ? 30 : 0, g: .02, src: "t" as const }));
    }
    recordTick(3000, true, true, () => ({ d: 30, alt: 0, v: 8, p: 0, sp: 0, dr: 0, g: .03, src: "t" as const }));
    const [, second, third] = currentRecording()!.samples;
    expect(second.p).toBe(200);
    expect(second.sp).toBe(200);
    expect(second.dr).toBe(15);
    expect(second.hr).toBe(150);
    expect(third.g).toBe(.03);
    // A pause starts the next second afresh.
    recordTick(3100, false, true, () => ({ d: 30, alt: 0, v: 0 }));
    for (let t = 9000; t <= 10000; t += 100) recordTick(t, true, true, () => ({ d: 31, alt: 0, v: 5, p: 300, sp: 300 }));
    expect(currentRecording()!.samples.at(-1)!.p).toBe(300);
  });

  test("a saved ride carries on with its samples, id and a closed pause", () => {
    beginRecording({ map: "oval", title: "Oval" });
    for (let t = 1000; t <= 5000; t += 1000) recordTick(t, true, true, point(t));
    const r = currentRecording()!;
    const saved: SavedRide = { ...r, samples: r.samples.slice(), events: r.events.slice(), savedAt: 6000, finished: false, s: 40, routeLength: 1366, closed: true, stats: { distance: 40, time: 4, climb: 0, energy: 800, maxSpeed: 5, laps: 0, bestLapMs: 0 } };
    setPendingResume(saved);
    expect(pendingResumeFor("figure8")).toBeNull();
    beginRecording({ map: "oval", title: "Oval" }, pendingResumeFor("oval"));
    const next = currentRecording()!;
    expect(next.id).toBe(saved.id);
    expect(next.events.at(-1)).toEqual({ t: 5000, kind: "stop" });
    recordTick(100000, true, true, point(50));
    expect(next.samples).toHaveLength(6);
    expect(saved.samples).toHaveLength(5);
  });
  test("a race's result goes with the ride once, and on into the ride carried on", () => {
    beginRecording({ map: "oval", title: "Oval" });
    const result = { at: 1000, distance: 1410, timeMs: 163_500, place: 4, of: 6, category: "kb" as const, verdict: "unmeasured" as const };
    noteRaceResult(result); noteRaceResult({ ...result, place: 5 });
    noteRaceResult({ ...result, at: 2000, place: 2 });
    expect(currentRecording()!.races!.map(r => [r.at, r.place])).toEqual([[1000, 4], [2000, 2]]);
    const saved = { ...currentRecording()!, savedAt: 3000, finished: false, s: 0, routeLength: 1410, closed: true, stats: { distance: 0, time: 0, climb: 0, energy: 0, maxSpeed: 0, laps: 0, bestLapMs: 0 } } as SavedRide;
    beginRecording({ map: "oval", title: "Oval" }, saved);
    expect(currentRecording()!.races).toHaveLength(2);
  });
});
