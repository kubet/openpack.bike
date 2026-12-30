// When the ride holds the rider at a standstill (no pedalling, brakes on), whatever the input says.
import {useLoading,selectReady} from "./loadingStore";
import {useGame} from "./store";

/** While the world loads (a slope or tailwind would otherwise roll the rider off, and run the ride
 *  clock, before the first frame is shown), while the ride is paused (the ride menu is up) and while
 *  an End ride summary is up (until Keep riding). The ride clock and totals stand still meanwhile. */
export function rideHeld():boolean{
  const g=useGame.getState();
  return !selectReady(useLoading.getState())||g.summaryOpen||g.paused;
}
