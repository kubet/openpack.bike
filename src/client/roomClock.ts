// The room's clock on this one. Each snapshot is placed when it was sent: its timestamp plus the
// quickest trip of the last minute (the clocks' difference and the least latency). Stamped when they
// arrived, a jittery link made riders step back and forth (45 % of frames at 200 ms of jitter).
import { TICK_DT } from "@shared/protocol";

/** The quickest trip is taken over this long (ms). */
export const TRIP_WINDOW_MS = 60_000;

export class RoomClock {
  /** (arrival, arrival − timestamp), the trips rising: the first is the window's quickest. */
  private trips: [number, number][] = [];

  /** When a snapshot stamped `ts` on the room's clock was sent, on this machine's (`receivedAt`'s). */
  sentAt(ts: number, receivedAt: number): number {
    const trip = receivedAt - ts, trips = this.trips;
    while (trips.length && trips[trips.length - 1][1] >= trip) trips.pop();
    trips.push([receivedAt, trip]);
    while (trips[0][0] < receivedAt - TRIP_WINDOW_MS) trips.shift();
    return ts + trips[0][1];
  }
}

/** The room rides a silent rider's last input this long (s; room.go staleInputMs), then coasts them. */
export const ROOM_HOLDS_INPUT_S = 2;
/** The longest freeze ridden on (s): long past any coast. */
export const FROZEN_MAX_S = 600;

/** A frozen page's seconds, ridden as the room rode them, a tick at a time (`step`): its last watts
 *  while the room held them, then none. (At full speed throughout, the rider resumed 0.2-0.8 km ahead
 *  of the room after a minute or two, on a climb 40 m after 15 s.) */
export function rideFrozen(frozenS: number, watts: number, step: (watts: number, dt: number) => void) {
  const frozen = Math.min(frozenS, FROZEN_MAX_S);
  for (let t = 0; t < frozen; t += TICK_DT) step(t < ROOM_HOLDS_INPUT_S ? watts : 0, Math.min(TICK_DT, frozen - t));
}
