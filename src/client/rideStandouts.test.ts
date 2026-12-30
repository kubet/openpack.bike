import { expect, test } from "bun:test";
import { standouts } from "./rideStandouts";
import type { Fitness, RideAnalysisDoc } from "./accountAnalysis";

const doc = (over: Partial<RideAnalysisDoc> = {}) => ({
  summary: { power: { source: "measured" } },
  efforts: [{ label: "5s", s: 5, w: 900, wkg: 12, startS: 0, startD: 0 }, { label: "5min", s: 300, w: 342.4, wkg: 4.7, startS: 0, startD: 0 }, { label: "20min", s: 1200, w: 296, wkg: 4.1, startS: 0, startD: 0 }],
  ...over,
}) as unknown as RideAnalysisDoc;
const point = (s: number, ride: string) => ({ s, w: 0, ride, at: "", start: 0 });
const fit = (rides: number, all: [number, string][], ninety: [number, string][]) => ({ rides, curveAll: all.map(([s, r]) => point(s, r)), curve90: ninety.map(([s, r]) => point(s, r)) }) as unknown as Fitness;

test("bests: the ride's own, ever before 90 days, longest first; none on the first rides", () => {
  const f = fit(5, [[5, "old"], [300, "r1"], [1200, "old"]], [[5, "r1"], [300, "r1"], [1200, "r1"]]);
  expect(standouts(doc(), "r1", f).map(s => s.text)).toEqual(["Your best ever: 5-min 342 W.", "Your best in 90 days: 20-min 296 W, 5-sec 900 W."]);
  expect(standouts(doc(), "r1", fit(2, [[300, "r1"]], [[300, "r1"]]))).toEqual([]);
  expect(standouts(doc(), "r2", f)).toEqual([]);
});

test("W′ from the model: run down, or past it; an FTP guess says nothing", () => {
  const wbal = (min: number, breach = false, source = "model") => doc({ wbal: { cp: 280, wPrime: 20000, source, min, minAt: 2290, end: 15000, breach, series: [] } } as never);
  expect(standouts(wbal(1800), "r1", null)[0].text).toBe("W′, your reserve above critical power, down to 9% at 38:10.");
  expect(standouts(wbal(-500, true), "r1", null)[0].text).toStartWith("Past your modelled W′ at 38:10");
  expect(standouts(wbal(9000), "r1", null)).toEqual([]);
  expect(standouts(wbal(1000, false, "ftp"), "r1", null)).toEqual([]);
});

test("decoupling only when it applies; at most three lines", () => {
  const hr = (pct: number, applies: boolean) => doc({ summary: { power: { source: "measured" }, hr: { avg: 140, max: 170, decoupling: { pct, applies } } } } as never);
  expect(standouts(hr(3.14, true), "r1", null)[0].text).toBe("Heart rate held steady against power: decoupling 3.1%, under the 5% line.");
  expect(standouts(hr(8.2, true), "r1", null)[0].text).toContain("over the 5% line");
  expect(standouts(hr(8.2, false), "r1", null)).toEqual([]);
  const all = doc({ summary: { power: { source: "measured" }, hr: { avg: 1, max: 1, decoupling: { pct: 2, applies: true } } }, wbal: { cp: 1, wPrime: 100, source: "model", min: 5, minAt: 10, end: 0, breach: false, series: [] } } as never);
  expect(standouts(all, "r1", fit(5, [[300, "r1"]], [[1200, "r1"]])).length).toBe(3);
});
