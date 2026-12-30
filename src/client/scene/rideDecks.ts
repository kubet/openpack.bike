// The ride's bridge decks on one-network routes (`TrackPath.decks`): where exactly the route
// crosses the mapped decks it rides (roads flagged `ride` and `bridge`), measured on the route
// curve itself. The ride draws its own road there (rideCrossSection.ts, with Bridge.tsx); every
// other stretch with a road is the network's.
import * as THREE from "three";
import type { RouteWorld } from "@shared/routeWorld";
import type { TrackPath } from "../track";

/** A mapped deck is where the route runs within DECK_REACH of it, at least this parallel; one
 *  pass ends where the route is more than PASS_GAP of road away from its previous point on it (m). */
const DECK_REACH = 2.5, DECK_PARALLEL = .7, PASS_GAP = 30;

/**
 * Where the route crosses its ridden bridge decks (one-network worlds: roads flagged `ride` and
 * `bridge`), exactly: for every pass over a deck, the stations of the deck's mapped ends along the
 * route (a deck shorter than the route points' spacing too). Adjoining decks (one bridge mapped in
 * pieces) are one stretch; `first` marks each deck's first pass.
 */
export function rideDecks(track: TrackPath, world: RouteWorld, controls: readonly { x: number; z: number }[]): { start: number; end: number; road: number; first: boolean }[] {
  const st = track.controlStations, n = controls.length, segments = track.closed ? n : n - 1;
  // Route segments (between control points), bucketed on a coarse grid.
  const CELL = 32, cells = new Map<number, number[]>(), key = (a: number, b: number) => (a + 32768) * 65536 + (b + 32768);
  for (let i = 0; i < segments; i++) {
    const a = controls[i], b = controls[(i + 1) % n];
    for (let cx = Math.floor(Math.min(a.x, b.x) / CELL); cx <= Math.floor(Math.max(a.x, b.x) / CELL); cx++)
      for (let cz = Math.floor(Math.min(a.z, b.z) / CELL); cz <= Math.floor(Math.max(a.z, b.z) / CELL); cz++) { const k = key(cx, cz); let l = cells.get(k); if (!l) cells.set(k, l = []); l.push(i); }
  }
  /** Stations where the route passes (x, z) within DECK_REACH, running along (tx, tz). */
  const along = (x: number, z: number, tx: number, tz: number, out: number[]) => {
    for (const i of cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []) {
      const a = controls[i], b = controls[(i + 1) % n], dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz;
      if (l2 < 1e-6 || Math.abs((dx * tx + dz * tz) / Math.sqrt(l2)) < DECK_PARALLEL) continue;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / l2));
      if (Math.hypot(a.x + dx * t - x, a.z + dz * t - z) > DECK_REACH) continue;
      const s1 = i + 1 < n ? st[i + 1] : track.length;
      out.push(st[i] + (s1 - st[i]) * t);
    }
  };
  const p = new THREE.Vector3();
  /** The station nearest (x, z) within [from, to]. */
  const nearestStation = (x: number, z: number, from: number, to: number) => {
    let best = (from + to) / 2, bestD = Infinity;
    for (let s = from; s <= to; s += .25) { track.positionAt(p, track.closed ? s : Math.max(0, Math.min(track.length, s))); const d = Math.hypot(p.x - x, p.z - z); if (d < bestD) { bestD = d; best = s; } }
    return best;
  };
  const found: { start: number; end: number; road: number; first: boolean }[] = [];
  world.roads.forEach((road, r) => {
    if (!road.ride || !road.bridge || road.pts.length < 4) return;
    // The route's stations along the deck, every metre of it.
    const hits: number[] = [];
    for (let i = 2; i < road.pts.length; i += 2) {
      const ax = road.pts[i - 2], az = road.pts[i - 1], dx = road.pts[i] - ax, dz = road.pts[i + 1] - az, len = Math.hypot(dx, dz);
      if (len < 1e-6) continue;
      for (let k = 0, m = Math.max(1, Math.ceil(len)); k <= m; k++) along(ax + dx * k / m, az + dz * k / m, dx / len, dz / len, hits);
    }
    if (!hits.length) return;
    hits.sort((a, b) => a - b);
    const ends = [[road.pts[0], road.pts[1]], [road.pts[road.pts.length - 2], road.pts[road.pts.length - 1]]];
    let first = true;
    for (let k = 0; k < hits.length;) {
      let e = k; while (e + 1 < hits.length && hits[e + 1] - hits[e] < PASS_GAP) e++;
      const lo = hits[k] - 10, hi = hits[e] + 10, a = nearestStation(ends[0][0], ends[0][1], lo, hi), b = nearestStation(ends[1][0], ends[1][1], lo, hi);
      if (Math.abs(b - a) > .5) found.push({ start: Math.min(a, b), end: Math.max(a, b), road: r, first });
      first = false; k = e + 1;
    }
  });
  found.sort((a, b) => a.start - b.start);
  return found;
}

/** The route's bridge spans from its decks (every pass): decks under 6 m apart are one structure,
 *  as the server joins them (`structureSpans`). */
export function deckSpans(decks: readonly { start: number; end: number }[]): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (const d of [...decks].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last && d.start - last.end < 6) last.end = Math.max(last.end, d.end); else out.push({ start: d.start, end: d.end });
  }
  return out.map(s => ({ start: Math.round(s.start * 10) / 10, end: Math.round(s.end * 10) / 10 }));
}

