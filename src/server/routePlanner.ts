// The planner behind "Draw on a map" (Custom route): the road between two points a rider clicked,
// by BRouter (a bike router on OpenStreetMap: brouter.de, free and key-free, or your own instance
// through BROUTER_URL), and places to start from, by Photon (komoot's OpenStreetMap search; your own
// through PHOTON_URL). Both are called by this server, never by the page: one User-Agent, a cache
// (the same leg asked twice is one request) and a pace per rider, so the public services see one
// polite client, and either can be swapped without touching the page.

const BROUTER_URL = (process.env.BROUTER_URL ?? "https://brouter.de").replace(/\/$/, "");
const PHOTON_URL = (process.env.PHOTON_URL ?? "https://photon.komoot.io").replace(/\/$/, "");
const USER_AGENT = "openpack/0.1 (route planner; one request per drawn leg; +https://openpack.bike)";
const TIMEOUT_MS = 20000;

/** How a leg is routed: on a road bike (BRouter's fastbike: tarmac, fast roads) or on gravel (its
 *  gravel profile: tracks and quiet lanes welcome). */
export type PlanProfile = "road" | "gravel";
const BROUTER_PROFILE: Record<PlanProfile, string> = { road: "fastbike", gravel: "gravel" };
export const isPlanProfile = (v: unknown): v is PlanProfile => v === "road" || v === "gravel";

/** A leg of a drawn route: its points ([longitude, latitude, elevation m, or null where the router
 *  has no height]), its length and the metres of it off tarmac (m). */
export interface PlannedLeg { coords: [number, number, number | null][]; length: number; unpaved: number; /** Metres of steps (a bike is carried there). */ steps: number }
/** A leg the planner couldn't give: `retry`, it (or the router) was busy or unreachable, so asking
 *  again later may work; otherwise there is no road to find there. */
export class PlanError extends Error { constructor(message: string, readonly retry = false) { super(message); } }
/** A place to start from. `bbox`: [west, south, east, north], when it has an extent. */
export interface PlannedPlace { name: string; detail: string; lon: number; lat: number; bbox?: [number, number, number, number] }

/** The longest leg asked for in one go (straight line, m): a click a country away is a slip. */
export const MAX_LEG_M = 100_000;

/** Ways off tarmac: their surface says so; a track graded 2 to 5 (gravel to soil); or a track,
 *  path or bridleway that names no surface (in OpenStreetMap those are mostly earth), unless the
 *  path is signed for bikes (a cycleway by another name, which maps and routers take as paved) or
 *  the track is graded 1 (solid: in OpenStreetMap, usually paved). */
const UNPAVED_SURFACE = /\bsurface=(unpaved|gravel|fine_gravel|compacted|dirt|earth|ground|grass|sand|pebblestone|mud|woodchips|rock)\b/;
const unpavedWay = (tags: string) => UNPAVED_SURFACE.test(tags) || /\btracktype=grade[2-5]\b/.test(tags) || (/\bhighway=(track|path|bridleway)\b/.test(tags) && !/\bsurface=/.test(tags) && !/\btracktype=grade1\b/.test(tags) && !/\bhighway=path\b.*\bbicycle=designated\b|\bbicycle=designated\b.*\bhighway=path\b/.test(tags));

/** BRouter's GeoJSON answer as a leg. Its `messages` table (a header row, then a row per stretch of
 *  one way: its distance and OpenStreetMap tags) gives the surface. */
export function readBrouter(json: unknown): PlannedLeg {
  const feature = (json as { features?: { geometry?: { coordinates?: unknown }; properties?: Record<string, unknown> }[] })?.features?.[0];
  const raw = feature?.geometry?.coordinates;
  if (!Array.isArray(raw) || raw.length < 2) throw new PlanError("No road found between those points.");
  const coords: [number, number, number | null][] = [];
  for (const c of raw) {
    if (!Array.isArray(c) || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) continue;
    // No height there (a gap in the router's elevation data): left out, filled in from its neighbours later.
    coords.push([+c[0].toFixed(6), +c[1].toFixed(6), Number.isFinite(c[2]) ? +(+c[2]).toFixed(1) : null]);
  }
  if (coords.length < 2) throw new PlanError("No road found between those points.");
  const props = feature!.properties ?? {}, length = Number(props["track-length"]);
  const table = Array.isArray(props.messages) ? props.messages as unknown[][] : [];
  const header = (table[0] ?? []) as unknown[], at = header.indexOf("Distance"), tagsAt = header.indexOf("WayTags");
  let unpaved = 0, steps = 0;
  if (at >= 0 && tagsAt >= 0) for (const row of table.slice(1)) {
    if (!Array.isArray(row)) continue;
    const tags = String(row[tagsAt] ?? ""), metres = Number(row[at]) || 0;
    if (unpavedWay(tags)) unpaved += metres;
    // A road profile still takes steps when they are the only short way: said, so the rider can avoid them.
    if (/\bhighway=steps\b/.test(tags)) steps += metres;
  }
  return { coords, length: Number.isFinite(length) ? length : 0, unpaved, steps };
}

/** Great-circle distance (m). */
export function haversine(a: [number, number], b: [number, number]): number {
  const r = Math.PI / 180, dLat = (b[1] - a[1]) * r, dLon = (b[0] - a[0]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const validPoint = (p: [number, number]) => Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 85;

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
/** Legs kept: the same leg asked again (an undo, a redraw, another rider) is one request. Up to
 *  LEG_POINTS points in all, the oldest dropped first (a 100 km leg is some 3,000). */
const legs = new Map<string, Promise<PlannedLeg>>(), legPoints = new Map<string, number>();
const LEG_POINTS = 1_000_000;
let keptPoints = 0;

/** The road from `from` to `to` ([longitude, latitude]) for this profile. */
export async function planLeg(from: [number, number], to: [number, number], profile: PlanProfile, request: Fetcher = fetch, who = "?"): Promise<PlannedLeg> {
  if (!validPoint(from) || !validPoint(to)) throw new PlanError("That point is off the map.");
  if (haversine(from, to) > MAX_LEG_M) throw new PlanError("Those points are too far apart: add a point between them.");
  const key = `${profile}:${from.map(v => v.toFixed(5))}:${to.map(v => v.toFixed(5))}`;
  const known = legs.get(key);
  if (known) return known;
  if (request === fetch && !publicPlanTurn(who)) throw new PlanError("The route planner is busy. Try again in a moment.", true);
  const url = `${BROUTER_URL}/brouter?lonlats=${from[0]},${from[1]}|${to[0]},${to[1]}&profile=${BROUTER_PROFILE[profile]}&alternativeidx=0&format=geojson`;
  const leg = (async () => {
    const busy = new PlanError("The route planner is not answering. Try again in a moment.", true);
    const response = await request(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => { throw busy; });
    const text = await response.text().catch(() => { throw busy; });
    // BRouter answers a point it can't place with a plain-text error ("… not mapped …").
    if (/not mapped|no track/i.test(text)) throw new PlanError("No road near that point: click closer to a road.");
    if (!response.ok || !text.startsWith("{")) throw busy;
    return readBrouter(JSON.parse(text));
  })();
  legs.set(key, leg);
  leg.then(l => { legPoints.set(key, l.coords.length); keptPoints += l.coords.length;
    while (keptPoints > LEG_POINTS && legs.size > 1) { const oldest = legs.keys().next().value!; keptPoints -= legPoints.get(oldest) ?? 0; legPoints.delete(oldest); legs.delete(oldest); } },
    () => legs.delete(key));
  return leg;
}

/** Places matching `q`, nearest the rider's view first when given (`near`: [longitude, latitude]). */
export async function searchPlaces(q: string, near?: [number, number], request: Fetcher = fetch): Promise<PlannedPlace[]> {
  const query = q.trim().slice(0, 120);
  if (query.length < 2) return [];
  const params = new URLSearchParams({ q: query, limit: "6", lang: "en" });
  if (near && validPoint(near)) { params.set("lon", near[0].toFixed(4)); params.set("lat", near[1].toFixed(4)); }
  if (request === fetch && !publicShare.photon?.take("all")) throw new PlanError("Place search is busy. Try again in a moment.", true);
  const response = await request(`${PHOTON_URL}/api/?${params}`, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new PlanError("Place search is not answering. Try again in a moment.", true);
  const json = await response.json() as { features?: { geometry?: { coordinates?: number[] }; properties?: Record<string, unknown> }[] };
  const out: PlannedPlace[] = [];
  for (const f of json.features ?? []) {
    const c = f.geometry?.coordinates, p = f.properties ?? {};
    if (!c || !Number.isFinite(c[0]) || !Number.isFinite(c[1]) || typeof p.name !== "string") continue;
    const detail = [p.city, p.state, p.country].filter((v, i, all) => typeof v === "string" && v !== p.name && all.indexOf(v) === i).join(", ");
    const e = p.extent as number[] | undefined;
    // Photon's extent is [west, north, east, south].
    out.push({ name: p.name, detail, lon: c[0], lat: c[1], ...(Array.isArray(e) && e.length === 4 && e.every(Number.isFinite) ? { bbox: [e[0], e[3], e[2], e[1]] as [number, number, number, number] } : {}) });
  }
  return out;
}

/** A rider's pace with the planner: `perSecond` requests a second, up to `burst` at once. */
export class Pace {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  constructor(private readonly perSecond: number, private readonly burst: number) {}
  take(who: string, now = Date.now()): boolean {
    const b = this.buckets.get(who) ?? { tokens: this.burst, at: now };
    b.tokens = Math.min(this.burst, b.tokens + (now - b.at) / 1000 * this.perSecond); b.at = now;
    if (b.tokens < 1) { this.buckets.set(who, b); return false; }
    b.tokens -= 1; this.buckets.set(who, b);
    if (this.buckets.size > 5000) this.buckets.delete(this.buckets.keys().next().value!);
    return true;
  }
  /** One taken for nothing given back (what it paced wasn't done). */
  give(who: string): void {
    const b = this.buckets.get(who);
    if (b) b.tokens = Math.min(this.burst, b.tokens + 1);
  }
}

/** All of openpack's requests to a public service, on top of each rider's own pace: a crowd within
 *  its riders' paces would still be more than one polite client. Not for an instance of our own
 *  (BROUTER_URL, PHOTON_URL, OVERPASS_URL set): its load is ours to size. */
export const publicShare = {
  brouter: process.env.BROUTER_URL ? null : new Pace(1, 10),
  photon: process.env.PHOTON_URL ? null : new Pace(2, 10),
  // Overpass asks for under about 10 000 queries a day from one client. Two threads ask it, each
  // with its own share (the main one loading routes, terrainWorker.ts preparing them): one in 20 s
  // each is 8 640 a day between them.
  overpass: process.env.OVERPASS_URL ? null : new Pace(1 / 20, 3),
};

/** A rider's part of openpack's share of the public planner, half of it: one address drawing as fast
 *  as its own pace allows (four legs a second) took the whole share, and every other rider's legs
 *  came back "busy". None with a planner of our own (BROUTER_URL). */
const riderPlanShare = process.env.BROUTER_URL ? null : new Pace(.5, 5);
/** Whether a leg may go to the public planner now: the rider's part, then openpack's share. */
export function publicPlanTurn(who: string, now = Date.now()): boolean {
  if (!publicShare.brouter || !riderPlanShare) return true;
  if (!riderPlanShare.take(who, now)) return false;
  if (publicShare.brouter.take("all", now)) return true;
  riderPlanShare.give(who);
  return false;
}
