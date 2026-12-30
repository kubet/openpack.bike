import { expect, test } from "bun:test";
import { climbNamesIn } from "./climbNames";

// An imperial rider saw "HC climb · 13.6 km at 7.8%" beside the board's "8.5 mi".
test("an imported climb's name reads in the rider's units", () => {
  const segs = [{ id: "climb-1200", name: "HC climb · 13.6 km at 7.8%", startS: 1200, endS: 14800, kind: "kom" as const }, { id: "sprint", name: "Harbour Line", startS: 0, endS: 360 }];
  expect(climbNamesIn(segs as never, "imperial").map(s => s.name)).toEqual(["HC climb · 8.5 mi at 7.8%", "Harbour Line"]);
  expect(climbNamesIn(segs as never, "metric")[0].name).toBe("HC climb · 13.6 km at 7.8%");
});

// Read again after a change of units: the name follows (it kept the units it loaded in).
test("a climb's name follows a change of units", () => {
  const imperial = climbNamesIn([{ id: "climb-1200", name: "HC climb · 13.6 km at 7.8%", startS: 1200, endS: 14800, kind: "kom" }] as never, "imperial");
  expect(climbNamesIn(imperial, "metric")[0].name).toBe("HC climb · 13.6 km at 7.8%");
});
