// One openpack tab at a time controls the trainer: another tab riding it (the same rider, two tabs
// open) sends its own targets between this one's, and the load jumps between them. A Web Lock holds
// the claim while this tab controls; a tab closed or crashed lets go by itself.
const NAME = "openpack-trainer-control";
let release: (() => void) | null = null, pending: Promise<boolean> | null = null;

export const OTHER_TAB = "Your trainer is being ridden in another openpack tab: end that ride or close that tab, then start resistance here.";

/** Claims the trainer for this tab: true when it has it (or the browser has no Web Locks: as before). */
export function claimTrainer(): Promise<boolean> {
  if (release) return Promise.resolve(true);
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks) return Promise.resolve(true);
  return pending ??= new Promise<boolean>(resolve => {
    locks.request(NAME, { ifAvailable: true }, lock => {
      if (!lock) { resolve(false); return; }
      resolve(true);
      return new Promise<void>(done => { release = () => { release = null; done(); }; });
    }).catch(() => resolve(true));
  }).finally(() => { pending = null; });
}

/** This tab no longer controls the trainer: another may. */
export function freeTrainer() { release?.(); }

let waiting = false;
/** Once the tab holding the trainer lets go of it, claims it for this tab and calls `then` (one wait
 *  at a time). The claim is handed over as it is granted: let go and asked for again, the lock was
 *  still the grant's for a moment, and the ask refused. */
export function whenFree(then: () => void) {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks || waiting || release) return;
  waiting = true;
  locks.request(NAME, () => {
    waiting = false;
    return new Promise<void>(done => { release = () => { release = null; done(); }; then(); });
  }).catch(() => { waiting = false; });
}
