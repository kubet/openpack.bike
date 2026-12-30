// The ride is never lost: while riding it is saved to this browser every AUTOSAVE_MS, and at once
// when the tab is hidden or closed; a signed-in rider's account gets it every ACCOUNT_MS. A crash or
// reload then continues it (see interruptedRide); leaving the ride on purpose marks it ended.
import { currentRecording, type SavedRide } from "./rideRecorder";
import { useGame } from "./store";
import { RIDE_LOG_MIN_DISTANCE } from "./world/rideLog";
import { listSavedRides, markRideEnded, pruneSavedRides } from "./world/savedRides";
import { saveCurrentRide } from "./ui/RideSave";
import { syncRide, useAccount } from "./account";

export const AUTOSAVE_MS = 30_000, ACCOUNT_MS = 5 * 60_000;
/** How long between the account's copies of a ride as it goes on: ACCOUNT_MS, or a tenth of the
 *  ride so far once that is longer. Each copy is the whole ride (its FIT and its seconds, built on
 *  the main thread): every 5 minutes, ten hours in, that was 71 ms each time and 91 MiB sent in all;
 *  spaced by a tenth, their sum stays a few times the ride. Hiding the tab sends it after a minute. */
export const accountEvery = (rideSeconds: number) => Math.max(ACCOUNT_MS, rideSeconds * 100);
const HIDDEN_ACCOUNT_MS = 60_000;
/** A reload within this long of the last save continues the ride. */
export const RESUME_WITHIN_MS = 15 * 60_000;

/** What the autosave works with (the tests give their own). */
const IO = {
  recording: currentRecording, game: () => useGame.getState(), save: saveCurrentRide, prune: pruneSavedRides, sync: syncRide,
  signedIn: () => useAccount.getState().status === "signedIn",
};

/** Something recorded since the last save, on a ride long enough to keep. */
function unsaved(io: typeof IO): boolean {
  const r = io.recording(), last = r?.samples[r.samples.length - 1];
  return !!last && (!r!.savedAt || last.t > r!.savedAt) && io.game().rideDistance >= RIDE_LOG_MIN_DISTANCE;
}

let busy = false, accountAt = 0, accountUpTo = 0, lastSaved: SavedRide | null = null;

/** Saves what's new here, and sends the account its copy when that is due and behind this one: a
 *  ride paused with nothing new since its last save here still goes when the tab is hidden (closed
 *  ten hours in, the account missed its last hour). */
async function autosave(toAccount: boolean, io: typeof IO) {
  if (busy) return;
  busy = true;
  try {
    // Saved since by another hand (the summary's or the menu's Save): this copy is behind it, and
    // the account would get the older one.
    if (unsaved(io) || lastSaved && (io.recording()?.savedAt ?? 0) > lastSaved.savedAt) {
      const ride = await io.save();
      if (!ride) return;
      lastSaved = ride;
      await io.prune();
    }
    const ride = lastSaved, upTo = ride?.samples[ride.samples.length - 1]?.t ?? 0;
    if (ride && upTo > accountUpTo && io.signedIn() && Date.now() - accountAt >= (toAccount ? HIDDEN_ACCOUNT_MS : accountEvery(io.game().rideTime))) {
      const before = accountUpTo;
      accountAt = Date.now(); accountUpTo = upTo;
      // Not taken (offline, busy): still behind, sent again when next due.
      void io.sync(ride).then(error => { if (error !== null && accountUpTo === upTo) accountUpTo = before; }, () => { if (accountUpTo === upTo) accountUpTo = before; });
    }
  } catch { /* storage full or blocked: the pause menu's Save shows the reason */ }
  finally { busy = false; }
}

/** Runs for the ride's life; returns the stop. */
export function startAutosave(io = IO): () => void {
  accountAt = Date.now(); accountUpTo = 0; lastSaved = null;
  const timer = setInterval(() => autosave(false, io), AUTOSAVE_MS);
  const hidden = () => { if (document.visibilityState === "hidden") autosave(true, io); };
  document.addEventListener("visibilitychange", hidden);
  window.addEventListener("pagehide", hidden);
  return () => { clearInterval(timer); document.removeEventListener("visibilitychange", hidden); window.removeEventListener("pagehide", hidden); };
}

/** The rider left the ride (a route chosen, the summary closed): keep what's new and mark it ended,
 *  so reopening the route starts fresh (it can still be continued from Your rides); a signed-in
 *  rider's account gets it as finished, which sends it to their connected apps. */
export async function leaveRide(io = { save: saveCurrentRide, prune: pruneSavedRides, sync: syncRide, ended: markRideEnded }) {
  const r = currentRecording();
  if (!r?.samples.length || useGame.getState().rideDistance < RIDE_LOG_MIN_DISTANCE) return;
  try {
    const ride = await io.save();
    if (!ride) return;
    await io.prune();
    // Ended, and unsent until the account confirms it (the connection down, it lost everything since
    // its last save): finishLeftRides sends it again. So too when the account couldn't be reached
    // at all this visit ("offline": a guest is known to be one): marked sent, it never was.
    const status = useAccount.getState().status, signedIn = status === "signedIn";
    await io.ended(ride.id, status !== "guest");
    if (signedIn) void io.sync(ride, true).then(error => { if (error === null) return io.ended(ride.id, false); });
  } catch { /* storage full or blocked */ }
}

/** Rides left without leaving them (the tab or the app closed), once too old to carry on by
 *  themselves (RESUME_WITHIN_MS), in the last few days: a signed-in rider's account gets each as
 *  finished, as leaving gives it (its apps hear of it), and it is marked ended. Not reached (no
 *  connection): tried again next time. "Carry on" from Your rides still continues one. */
export const FINISH_LEFT_WITHIN_MS = 3 * 86_400_000;
export async function finishLeftRides(now = Date.now(), io = { list: listSavedRides, sync: syncRide, ended: markRideEnded }) {
  const account = useAccount.getState();
  if (account.status !== "signedIn") return;
  for (const r of await io.list()) {
    const age = now - r.savedAt;
    if (age > FINISH_LEFT_WITHIN_MS || r.stats.distance < RIDE_LOG_MIN_DISTANCE) continue;
    // Another account's (this browser shared by two riders): not this one's to send.
    if (r.owner !== undefined && r.owner !== account.user?.id) continue;
    // Left and sent, or still able to carry on by itself.
    if (r.ended ? !r.unsent : age <= RESUME_WITHIN_MS) continue;
    if (await io.sync(r, true) === null) await io.ended(r.id, false);
  }
}
