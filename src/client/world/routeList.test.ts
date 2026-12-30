import { expect, test } from "bun:test";
import { importedRouteName, orderRoutes, readableTitle, routeTitle } from "./routeList";

test("ids never become route names; people's names do", () => {
  for (const id of ["UW258GFNIPA5VGL2UTOK8PTEQU", "UW258GFNIPA5VGL2UTOK8PTEQU.fit", "3f2b9c1e-8a44-4b8e-9d1a-2c3b4d5e6f70", "a94f02c7d1e3b5a6", "12345678901", "route_0123456789abcdef0123456789abcdef", "", "  "])
    expect(readableTitle(id)).toBeNull();
  for (const [raw, shown] of [["Morning_Ride", "Morning Ride"], ["Col du Galibier", "Col du Galibier"], ["Morning_Ride_2024_09_30.gpx", "Morning Ride 2024 09 30"], ["ALPE", "ALPE"], ["Ride", "Ride"], ["Etape 2024", "Etape 2024"]])
    expect(readableTitle(raw)).toBe(shown);
});

test("an imported route is named by its track, its file, or the day it was ridden", () => {
  expect(importedRouteName("UW258GFNIPA5VGL2UTOK8PTEQU.fit", undefined, Date.UTC(2026, 8, 30, 9))).toMatch(/^Ride of .*2026$/);
  expect(importedRouteName("activity_12345678901.gpx", "Sunday loop to the lake")).toBe("Sunday loop to the lake");
  expect(importedRouteName("Evening-hills.gpx", "   ")).toBe("Evening hills");
  expect(importedRouteName("9f86d081884c7d65.fit")).toBe("Imported route");
});

test("a route saved with an id reads as its kind and length", () => {
  expect(routeTitle({ name: "route_x", title: "UW258GFNIPA5VGL2UTOK8PTEQU", length: 31000, saved: true, source: "real" }, "metric")).toBe("Real-world ride · 31 km");
  expect(routeTitle({ name: "route_y", title: "Lake loop", length: 5000, saved: true, source: "loop" }, "metric")).toBe("Lake loop");
});

test("your routes first as kept; the open road by riders now, then how often you ride it, then shortest", () => {
  const r = (name: string, length: number, saved?: true) => ({ name, title: name, length, ...(saved ? { saved } : {}) });
  const { yours, open } = orderRoutes([r("mine-new", 9000, true), r("tour", 98000), r("loop", 1400), r("busy", 50000), r("fav", 2300), r("mine-old", 3000, true)], new Map([["busy", 3]]), new Map([["fav", 5], ["loop", 1]]));
  expect(yours.map(x => x.name)).toEqual(["mine-new", "mine-old"]);
  expect(open.map(x => x.name)).toEqual(["busy", "fav", "loop", "tour"]);
});

test("a catalog route is listed for the modes it is made for; your own routes by their grades", async () => {
  const { routeSuits } = await import("./routeList");
  const none = new Map<string, number[]>();
  const crit = { name: "harbour_crit", length: 3000, climb: 10, maxGrade: 3, climbGrade: 2, descentGrade: 1, modes: ["race", "workout", "coach"] };
  const fondo = { name: "fjord_fondo", length: 68000, climb: 710, maxGrade: 6.5, climbGrade: 6.5, descentGrade: 6, modes: ["group"] };
  const flatOwn = { name: "route_a", length: 20000, climb: 40, maxGrade: 2, climbGrade: 1.5, descentGrade: 1.5 };
  const hillyOwn = { name: "route_b", length: 20000, climb: 600, maxGrade: 9, climbGrade: 7, descentGrade: 7 };
  expect(routeSuits("free", none)).toBeNull();
  for (const [mode, want] of [["race", [true, false, true, true]], ["group", [false, true, true, true]], ["workout", [true, false, true, false]], ["coach", [true, false, true, false]]] as [string, boolean[]][]) {
    const suits = routeSuits(mode, none)!;
    expect({ mode, got: [crit, fondo, flatOwn, hillyOwn].map(r => suits(r)) }).toEqual({ mode, got: want });
  }
});

// The workout tab's note read metres to an imperial rider.
test("why a road isn't for training, in the rider's units", async () => {
  const { notForTraining } = await import("./routeList");
  expect(notForTraining({ length: 10_000, climb: 20, maxGrade: 7, climbGrade: 6, descentGrade: 2 }, "imperial")).toBe("It climbs 6.0 % for 1640 ft.");
  expect(notForTraining({ length: 10_000, climb: 150, maxGrade: 4, climbGrade: 3, descentGrade: 2 }, "imperial")).toBe("It climbs 79 ft every mile.");
  expect(notForTraining({ length: 10_000, climb: 150, maxGrade: 4, climbGrade: 3, descentGrade: 2 })).toBe("It climbs 15 m every kilometre.");
});
