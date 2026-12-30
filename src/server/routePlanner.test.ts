import { expect, test } from "bun:test";
import { MAX_LEG_M, Pace, PlanError, haversine, planLeg, publicShare, readBrouter, searchPlaces, publicPlanTurn } from "./routePlanner";

// BRouter's answer for a gravel leg up Fruška Gora (its first points and last, its whole surface table).
const GRAVEL = { features: [{ geometry: { coordinates: [[19.852893, 45.17496, 219.25], [19.852762, 45.175138, 219.0], [19.852537, 45.175316, 218.75], [19.880548, 45.160956, 464.25]] }, properties: { "track-length": "4044", messages: [["Longitude", "Latitude", "Elevation", "Distance", "CostPerKm", "ElevCost", "TurnCost", "NodeCost", "InitialCost", "WayTags", "NodeTags", "Time", "Energy"], ["19852155", "45175764", "215", "107", "8516", "0", "3", "0", "0", "reversedirection=yes highway=path surface=dirt", "", "13", "1986"], ["19851656", "45176586", "209", "104", "8516", "0", "11", "0", "0", "highway=path surface=ground", "", "24", "2711"], ["19851624", "45176642", "209", "7", "2096", "0", "2", "0", "0", "reversedirection=yes highway=track surface=ground tracktype=grade3 foot=yes bicycle=yes", "", "25", "2763"], ["19854250", "45179439", "309", "417", "8560", "6653", "158", "0", "0", "reversedirection=yes highway=path", "", "472", "69863"], ["19869047", "45171234", "413", "1690", "3144", "6315", "180", "0", "0", "highway=track surface=ground tracktype=grade3 foot=yes bicycle=yes mtb:scale=0", "", "1245", "185759"], ["19876407", "45162165", "474", "1344", "3144", "3568", "105", "0", "0", "highway=track surface=ground tracktype=grade3 mtb:scale=0", "", "1701", "254209"], ["19880548", "45160956", "464", "375", "8560", "0", "70", "0", "0", "highway=path", "", "1761", "263173"]] } }] };
const paved = (tags: string) => ({ features: [{ geometry: { coordinates: [[19.83, 45.26, 77], [19.86, 45.25, 80]] }, properties: { "track-length": "3756", messages: [["Distance", "WayTags"], ["3756", tags]] } }] });

test("a BRouter leg: its points with their heights, its length, and the metres off tarmac", () => {
  const leg = readBrouter(GRAVEL);
  expect(leg.coords[0]).toEqual([19.852893, 45.17496, 219.3]);
  expect(leg.coords.at(-1)).toEqual([19.880548, 45.160956, 464.3]);
  expect(leg.length).toBe(4044);
  // Dirt and ground, graded tracks, and paths that name no surface: all of it.
  expect(leg.unpaved).toBe(4044);
  expect(readBrouter(paved("highway=secondary surface=asphalt")).unpaved).toBe(0);
  expect(readBrouter(paved("highway=cycleway")).unpaved).toBe(0);
  expect(readBrouter(paved("highway=track surface=asphalt")).unpaved).toBe(0);
  expect(readBrouter(paved("highway=track")).unpaved).toBe(3756);
  expect(() => readBrouter({ features: [] })).toThrow(/No road found/);
});

test("a leg is asked once, too far a click is refused, and BRouter's plain-text errors read as advice", async () => {
  let calls = 0, asked = "";
  const ok = async (url: string) => { calls++; asked = url; return new Response(JSON.stringify(GRAVEL)); };
  const a: [number, number] = [19.852893, 45.17496], b: [number, number] = [19.880548, 45.160956];
  await planLeg(a, b, "gravel", ok); await planLeg(a, b, "gravel", ok);
  expect(calls).toBe(1);
  expect(asked).toContain("profile=gravel");
  expect(asked).toContain("lonlats=19.852893,45.17496|19.880548,45.160956");
  await planLeg(a, b, "road", ok);
  expect(asked).toContain("profile=fastbike");
  await expect(planLeg([0, 0], [2, 0], "road", ok)).rejects.toThrow(/too far apart/);
  expect(haversine([0, 0], [2, 0])).toBeGreaterThan(MAX_LEG_M);
  const unmapped = async () => new Response("to-position not mapped in existing datafile", { status: 400 });
  await expect(planLeg([19.9, 45.3], [19.91, 45.31], "road", unmapped)).rejects.toThrow(/click closer to a road/);
  // A failed leg isn't kept: asked again, it is asked again.
  let tries = 0;
  const flaky = async () => (++tries === 1 ? new Response("busy", { status: 503 }) : new Response(JSON.stringify(paved("highway=residential"))));
  await expect(planLeg([19.7, 45.2], [19.71, 45.21], "road", flaky)).rejects.toThrow(/not answering/);
  expect((await planLeg([19.7, 45.2], [19.71, 45.21], "road", flaky)).length).toBe(3756);
});

test("places from Photon: name, where it is, and its extent as west, south, east, north", async () => {
  let asked = "";
  const photon = async (url: string) => { asked = url; return new Response(JSON.stringify({ features: [
    { geometry: { coordinates: [19.8451756, 45.2551338] }, properties: { name: "Novi Sad", state: "Vojvodina", country: "Serbia", extent: [19.7639858, 45.321896, 19.9316453, 45.2212565] } },
    { geometry: { coordinates: [16.77, 46.01] }, properties: { name: "Novi sad", country: "Croatia" } },
    { geometry: {}, properties: { name: "nowhere" } },
  ] })); };
  const places = await searchPlaces("Novi Sad", [19.8, 45.2], photon);
  expect(places).toEqual([
    { name: "Novi Sad", detail: "Vojvodina, Serbia", lon: 19.8451756, lat: 45.2551338, bbox: [19.7639858, 45.2212565, 19.9316453, 45.321896] },
    { name: "Novi sad", detail: "Croatia", lon: 16.77, lat: 46.01 },
  ]);
  expect(asked).toContain("lon=19.8000&lat=45.2000");
  expect(await searchPlaces(" a ", undefined, photon)).toEqual([]);
});

test("a rider's pace: a burst, then so many a second", () => {
  const pace = new Pace(2, 3);
  expect([0, 0, 0, 0].map(() => pace.take("me", 1000))).toEqual([true, true, true, false]);
  expect(pace.take("me", 1500)).toBe(true);
  expect(pace.take("me", 1500)).toBe(false);
  expect(pace.take("someone else", 1500)).toBe(true);
});

test("a path signed for bikes is a cycleway: paved unless it says otherwise", () => {
  expect(readBrouter(paved("highway=path bicycle=designated foot=designated")).unpaved).toBe(0);
  expect(readBrouter(paved("highway=path bicycle=designated surface=gravel")).unpaved).toBe(3756);
  expect(readBrouter(paved("highway=path foot=designated")).unpaved).toBe(3756);
});

test("no height from the router stays no height (filled in later), not sea level", () => {
  const leg = readBrouter({ features: [{ geometry: { coordinates: [[19.8, 45.2, 120], [19.81, 45.21], [19.82, 45.22, 124]] }, properties: { "track-length": "2000" } }] });
  expect(leg.coords.map(c => c[2])).toEqual([120, null, 124]);
});

test("a graded-1 track is solid ground, paved; the planner says which failures are worth asking again", async () => {
  expect(readBrouter(paved("highway=track tracktype=grade1")).unpaved).toBe(0);
  const busy = await planLeg([19.5, 45.1], [19.51, 45.11], "road", async () => new Response("overloaded", { status: 503 })).catch(e => e);
  expect(busy).toBeInstanceOf(PlanError); expect(busy.retry).toBe(true);
  const offline = await planLeg([19.6, 45.1], [19.61, 45.11], "road", async () => { throw new TypeError("fetch failed"); }).catch(e => e);
  expect(offline.retry).toBe(true);
  const noRoad = await planLeg([19.7, 45.1], [19.71, 45.11], "road", async () => new Response("from-position not mapped in existing datafile", { status: 400 })).catch(e => e);
  expect(noRoad.retry).toBe(false); expect(noRoad.message).toMatch(/click closer to a road/);
});

test("steps on a leg are counted (the rider is told), and a gap in the heights stays a gap", () => {
  // BRouter's road profile along the Danube quay in Novi Sad: steps, then a footway with no heights.
  const leg = readBrouter({ features: [{ geometry: { coordinates: [[19.84417, 45.23841, 79], [19.8442, 45.23837, 79], [19.84438, 45.23842], [19.85096, 45.23281]] }, properties: { "track-length": "916", messages: [["Distance", "WayTags"], ["15", "highway=footway surface=asphalt"], ["15", "highway=steps"], ["816", "reversedirection=yes highway=footway surface=asphalt"]] } }] });
  expect(leg.steps).toBe(15);
  expect(leg.coords.map(c => c[2])).toEqual([79, 79, null, null]);
});

// All of openpack's requests to the public router are one polite client: past its share, a leg is
// "busy, try again" before any request is made (each rider's own pace is on top of this).
test("past openpack's share of the public router, a leg is busy without a request", async () => {
  const realFetch = globalThis.fetch, share = publicShare.brouter;
  let asked = 0;
  globalThis.fetch = (async () => { asked++; return new Response(JSON.stringify({ features: [{ geometry: { coordinates: [[0, 0, 1], [0.001, 0, 1]] }, properties: { "track-length": "111" } }] })); }) as unknown as typeof fetch;
  publicShare.brouter = new Pace(0, 2);
  try {
    const leg = (i: number) => planLeg([10 + i / 100, 45], [10 + i / 100, 45.001], "road").then(() => "ok", (e: PlanError) => e.retry ? "busy" : e.message);
    expect([await leg(1), await leg(2), await leg(3)]).toEqual(["ok", "ok", "busy"]);
    expect(asked).toBe(2);
  } finally { globalThis.fetch = realFetch; publicShare.brouter = share; }
});

// What a pace was taken for and wasn't done gives its place back (a refused import, a busy server).
test("a pace given back can be taken again, never past its burst", () => {
  const pace = new Pace(1 / 86_400, 2);
  expect([pace.take("me", 0), pace.take("me", 0), pace.take("me", 0)]).toEqual([true, true, false]);
  pace.give("me");
  expect(pace.take("me", 0)).toBe(true);
  pace.give("me"); pace.give("me"); pace.give("me");
  expect([pace.take("me", 0), pace.take("me", 0), pace.take("me", 0)]).toEqual([true, true, false]);
});

// One rider drawing as fast as their own pace allows (four legs a second) took all of openpack's
// share of the public planner, and every other rider's legs came back "busy": each rider gets half.
test("one rider can't spend everyone's share of the public planner", () => {
  let fast = 0;
  for (let t = 0; t < 10_000; t += 250) if (publicPlanTurn("fast", 1_000_000 + t)) fast++;
  expect(fast).toBeLessThanOrEqual(11);
  const other = [0, 1, 2, 3, 4].filter(i => publicPlanTurn("other", 1_010_000 + i)).length;
  expect(other).toBe(5);
});
