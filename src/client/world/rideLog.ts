// Finished rides on this device: the last RIDE_LOG_SIZE, newest first, kept in localStorage.
// A ride is logged once, when its summary first shows (route finished or ended from the menu).

export interface LoggedRide {
  /** The recording's id (the account's client id for it): one ride, however often it is logged. */
  id?: string;
  /** Epoch ms when the ride ended (its last second ridden). */
  at: number;
  route: string;
  title: string;
  distance: number;
  time: number;
  climb: number;
  /** Average pedalled power while moving (W), 0 when unknown. */
  power: number;
  laps: number;
  /** What the ride was, for the companion's pick (todayPick.ts): the workout or Work me out session
   *  ridden (its id), normalized power (W) and the FTP it was set against, and the share of the
   *  ride on measured power (a trainer or power meter; the keyboard's watts aren't a rider's). */
  session?: string;
  np?: number;
  ftp?: number;
  measured?: number;
}

const KEY = "op:rides", RIDE_LOG_SIZE = 30;
/** Rides shorter than this are not worth a log entry (m). */
export const RIDE_LOG_MIN_DISTANCE = 200;

export function readRideLog(storage: Pick<Storage, "getItem"> = localStorage): LoggedRide[] {
  try {
    const value = JSON.parse(storage.getItem(KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((r): r is LoggedRide => r && typeof r.at === "number" && typeof r.distance === "number" && typeof r.title === "string").slice(0, RIDE_LOG_SIZE) : [];
  } catch { return []; }
}

/** Adds a ride to the log, or brings its entry up to date (the same ride id, or `replacing`: the
 *  `at` an entry without one was logged under): a ride kept going after its summary, or picked up
 *  again after a reload, is still one ride. False when too short to keep. */
export function logRide(ride: LoggedRide, storage: Pick<Storage, "getItem" | "setItem"> = localStorage, replacing?: number): boolean {
  if (!(ride.distance >= RIDE_LOG_MIN_DISTANCE)) return false;
  try { storage.setItem(KEY, JSON.stringify([ride, ...readRideLog(storage).filter(r => r.at !== replacing && !(ride.id && r.id === ride.id))].slice(0, RIDE_LOG_SIZE))); return true; } catch { return false; }
}
