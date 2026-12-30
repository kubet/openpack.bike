// Rides saved in this browser: a guest has no account, so this is where a ride waits to be
// continued or downloaded. IndexedDB, because a ride of a few hours holds thousands of samples.
// One entry per ride: saving it again replaces the entry.
import type { SavedRide } from "../rideRecorder";
import { encodeFitActivity } from "./fitExport";
import { saveFile } from "../download";
// The rides' database: "openpack". A browser that once held several riders (an earlier version's
// household profiles) keeps reading the one of the rider it was set to last.
function ridesDatabase(): string {
  try {
    const v = JSON.parse(localStorage.getItem("op:profiles") ?? "null");
    if (v && typeof v.active === "string" && /^[a-z0-9]{1,12}$/.test(v.active) && v.active !== "main") return `openpack-${v.active}`;
  } catch { /* storage blocked or the index unreadable: the original */ }
  return "openpack";
}
const STORE = "rides";
let opening: Promise<IDBDatabase> | null = null;

function database(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(ridesDatabase(), 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: "id" }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Browser storage is unavailable."));
    request.onblocked = () => reject(new Error("Browser storage is busy in another tab."));
  }).catch(error => { opening = null; throw error; });
  return opening;
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode), request = work(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = () => reject(tx.error ?? request.error ?? new Error("Browser storage failed."));
    tx.onabort = () => reject(tx.error ?? new Error("Browser storage is full."));
  });
}

export async function putSavedRide(ride: SavedRide): Promise<void> { await run("readwrite", store => store.put(ride)); }
export function getSavedRide(id: string): Promise<SavedRide | undefined> { return run("readonly", store => store.get(id) as IDBRequest<SavedRide | undefined>); }
export async function deleteSavedRide(id: string): Promise<void> { await run("readwrite", store => store.delete(id)); }
/** Newest first. */
/** Rides this browser keeps; saving another lets the oldest go. */
export const SAVED_RIDES_KEPT = 20;

/** Deletes all but the newest `keep` rides. Counted first: reading every ride's seconds back (tens
 *  of MB, on the main thread) only when there is one to let go, not on each autosave. */
export async function pruneSavedRides(keep = SAVED_RIDES_KEPT): Promise<void> {
  if (await run("readonly", store => store.count()) <= keep) return;
  const rides = await listSavedRides();
  for (const ride of rides.slice(keep)) await deleteSavedRide(ride.id);
}

/** The ride a crash or reload interrupted on this route: not ended, not finished, saved within
 *  `withinMs`. Reopening the route continues it. */
export async function interruptedRide(map: string, withinMs: number, now = Date.now()): Promise<SavedRide | undefined> {
  const rides = await listSavedRides();
  return rides.find(r => r.map === map && !r.ended && !r.finished && now - r.savedAt <= withinMs);
}

/** A ride kept here is for the rider it was ridden by (its owner) or one ridden signed out; while
 *  who is here isn't known (the account still being asked, or not reached), any. */
export const ridersRide = (ride: { owner?: string }, status: string, me?: string) => !ride.owner || ride.owner === me || status === "checking" || status === "offline";

/** Marks a saved ride as left on purpose (see SavedRide.ended). */
export async function markRideEnded(id: string, unsent = false): Promise<void> {
  const ride = await getSavedRide(id);
  if (ride && (!ride.ended || !!ride.unsent !== unsent)) await putSavedRide({ ...ride, ended: true, unsent });
}

/** A ride of this long or more (s) is a pace to race: your best one on a route rides as its ghost. */
export const GHOST_BEST_MIN_S = 300;
/** The routes with a ride of yours to race (GHOST_BEST_MIN_S or more; yours: ridersRide), by route:
 *  the route's length as each was ridden (a ghost only races the route as it was: ghostRaces). */
export async function ghostRoutes(status = "offline", me?: string): Promise<Map<string, number[]>> {
  const lengths = new Map<string, number[]>();
  for (const r of await listSavedRides().catch(() => [])) if (whole(r) && ridersRide(r, status, me) && measuredRide(r)) lengths.set(r.map, [...(lengths.get(r.map) ?? []), r.routeLength]);
  return lengths;
}
/** A ride on measured power nearly all the way: one to call your best (a keyboard ride at 50 km/h
 *  was). Its measured metres (a trainer or power meter, on your own legs: not towed by the group,
 *  not estimated from wheel speed, not with the signal lost); an older ride's samples. */
export function measuredRide(ride: Pick<SavedRide, "samples" | "stats">): boolean {
  if (ride.stats.measured !== undefined) return ride.stats.distance > 0 && ride.stats.measured >= .95 * ride.stats.distance;
  let moving = 0, measured = 0;
  for (const s of ride.samples) if (s.v > .5) { moving++; if (s.src ? s.src === "t" && s.p !== undefined : s.p !== undefined) measured++; }
  return moving > 0 && measured >= .95 * moving;
}
/** A ride to race: GHOST_BEST_MIN_S or more, or one to a point-to-point route's finish (a 2 km climb
 *  takes 4 min), not one left early (a 40-second ride was your last). */
const whole = (r: Pick<SavedRide, "stats" | "finished">) => r.finished || r.stats.time >= GHOST_BEST_MIN_S;
/** Your rides on a route to race, newest first (whole; yours: ridersRide; the route as it was
 *  ridden: ghostRaces; not `except`, the ride under way), and your best of them, fastest first: on
 *  measured power. */
export function ridesToRace(rides: readonly SavedRide[], map: string, length: number, status: string, me?: string, except?: string) {
  const here = rides.filter(r => r.map === map && r.id !== except && whole(r) && ridersRide(r, status, me) && ghostRaces(r.routeLength, length)).sort((a, b) => b.savedAt - a.savedAt);
  const best = here.filter(measuredRide).sort((a, b) => b.stats.distance / b.stats.time - a.stats.distance / a.stats.time);
  return { here, best };
}
/** A ride's ghost races the route only as it was ridden: its length now within 1 % (a route built
 *  again since rides another road). The ghost race (rideGhostLive) and the lists both ask this. */
export const ghostRaces = (rideLength: number, routeLength: number) => Math.abs(rideLength - routeLength) < routeLength * .01;
export async function listSavedRides(): Promise<SavedRide[]> {
  const rides = await run("readonly", store => store.getAll() as IDBRequest<SavedRide[]>);
  return rides.sort((a, b) => b.savedAt - a.savedAt);
}

/** Downloads a ride as a .FIT activity file. */
export function downloadFit(ride: { title: string; samples: SavedRide["samples"]; events: SavedRide["events"]; stats: SavedRide["stats"] }) {
  const bytes = encodeFitActivity({ samples: ride.samples, events: ride.events, totals: ride.stats });
  const start = new Date(ride.samples[0].t), pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}-${pad(start.getHours())}${pad(start.getMinutes())}`;
  const name = `openpack-${ride.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "ride"}-${stamp}.fit`;
  void saveFile(new Blob([bytes], { type: "application/vnd.ant.fit" }), name).catch(() => {});
}
