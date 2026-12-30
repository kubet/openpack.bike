// Where the riders around you ride across the road, each frame (rideEngine.ts). Riders ride in
// line and make room: a rider on a wheel (just behind it) takes its line, front to back, so a bunch
// rides single file; one alongside another eases to the free side instead of riding through the
// other bike, and none sits right behind you, between you and the camera.
import { routeDelta } from "@shared/routeCurve";

/** A rider this far behind another (m along the road, a bike length and a bit up to a few metres) is
 *  on its wheel, in its line. */
export const IN_LINE_M = [1.9, 4.5] as const;
/** Riders are sorted by where they are from you, and only those this near in that order are
 *  checked against each other; the slack covers rounding between the two ways of measuring a gap. */
const SLACK_M = 1;

/** Each rider's line (m across, before the road's limits), front to back from you: `home` is a
 *  rider's own line. Each rider is measured from you once and compared only with those near it
 *  in that order, so a crowd costs little more than its size. */
export function laneTargets<P extends { state: { s: number } }>(peers: Iterable<P>, me: { s: number; lat: number }, len: number, closed: boolean, home: (p: P) => number): { order: P[]; targets: Float64Array } {
  const list = Array.from(peers), n = list.length, from = new Float64Array(n);
  for (let i = 0; i < n; i++) from[i] = routeDelta(list[i].state.s, me.s, len, closed);
  // Front to back from you (equals keep their order).
  const ranks = Array.from({ length: n }, (_, i) => i).sort((a, b) => from[b] - from[a]);
  const order = ranks.map(i => list[i]), along = Float64Array.from(ranks, i => from[i]), targets = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const p = order[k];
    let target = home(p), wheel = Infinity;
    // The wheel it's on: the nearest rider ahead within IN_LINE_M (the first in order on a tie).
    for (let j = k - 1; j >= 0 && along[j] - along[k] <= IN_LINE_M[1] + SLACK_M; j--) {
      const gap = routeDelta(order[j].state.s, p.state.s, len, closed);
      if (gap >= IN_LINE_M[0] && gap <= IN_LINE_M[1] && gap <= wheel) { target = targets[j]; wheel = gap; }
    }
    if (along[k] > -3.5 && along[k] < IN_LINE_M[0] && Math.abs(target - me.lat) < 1.5) target = me.lat + (target >= me.lat ? 1.7 : -1.7);
    targets[k] = target;
  }
  // Two alongside in the same line: the one behind eases over. On a loop, the riders furthest
  // ahead and furthest behind can meet half a lap from you.
  const apart = (i: number, j: number) => {
    const ta = targets[i], tb = targets[j];
    if (Math.abs(routeDelta(order[i].state.s, order[j].state.s, len, closed)) < IN_LINE_M[0] && Math.abs(ta - tb) < 1.2) targets[j] = ta + (tb >= ta ? 1.5 : -1.5);
  };
  for (let i = 0; i < n; i++) {
    let near = i + 1;
    while (near < n && along[i] - along[near] < IN_LINE_M[0] + SLACK_M) near++;
    let far = n;
    if (closed) while (far > near && along[i] - along[far - 1] > len - IN_LINE_M[0] - SLACK_M) far--;
    for (let j = i + 1; j < near; j++) apart(i, j);
    for (let j = far; j < n; j++) apart(i, j);
  }
  return { order, targets };
}
