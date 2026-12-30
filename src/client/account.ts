// A rider's account (the Go API behind /api/v1): riding needs none. Signed in, a free account keeps
// saved rides for its plan's window, lifetime progress, the rider's settings on every device, and
// friends. This module is the client's only door to it.
import type { Board, MyEffort } from "./segmentBoards";
import { create } from "zustand";
import { isNativeApp, nativeCall } from "./native/bridge";
import { track } from "./umami";
import { isUnits, UNITS_KEY, useUnits } from "./units";
import { HUD_KEY, normalizeHud, useHud } from "./hudPrefs";
import type { RaceResult, SavedRide } from "./rideRecorder";
import { encodeFitActivity } from "./world/fitExport";
import { gzipStream } from "./rideStream";
import { parseFit } from "./world/fitImport";
import { summarizeOutdoorRide } from "@shared/outdoorRide";
import { normalizeAppearance } from "@shared/appearance";
import { mergeBadges } from "./routeBadges";
import { normalizeBikeAppearance } from "@shared/bikeAppearance";
import { isPackLevel } from "@shared/protocol";
import { useGame, type GhostChoice } from "./store";
import { useSensors, type ControlPreference } from "./ble/state";
import { applyPlanDoc } from "./trainingPlan";
import { cleanGoal } from "./weekGoal";

export interface AccountUser { id: string; email: string; name: string; tier: "free" | "paid"; friendCode: string; createdAt: number }
export interface AccountPlan { tier: string; rideDays: number; maxRides: number; maxRideBytes: number; maxFriends: number; /** Your own kit and paint colours (else the presets). */ customLooks?: boolean; /** Ask your rides. */ ask?: boolean; /** The live coach as you ride. */ coach?: boolean }
export interface AccountTotals { rides: number; movingSeconds: number; distanceMeters: number; climbMeters: number; energyKilojoules: number }
export interface Badge { id: string; name: string; detail: string; earned: boolean }
/** A pedalled ride of the last 8 days: its start (Unix ms) and moving seconds (the weekly goal's). */
export interface Ridden { at: number; s: number }
export interface Progress { xp: number; level: number; levelXp: number; nextLevelXp: number; streakWeeks: number; bestStreak: number; badges: Badge[] }
export interface ServerRide { id: string; clientId: string; routeKey: string; routeName: string; startedAt: number; movingSeconds: number; distanceMeters: number; climbMeters: number; fitBytes: number; expiresAt?: number; /** Its races, as the game recorded them. */ races?: RaceResult[] }
export interface UploadStatus { provider: string; status: "pending" | "done" | "failed"; externalId?: string; error?: string }
export interface AppState { available: boolean; connected: boolean; account?: string }
/** `riding`: the route a friend rides now; `ridingRoom`: their private room's code, to join them
 *  there; `ridingPrivate`: in a private ride with other people (its link is theirs to share). */
export interface Friend { id: string; name: string; friendCode: string; since: number; riding?: string; ridingRoom?: string; ridingPrivate?: boolean }
/** A friend riding now whom the app can take you to (not in someone else's private ride). */
export const joinable = (f: Friend) => !!f.riding && !f.ridingPrivate;
export interface FriendList { friendCode: string; friends: Friend[]; incoming: Friend[]; outgoing: Friend[] }

type Status = "checking" | "guest" | "signedIn" | "offline";
interface AccountState {
  status: Status; user?: AccountUser; plan?: AccountPlan; totals?: AccountTotals; progress?: Progress; week?: Ridden[];
  /** The ways in this server offers (signed out): Google, and emailed codes (off without SMTP). */
  signIn?: { google: boolean; email?: boolean };
  /** Why the last Google sign-in didn't finish. */
  googleError?: string;
}
export const useAccount = create<AccountState>(() => ({ status: "checking" }));

/** A call to the account API: the body on success, else the API's rider-facing message. */
export async function api<T>(method: string, path: string, body?: unknown): Promise<{ ok: true; data: T } | { ok: false; status: number; message: string; data?: unknown }> {
  let res: Response;
  try {
    const init: RequestInit = { method, credentials: "same-origin" };
    if (body instanceof FormData) init.body = body;
    else if (body !== undefined) { init.body = JSON.stringify(body); init.headers = { "Content-Type": "application/json" }; }
    res = await fetch("/api/v1" + path, init);
  } catch {
    return { ok: false, status: 0, message: "No connection. Check the network and try again." };
  }
  if (res.status === 204) return { ok: true, data: undefined as T };
  // Every answer but a 204 is JSON (backend writeJSON): one that won't read arrived cut off (a tab
  // sent to the background mid-answer on iOS Safari) and is no answer at all, not an empty one.
  let data: T & { error?: { message?: string } } | null = null, whole = true;
  try { data = await res.json(); } catch { whole = false; }
  if (res.ok) return whole ? { ok: true, data: data as T } : { ok: false, status: 0, message: "No connection. Check the network and try again." };
  if (res.status === 401 && useAccount.getState().status === "signedIn") { useAccount.setState({ status: "guest", user: undefined, plan: undefined, totals: undefined, week: undefined }); stopPreferenceSync(); }
  return { ok: false, status: res.status, message: data?.error?.message ?? "Something went wrong. Try again.", data };
}

/** A timed segment's board (backend: segments.go): each rider's best, the first ten, over the last
 *  24 hours or all time, and your own place when signed in; null when it can't be read. */
export async function segmentBoard(map: string, segment: string, cat: "trainer" | "kb", period: "day" | "all", solo = false): Promise<Board | null> {
  const res = await api<Board>("GET", `/segments/board?${new URLSearchParams({ map, segment, cat, period, ...(solo ? { solo: "1" } : {}) })}`);
  return res.ok ? res.data : null;
}

/** The signed-in rider's own efforts on a route's segments, newest first (Segment Lab); null when
 *  they can't be read. */
export async function myEfforts(map: string): Promise<MyEffort[] | null> {
  const res = await api<{ efforts: MyEffort[] }>("GET", `/me/segments?${new URLSearchParams({ map })}`);
  return res.ok ? res.data.efforts : null;
}

/** At the start: learns whether this browser is signed in, asking again while the account can't be
 *  reached (every `retryMs`, and when the browser is back online). Offline all visit, a rider's rides
 *  never reached their account and its numbers never showed. `then` once it has answered. */
export function refreshAccountUntilReached(then: () => void, retryMs = 60_000) {
  let timer: ReturnType<typeof setTimeout> | undefined, done = false;
  const online = () => { clearTimeout(timer); void attempt(); };
  const attempt = async () => {
    await refreshAccount().catch(() => {});
    if (done) return;
    if (useAccount.getState().status === "offline") { clearTimeout(timer); timer = setTimeout(attempt, retryMs); return; }
    done = true;
    if (typeof window.removeEventListener === "function") window.removeEventListener("online", online);
    then();
  };
  if (typeof window.addEventListener === "function") window.addEventListener("online", online);
  void attempt();
}

/** Learns whether this browser is signed in (at start, and after signing in or out). */
export async function refreshAccount() {
  // The session answers a guest with no user (not a 401: no error in every guest's console).
  listenForGoogle();
  const res = await api<{ user: AccountUser | null; plan: AccountPlan; totals: AccountTotals; progress: Progress; week?: Ridden[]; routes?: { map: string; at: number }[]; signIn?: { google: boolean; email?: boolean } }>("GET", "/session");
  const user = res.ok ? res.data.user : null;
  if (res.ok && user) {
    // The routes this account rode whole, from any device (routeBadges.ts), in before the lists
    // that tick them hear the account is in.
    const { routes, ...account } = res.data;
    if (routes) mergeBadges(routes);
    useAccount.setState({ status: "signedIn", ...account, user, googleError: undefined });
    // The account's name is the rider's name, on every device.
    const game = useGame.getState();
    if (game.myName !== user.name) game.setName(user.name);
    startPreferenceSync(user.id);
  } else {
    useAccount.setState({ status: res.ok || res.status === 401 ? "guest" : "offline", user: undefined, plan: undefined, totals: undefined, progress: undefined, week: undefined, signIn: res.ok ? res.data.signIn : undefined });
    stopPreferenceSync();
  }
}

export const GOOGLE_SIGN_IN_URL = "/api/v1/auth/google/start";
let googleChannel: BroadcastChannel | null = null;

/** The Google sign-in window's word, to every tab: it can't reach the tab that opened it (Google's
 *  pages cut that link), so it says so on a channel of this site, then closes. */
function listenForGoogle() {
  if (googleChannel || typeof BroadcastChannel === "undefined") return;
  googleChannel = new BroadcastChannel("openpack-account");
  googleChannel.onmessage = (e) => {
    const word = e.data as { google?: string; message?: string } | null;
    if (word?.google === "ok") { track("signed-in", { method: "google" }); void refreshAccount(); }
    else if (word?.google === "error") useAccount.setState({ googleError: word.message || "Google sign-in didn't finish. Try again." });
  };
}

/** Signs in with Google in a window of its own, so a ride keeps going; a blocked window goes the
 *  whole page there instead (and comes back to the profile's Account tab). In the OpenPack app,
 *  the system's sign-in sheet (Google refuses web views) hands back a code the app redeems here. */
export function signInWithGoogle() {
  listenForGoogle();
  useAccount.setState({ googleError: undefined });
  if (isNativeApp()) { void signInInApp(); return; }
  const left = Math.max(0, window.screenX + (window.outerWidth - 500) / 2), top = Math.max(0, window.screenY + (window.outerHeight - 640) / 2);
  const popup = window.open(`${GOOGLE_SIGN_IN_URL}?popup=1`, "openpack-google", `popup,width=500,height=640,left=${left},top=${top}`);
  if (!popup) location.assign(GOOGLE_SIGN_IN_URL);
}

async function signInInApp() {
  try {
    const back = await nativeCall<{ code?: string; verifier?: string; error?: string } | null>("googleSignIn", { url: new URL(GOOGLE_SIGN_IN_URL, location.href).href });
    if (!back) return; // the rider closed the sheet
    if (back.error || !back.code) { useAccount.setState({ googleError: back.error || "Google sign-in didn't finish. Try again." }); return; }
    const res = await api("POST", "/auth/google/app", { code: back.code, verifier: back.verifier });
    if (!res.ok) { useAccount.setState({ googleError: res.message }); return; }
    track("signed-in", { method: "google-app" });
    await refreshAccount();
  } catch (error) {
    useAccount.setState({ googleError: (error as Error).message || "Google sign-in didn't finish. Try again." });
  }
}

/** Emails a sign-in code. In development the API returns it as devCode. */
export async function startSignIn(email: string) {
  const res = await api<{ sent: boolean; devCode?: string }>("POST", "/auth/email/start", { email });
  return res.ok ? { ok: true as const, devCode: res.data.devCode } : { ok: false as const, message: res.message };
}

export async function finishSignIn(email: string, code: string, name: string) {
  const res = await api<{ user: AccountUser; created: boolean }>("POST", "/auth/email/verify", { email, code, name });
  if (!res.ok) return { ok: false as const, message: res.message };
  track("signed-in", { method: "email" });
  await refreshAccount();
  return { ok: true as const, created: res.data.created };
}

export async function signOut() {
  // Not signed out (no connection, an error): nothing of the rider's goes, or a tab still signed in
  // saved the emptied settings to the account; the page says they still are.
  if (!(await api("POST", "/auth/logout")).ok) { await refreshAccount(); return; }
  // The rider's own settings go with them: on a shared browser the next one saw their weight, FTP
  // and age, and an account made next took them as its own. The page starts afresh without them.
  stopPreferenceSync();
  forgetRiderSettings();
  location.reload();
}

/** Deletes the account and everything it keeps; `confirmEmail` must be the account's email. */
export async function deleteAccount(confirmEmail: string) {
  const res = await api("DELETE", "/me", { confirmEmail });
  if (!res.ok) return res.message;
  await refreshAccount();
  return null;
}

export async function renameAccount(name: string) {
  if (useAccount.getState().status !== "signedIn") return;
  const res = await api<{ user: AccountUser }>("PATCH", "/me", { name });
  if (res.ok) useAccount.setState({ user: res.data.user });
}

// ---- Rides

/** Keeps a saved ride in the account too (saving it again replaces it). `final`: the rider has
 *  left the ride, so it goes to their connected apps, when it was ridden on a trainer or power
 *  meter (a basic trainer's wheel speed too): one on the keyboard alone is play, not a ride for
 *  Strava. Resolves to a message for the rider when it could not, or null. Does nothing when signed out. */
export async function syncRide(ride: SavedRide, final = false): Promise<string | null> {
  if (useAccount.getState().status !== "signedIn" || ride.samples.length < 2) return null;
  // Ridden on another account (a browser two riders share): never into this one; kept for its own.
  if (ride.owner && ride.owner !== useAccount.getState().user?.id) return "This ride was ridden on another account.";
  const form = new FormData();
  form.set("ride", JSON.stringify(rideSummary(ride)));
  form.set("fit", new Blob([encodeFitActivity({ samples: ride.samples, events: ride.events, totals: ride.stats })], { type: "application/vnd.ant.fit" }), "ride.fit");
  // Its seconds for the account's analysis (rideStream.ts); the FTP only when the rider set one.
  const game = useGame.getState(), ftpSet = (() => { try { return localStorage.getItem("op:ftp") !== null; } catch { return false; } })();
  const stream = await gzipStream(ride, { weightKg: game.myWeightKg, ftp: ftpSet ? game.myFtp : null, age: game.myAge, hrMax: game.myHrMax }).catch(() => null);
  if (stream) form.set("stream", stream, "ride.json.gz");
  if (final && ride.samples.some(s => s.src ? s.src !== "k" : s.p !== undefined)) form.set("final", "1");
  const res = await api<{ ride: ServerRide; analysis?: unknown }>("POST", "/me/rides", form);
  if (!res.ok) return res.message;
  const me = await api<{ totals: AccountTotals; progress: Progress; week?: Ridden[] }>("GET", "/me");
  if (me.ok) useAccount.setState({ totals: me.data.totals, progress: me.data.progress, week: me.data.week });
  // A finished ride whose seconds the server couldn't read this time (busy as many riders left at
  // once): not done, so it is sent again with them (rideAutosave.ts); without them a ride grown past
  // its last judged save never went to its apps.
  if (final && stream && typeof res.data.analysis === "string" && res.data.analysis.startsWith("Busy")) return res.data.analysis;
  return null;
}

/** The ride's line in the account (POST /me/rides). The ride counts energy in joules; the
 *  account in kilojoules. */
export function rideSummary(ride: SavedRide) {
  return {
    clientId: ride.id, routeKey: ride.map, routeName: ride.title.slice(0, 120) || ride.map, startedAt: Math.round(ride.samples[0].t),
    // The rider's own week for the streak (as the weekly goal's): their UTC offset as it began.
    tzOffsetMin: -new Date(ride.samples[0].t).getTimezoneOffset(),
    movingSeconds: Math.round(ride.stats.time), distanceMeters: ride.stats.distance, climbMeters: ride.stats.climb,
    energyKilojoules: Math.round(ride.stats.energy) / 1000, laps: ride.stats.laps,
    ...(ride.plannedEvent ? { plannedEvent: ride.plannedEvent } : {}),
    // Its races, so the account shows how they went on any device.
    ...(ride.races?.length ? { races: ride.races.slice(0, 20) } : {}),
  };
}

/** Adds a ride ridden outside, from the device's FIT file: it counts toward totals and the streak.
 *  Adding the same file again replaces it. Resolves to a message for the rider when it could not. */
export async function addOutdoorRide(file: File): Promise<string | null> {
  if (file.size > 2 * 1024 * 1024) return "Choose a ride file under 2 MB.";
  const bytes = await file.arrayBuffer();
  let summary;
  try { summary = summarizeOutdoorRide(parseFit(bytes)); } catch (error) { return (error as Error).message; }
  if (!summary) return "That file has no timed ride in it.";
  const form = new FormData(), day = new Date(summary.startedAt);
  form.set("ride", JSON.stringify({
    clientId: `outdoor-${summary.startedAt}-${summary.distanceMeters}`, routeKey: "outdoor", routeName: `Outdoor ride · ${day.toLocaleDateString(undefined, { day: "numeric", month: "short" })}`,
    startedAt: summary.startedAt, movingSeconds: summary.movingSeconds, distanceMeters: summary.distanceMeters, climbMeters: summary.climbMeters, energyKilojoules: 0, laps: 0,
    tzOffsetMin: -day.getTimezoneOffset(),
  }));
  form.set("fit", new Blob([bytes], { type: "application/vnd.ant.fit" }), file.name);
  const res = await api("POST", "/me/rides", form);
  if (!res.ok) return res.message;
  await refreshAccount();
  return null;
}

export async function accountRides(): Promise<{ rides: ServerRide[]; uploads: Record<string, UploadStatus[]> }> {
  const res = await api<{ rides: ServerRide[]; uploads: Record<string, UploadStatus[]> }>("GET", "/me/rides?limit=30");
  return res.ok ? { rides: res.data.rides, uploads: res.data.uploads ?? {} } : { rides: [], uploads: {} };
}

// ---- Connected apps: finished rides go there by themselves.

export async function connectedApps(): Promise<Record<"strava" | "intervals", AppState> | null> {
  const res = await api<{ apps: Record<"strava" | "intervals", AppState> }>("GET", "/me/connections");
  return res.ok ? res.data.apps : null;
}
/** A workout planned on the rider's intervals.icu calendar, as a .zwo. */
export interface PlannedWorkout { id: string; name: string; date: string; filename: string; file: string }
/** The rider's local date, YYYY-MM-DD. */
export const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** The planned workouts from today for `days` days (the rider's local dates); empty when not
 *  connected or unreachable. */
export async function plannedWorkouts(days = 7): Promise<PlannedWorkout[]> {
  if (useAccount.getState().status !== "signedIn") return [];
  const res = await api<{ workouts: PlannedWorkout[] }>("GET", `/me/connections/intervals/planned?date=${localDay()}&days=${days}`);
  return res.ok ? res.data.workouts : [];
}
export async function connectIntervals(athleteId: string, apiKey: string) {
  const res = await api<{ account: string }>("PUT", "/me/connections/intervals", { athleteId, apiKey });
  return res.ok ? null : res.message;
}
export async function disconnectApp(provider: "strava" | "intervals") {
  const res = await api("DELETE", `/me/connections/${provider}`);
  return res.ok ? null : res.message;
}
/** Strava's sign-in: a full-page visit (it returns to the start page). */
export const STRAVA_CONNECT_URL = "/api/v1/connect/strava/start";

// ---- Friends

export async function friendList(): Promise<FriendList | null> {
  const res = await api<FriendList>("GET", "/me/friends");
  return res.ok ? res.data : null;
}
export async function addFriend(friendCode: string) {
  const res = await api<{ status: "requested" | "friends"; rider: Friend }>("POST", "/me/friends", { friendCode });
  return res.ok ? { ok: true as const, ...res.data } : { ok: false as const, message: res.message };
}
export async function acceptFriend(id: string) { const res = await api("POST", `/me/friends/${encodeURIComponent(id)}/accept`); return res.ok ? null : res.message; }
export async function removeFriend(id: string) { const res = await api("DELETE", `/me/friends/${encodeURIComponent(id)}`); return res.ok ? null : res.message; }

// ---- Preferences: what is the rider's, not the device's, follows the account.
// Graphics quality, controller mapping and paired devices stay with each device.

// (op:heart is the rider's usual heart for Work me out's warm-up check, op:todayPick the pick's
// setting: both the rider's, read from storage where they're used.)
const SYNCED = ["op:appearance", "op:bikeAppearance", "op:ghost", "op:pack", "op:rideControl", "op:weight", "op:pacer", "op:ftp", "op:hud", "op:units", "op:age", "op:sex", "op:hrMax", "op:plan", "op:heart", "op:todayPick", "op:weekGoal"] as const;
type Doc = Partial<Record<(typeof SYNCED)[number], string>>;

/** The account this browser's settings are (last read from or saved to); none: a guest's own. */
const SETTINGS_OWNER = "op:settingsOwner";
function forgetRiderSettings() {
  for (const key of [...SYNCED, SETTINGS_OWNER]) { try { localStorage.removeItem(key); } catch { /* storage blocked */ } }
}

function localDoc(): Doc {
  const doc: Doc = {};
  for (const key of SYNCED) { try { const v = localStorage.getItem(key); if (v !== null) doc[key] = v; } catch { /* storage blocked */ } }
  return doc;
}

/** Writes an account's settings into this browser and the running app. */
function applyDoc(doc: Doc) {
  for (const key of SYNCED) {
    const value = doc[key];
    if (value === undefined) continue;
    try { if (localStorage.getItem(key) === value) continue; localStorage.setItem(key, value); } catch { continue; }
    applyValue(key, value);
  }
}

/** A setting into the running app (this browser's storage already holds it). */
function applyValue(key: (typeof SYNCED)[number], value: string) {
  const game = useGame.getState();
  try {
    if (key === "op:appearance") game.setAppearance(normalizeAppearance(JSON.parse(value)));
    else if (key === "op:bikeAppearance") game.setBikeAppearance(normalizeBikeAppearance(JSON.parse(value)));
    else if (key === "op:ghost") game.setGhostChoice(value as GhostChoice);
    else if (key === "op:pack" && isPackLevel(value)) game.setPackLevel(value);
    else if (key === "op:weight") game.setWeight(Number(value));
    else if (key === "op:pacer") game.setPacerWkg(value ? Number(value) : null);
    else if (key === "op:ftp") game.setFtp(Number(value));
    // Age and sex share one setter: the other comes from the store now, not the snapshot above
    // (that one still holds the age before this doc set it). "none" (or "" from before) is a
    // setting cleared elsewhere: no number, so the setters clear it here too.
    else if (key === "op:age") game.setAgeSex(value ? Number(value) : null, useGame.getState().mySex);
    else if (key === "op:sex") game.setAgeSex(useGame.getState().myAge, value === "female" || value === "male" ? value : null);
    else if (key === "op:hrMax") game.setHrMax(value ? Number(value) : null);
    else if (key === "op:weekGoal") game.setWeekGoal(cleanGoal(value));
    else if (key === HUD_KEY) useHud.getState().setHud(normalizeHud(JSON.parse(value)));
    else if (key === UNITS_KEY && isUnits(value)) useUnits.getState().setUnits(value);
    else if (key === "op:plan") applyPlanDoc(value);
    else if (key === "op:rideControl") {
      const v = JSON.parse(value) as { controlPreference?: ControlPreference; ergWatts?: number; difficulty?: number; windEnabled?: boolean; hrTarget?: number | null };
      const sensors = useSensors.getState();
      sensors.setControlTuning({ ...(Number.isFinite(v.ergWatts) ? { ergWatts: v.ergWatts } : {}), ...(Number.isFinite(v.difficulty) ? { difficulty: v.difficulty } : {}), ...(typeof v.windEnabled === "boolean" ? { windEnabled: v.windEnabled } : {}), ...(v.hrTarget === null || Number.isFinite(v.hrTarget) ? { hrTarget: v.hrTarget } : {}) });
      if (v.controlPreference) sensors.setControlPreference(v.controlPreference);
    }
  } catch { /* a corrupt value: this browser keeps its own */ }
}

let syncTimer: ReturnType<typeof setInterval> | null = null, syncUser: string | null = null, synced: Doc = {}, version = 0, loaded = false, busy = false;
const sameDoc = (a: Doc, b: Doc) => SYNCED.every(k => a[k] === b[k]);

/** On sign-in: an account's saved settings win on this device (the rider's first device fills an
 *  empty account); after that, changes here go to the account every few seconds. When another
 *  device saved meanwhile, its settings are merged under the ones changed here. Nothing goes up
 *  before the account's settings came down (a slow or failed first read let this device's old
 *  weight and FTP overwrite newer ones everywhere): the timer asks for them again first. */
function startPreferenceSync(userId: string) {
  if (syncTimer && syncUser === userId) return;
  // Another account in this tab (a session that ended, another rider signing in): its own start.
  stopPreferenceSync();
  syncUser = userId;
  syncTimer = setInterval(pushPreferences, 4000);
  void loadPreferences();
}

async function loadPreferences() {
  if (busy) return;
  busy = true;
  const user = syncUser;
  try {
    const res = await api<{ preferences: Doc; version: number }>("GET", "/me/preferences");
    if (!res.ok || user !== syncUser) return;
    // Another account's settings (its session lapsed, no Sign out): not this one's to keep, or to
    // fill an empty account with. The page starts afresh without them.
    let owner: string | null = null;
    try { owner = localStorage.getItem(SETTINGS_OWNER); } catch { /* storage blocked */ }
    if (owner && owner !== user) { forgetRiderSettings(); location.reload(); return; }
    version = res.data.version;
    if (version > 0) applyDoc(res.data.preferences);
    synced = version > 0 ? localDoc() : {};
    loaded = true;
    try { if (user) localStorage.setItem(SETTINGS_OWNER, user); } catch { /* storage blocked */ }
  } finally { busy = false; }
  if (version === 0) await pushPreferences();
}

function stopPreferenceSync() {
  if (syncTimer) clearInterval(syncTimer);
  syncTimer = null; syncUser = null; synced = {}; version = 0; loaded = false;
}

async function pushPreferences() {
  if (busy || useAccount.getState().status !== "signedIn") return;
  if (!loaded) return loadPreferences();
  const local = localDoc();
  if (sameDoc(local, synced) && version > 0) return;
  busy = true;
  const user = syncUser;
  try {
    // What was sent is what the account holds: a change typed while this was out goes next time.
    let sent = local;
    let res = await api<{ version: number }>("PUT", "/me/preferences", { preferences: local, version });
    if (!res.ok && res.status === 409) {
      const server = await api<{ preferences: Doc; version: number }>("GET", "/me/preferences");
      if (!server.ok) return;
      const changedHere = Object.fromEntries(SYNCED.filter(k => local[k] !== synced[k] && local[k] !== undefined).map(k => [k, local[k]])) as Doc;
      sent = { ...server.data.preferences, ...changedHere };
      applyDoc(sent);
      res = await api<{ version: number }>("PUT", "/me/preferences", { preferences: sent, version: server.data.version });
    }
    if (res.ok && user === syncUser) { version = res.data.version; synced = sent; }
  } finally { busy = false; }
}
