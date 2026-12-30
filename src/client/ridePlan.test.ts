import { expect, test } from "bun:test";
import { planParams, raceDistances, raceOption, readPlan, withoutPlan } from "./ridePlan";
import { raceDistanceLabel, raceLap } from "./raceStandings";
import { CATALOG_ROUTES } from "@shared/catalogRoutes";
import { compileBlueprint } from "@shared/routeBlueprint";

test("a plan goes to the ride in its address and comes out again; anything else is free riding", () => {
  const roundTrip = (plan: Parameters<typeof planParams>[0]) => readPlan(`?map=oval&${new URLSearchParams(planParams(plan))}`);
  expect(roundTrip({ mode: "workout", workout: "sweet-spot-3x10" })).toEqual({ mode: "workout", workout: "sweet-spot-3x10" });
  expect(roundTrip({ mode: "workout", workout: "planned-12345" })).toEqual({ mode: "workout", workout: "planned-12345" });
  expect(roundTrip({ mode: "race", raceM: 5000 })).toEqual({ mode: "race", raceM: 5000 });
  expect(roundTrip({ mode: "race", raceM: 5000, tt: true })).toEqual({ mode: "race", raceM: 5000, tt: true });
  expect(roundTrip({ mode: "group", together: true })).toEqual({ mode: "group", together: true });
  expect(roundTrip({ mode: "ghost" })).toEqual({ mode: "ghost" });
  expect(roundTrip({ mode: "free" })).toBeNull();
  // Made-up values in a link start nothing.
  expect(readPlan("?mode=workout&workout=../../etc")).toBeNull();
  expect(readPlan("?mode=race&race=99")).toBeNull();
  expect(readPlan("?mode=race&race=1e9")).toBeNull();
  expect(readPlan("?mode=fly")).toBeNull();
  // Taken out, the rest of the address stays.
  expect(withoutPlan("?map=oval&mode=race&race=5000&tt=1&room=abc123")).toBe("?map=oval&room=abc123");
  expect(withoutPlan("?mode=ghost")).toBe("");
});

test("a race's lengths fit the route: laps of a loop, a point-to-point route's finish first, then round distances", () => {
  // A loop is raced in laps (a 5 km race on a 1.4 km loop ended 1.5 km into a lap)...
  expect(raceDistances(1410, true, "metric").map(o => o.label)).toEqual(["1 lap · 1.4 km", "2 laps · 2.8 km", "3 laps · 4.2 km", "5 laps · 7 km", "10 laps · 14.1 km", "20 laps · 28.2 km"]);
  // ...or over less than a lap; six choices at most, the most laps left out first.
  expect(raceDistances(3157, true, "metric").map(o => o.label)).toEqual(["1 lap · 3.2 km", "2 laps · 6.3 km", "3 laps · 9.5 km", "5 laps · 15.8 km", "10 laps · 31.6 km", "2 km"]);
  // The home page's chips short: the lap's length once.
  expect(raceDistances(3157, true, "metric").map(o => o.chip)).toEqual(["1 lap · 3.2 km", "2 laps", "3 laps", "5 laps", "10 laps", "2 km"]);
  expect(raceDistances(8500, true, "metric").map(o => o.label)).toEqual(["1 lap · 8.5 km", "2 laps · 17 km", "3 laps · 25.5 km", "5 laps · 42.5 km", "2 km", "5 km"]);
  expect(raceDistances(24000, true, "metric").map(o => o.label)).toEqual(["1 lap · 24 km", "2 laps · 48 km", "2 km", "5 km", "10 km", "20 km"]);
  // Longer than a race may be: shorter distances only.
  expect(raceDistances(167000, true, "metric").map(o => o.m)).toEqual([2000, 5000, 10000, 20000]);
  expect(raceDistances(6000, false, "metric").map(o => o.m)).toEqual([5990, 2000, 5000]);
  // From further along a point-to-point route, only what's left of it.
  expect(raceDistances(6000, false, "metric", 4000).map(o => o.m)).toEqual([1990]);
  // A loop too short for a race of one lap: raced in more.
  expect(raceDistances(300, true, "imperial").map(o => o.m)).toEqual([600, 900, 1500, 3000, 6000]);
  expect(raceDistances(300, false, "metric")).toEqual([]);
});

// A lap's length is said from the lap, rounded once: Valley Classic's 24,249.75 m lap, raced to its
// metre (24,250), read 24.3 km beside the route's 24.2.
test("a race of laps says the laps' length, rounded once", () => {
  const options = raceDistances(24249.75, true, "metric");
  expect(options.map(o => o.label).slice(0, 2)).toEqual(["1 lap · 24.2 km", "2 laps · 48.5 km"]);
  expect(options.map(o => o.m).slice(0, 2)).toEqual([24250, 48500]);
});

// A race is said the same on its chip as on the race panel, the ride's summary and a scheduled race
// (raceDistanceLabel), on every catalog route, in km and miles; a race of laps chosen when the route
// list's lengths were whole metres (n of them) too.
test("each race chip says its length as the race panel says it", () => {
  const off: string[] = [];
  for (const bp of CATALOG_ROUTES) {
    const { map } = compileBlueprint(bp), L = map.length, closed = map.closed !== false;
    for (const units of ["metric", "imperial"] as const) for (const o of raceDistances(L, closed, units)) {
      const chip = o.label.split(" · ").at(-1), laps = /^(\d+) laps? · /.exec(o.label)?.[1];
      const said = [raceDistanceLabel(o.m, L, closed, units), ...(laps ? [raceDistanceLabel(Number(laps) * Math.round(L), L, closed, units)] : [])];
      for (const s of said) if (s !== chip) off.push(`${bp.id} ${o.label}: panel ${s}`);
      if (laps && Number(laps) > 1 && raceLap(o.m, L, closed)?.of !== Number(laps)) off.push(`${bp.id} ${o.label}: panel laps ${raceLap(o.m, L, closed)?.of}`);
    }
  }
  expect(off).toEqual([]);
});

// A race kept (the home page's last pick) or scheduled when the route list's lengths were whole
// metres is the same race: 2 laps of Dune Rollers were 16,996 m, now 16,997.
test("a race kept from before is still its chip", () => {
  const options = raceDistances(8498.32, true, "metric");
  expect(raceOption(options, 16996, 8498.32, true)?.label).toBe("2 laps · 17 km");
  expect(raceOption(options, 5000, 8498.32, true)?.label).toBe("5 km");
  expect(raceOption(options, 12345, 8498.32, true)).toBeUndefined();
});

// "To the finish · 150.0 km" was offered on a long point-to-point route: the room races 100 km at most.
test("a race to the finish is offered only within a race's longest", () => {
  expect(raceDistances(150_000, false, "metric").some(o => o.label.startsWith("To the finish"))).toBe(false);
  expect(raceDistances(18_000, false, "metric").some(o => o.label.startsWith("To the finish"))).toBe(true);
});
