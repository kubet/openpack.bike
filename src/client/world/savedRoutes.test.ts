import { expect, test, beforeEach } from "bun:test";

// Minimal localStorage for the store.
const memory = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) };
const { rememberRoute, forgetRoute, useSavedRoutes, routeKindLabel, measureKeptRoutes } = await import("./savedRoutes");

const route = (id: string, name: string, length: number, real: boolean) => ({ closed: true, length, controlPoints: [], meta: { routeId: id, name, description: "", biome: "alpine", weather: "sunny", world: "alpine", imported: { format: "gpx", sourcePoints: 10, warnings: [] }, ...(real ? { realWorld: {} } : {}) } }) as never;
beforeEach(() => { useSavedRoutes.setState({ routes: [] }); memory.clear(); });

test("importing the same ride again replaces it; a different kind or ride is kept", () => {
  rememberRoute(route("route_" + "a".repeat(32), "Sunday Morning Cycle", 76700, true));
  rememberRoute(route("route_" + "b".repeat(32), "Sunday Morning Cycle", 76780, true));      // re-import
  rememberRoute(route("route_" + "c".repeat(32), "Sunday Morning Cycle", 76700, false));     // stylized copy
  rememberRoute(route("route_" + "d".repeat(32), "Sunday Morning Cycle", 135600, true));     // the FIT (longer) ride
  const names = useSavedRoutes.getState().routes.map(r => r.name[6]);
  expect(names).toEqual(["d", "c", "b"]);
  expect(routeKindLabel(useSavedRoutes.getState().routes[2])).toBe("Your ride · Real world");
  forgetRoute("route_" + "c".repeat(32));
  expect(useSavedRoutes.getState().routes.length).toBe(2);
  expect(JSON.parse(memory.get("op:savedRoutes")!).length).toBe(2);
});

// A kept route says what the server's copy says now: prepared again for new street data, Brandon's
// list said 73.4 km ↑1,402 m for a road served at 73.7 km ↑3,394. One ask for them all; a route the
// server leaves out, or answers for with something that isn't a number, keeps its own.
test("kept routes take the numbers of the server's copies, once a visit", async () => {
  const id = (c: string) => "route_" + c.repeat(32);
  const kept = (c: string, length: number, climb: number) => ({ name: id(c), title: c, biome: "alpine", weather: "sunny", length, cps: 10, segmentCount: 0, saved: true as const, climb, maxGrade: 4, kickUp: 4, climbGrade: 3, descentGrade: 3 });
  useSavedRoutes.setState({ routes: [kept("a", 73400, 1402), kept("b", 5000, 50), kept("c", 9000, 90)] });
  const asked: string[] = [], real = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    asked.push(url);
    return new Response(JSON.stringify({ ok: true, routes: {
      [id("a")]: { length: 73700, climb: 3394, maxGrade: 12.1, kickUp: 11.4, climbGrade: 9.2, descentGrade: 9.8 },
      [id("c")]: { length: 9000, climb: "lots", maxGrade: 1, kickUp: 1, climbGrade: 1, descentGrade: 1 },
    } }));
  }) as typeof fetch;
  try { await measureKeptRoutes(); await measureKeptRoutes(); } finally { globalThis.fetch = real; }
  expect(asked).toEqual([`/api/routes/listed?names=${id("a")},${id("b")},${id("c")}`]);
  const [a, b, c] = useSavedRoutes.getState().routes;
  expect([a.length, a.climb, a.kickUp, a.descentGrade, a.title]).toEqual([73700, 3394, 11.4, 9.8, "a"]);
  expect([b.length, b.climb]).toEqual([5000, 50]);
  expect([c.climb, c.maxGrade]).toEqual([90, 4]);
  expect(JSON.parse(memory.get("op:savedRoutes")!)[0].climb).toBe(3394);
});
