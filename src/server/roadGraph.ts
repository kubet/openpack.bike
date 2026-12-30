// Routable street graph rebuilt from vector-tile road lines.
//
// Vector tiles drop OSM topology: shared junction vertices can be simplified
// away on straight roads and ways are cut at tile borders. The graph therefore
// welds coincident vertices, then repairs T-junctions and at-grade crossings.

import { RoadKind } from "@shared/routeWorld";

export interface RoadAttributes { kind: RoadKind; width: number; bridge: boolean; tunnel: boolean; unpaved: boolean; layer: number }
export interface GraphPosition { segment: number; t: number; x: number; z: number }

const WELD = 0.35;
const CELL = 32;

export class RoadGraph {
  nx: number[] = []; nz: number[] = [];
  /** Segment endpoints and attribute index. */
  sa: number[] = []; sb: number[] = []; sattr: number[] = []; slen: number[] = [];
  attrs: RoadAttributes[] = [];
  adjacency: number[][] = [];
  private weld = new Map<string, number>();
  private grid = new Map<number, number[]>();
  private attrKey = new Map<string, number>();

  get segmentCount() { return this.sa.length; }
  get nodeCount() { return this.nx.length; }

  private node(x: number, z: number): number {
    const kx = Math.round(x / WELD), kz = Math.round(z / WELD);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const id = this.weld.get(`${kx + dx},${kz + dz}`);
      if (id !== undefined && Math.hypot(this.nx[id] - x, this.nz[id] - z) <= WELD) return id;
    }
    const id = this.nx.length;
    this.nx.push(x); this.nz.push(z); this.adjacency.push([]);
    this.weld.set(`${kx},${kz}`, id);
    return id;
  }
  private attribute(a: RoadAttributes): number {
    const key = `${a.kind}|${a.width}|${+a.bridge}|${+a.tunnel}|${+a.unpaved}|${a.layer}`;
    let id = this.attrKey.get(key);
    if (id === undefined) { id = this.attrs.length; this.attrs.push(a); this.attrKey.set(key, id); }
    return id;
  }
  private cellKey(cx: number, cz: number) { return (cx + 32768) * 65536 + (cz + 32768); }
  private index(segment: number) {
    const a = this.sa[segment], b = this.sb[segment];
    const x0 = Math.floor(Math.min(this.nx[a], this.nx[b]) / CELL), x1 = Math.floor(Math.max(this.nx[a], this.nx[b]) / CELL);
    const z0 = Math.floor(Math.min(this.nz[a], this.nz[b]) / CELL), z1 = Math.floor(Math.max(this.nz[a], this.nz[b]) / CELL);
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      const key = this.cellKey(cx, cz); let list = this.grid.get(key);
      if (!list) { list = []; this.grid.set(key, list); }
      list.push(segment);
    }
  }
  private addSegment(a: number, b: number, attr: number): number {
    if (a === b) return -1;
    for (const s of this.adjacency[a]) if ((this.sa[s] === b || this.sb[s] === b) && this.sattr[s] === attr) return s;
    const id = this.sa.length;
    this.sa.push(a); this.sb.push(b); this.sattr.push(attr); this.slen.push(Math.hypot(this.nx[b] - this.nx[a], this.nz[b] - this.nz[a]));
    this.adjacency[a].push(id); this.adjacency[b].push(id);
    this.index(id);
    return id;
  }

  addPolyline(pts: readonly number[], attributes: RoadAttributes) {
    const attr = this.attribute(attributes);
    let previous = -1;
    for (let i = 0; i < pts.length; i += 2) {
      const id = this.node(pts[i], pts[i + 1]);
      if (previous >= 0) this.addSegment(previous, id, attr);
      previous = id;
    }
  }

  /** Split segment at parameter t, returning the new node. */
  private split(segment: number, t: number): number {
    const a = this.sa[segment], b = this.sb[segment], attr = this.sattr[segment];
    const x = this.nx[a] + (this.nx[b] - this.nx[a]) * t, z = this.nz[a] + (this.nz[b] - this.nz[a]) * t;
    const mid = this.node(x, z);
    if (mid === a || mid === b) return mid;
    // Retarget the old segment to a→mid and add mid→b.
    this.adjacency[b] = this.adjacency[b].filter(s => s !== segment);
    this.sb[segment] = mid; this.slen[segment] = Math.hypot(this.nx[mid] - this.nx[a], this.nz[mid] - this.nz[a]);
    this.adjacency[mid].push(segment);
    this.addSegment(mid, b, attr);
    return mid;
  }

  segmentsNear(x: number, z: number, radius: number, out: number[] = []): number[] {
    out.length = 0;
    const x0 = Math.floor((x - radius) / CELL), x1 = Math.floor((x + radius) / CELL), z0 = Math.floor((z - radius) / CELL), z1 = Math.floor((z + radius) / CELL);
    const seen = new Set<number>();
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) for (const s of this.grid.get(this.cellKey(cx, cz)) ?? []) {
      if (seen.has(s)) continue; seen.add(s);
      if (this.distance(s, x, z).d <= radius) out.push(s);
    }
    return out;
  }
  distance(segment: number, x: number, z: number): { d: number; t: number; x: number; z: number } {
    const a = this.sa[segment], b = this.sb[segment], ax = this.nx[a], az = this.nz[a], dx = this.nx[b] - ax, dz = this.nz[b] - az;
    const len2 = dx * dx + dz * dz, t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2)) : 0;
    const px = ax + dx * t, pz = az + dz * t;
    return { d: Math.hypot(px - x, pz - z), t, x: px, z: pz };
  }

  /** Reconnect junction vertices lost to tile simplification. */
  repair() {
    const near: number[] = [];
    const grade = (s: number) => { const a = this.attrs[this.sattr[s]]; return a.bridge || a.tunnel ? `s${a.layer}${a.bridge ? "b" : "t"}` : `g${a.layer}`; };
    // Dead ends touching another road's interior.
    for (let n = 0; n < this.nodeCount; n++) {
      if (this.adjacency[n].length !== 1) continue;
      const own = this.adjacency[n][0], level = grade(own);
      let best = -1, bestT = 0, bestD = 1.2;
      for (const s of this.segmentsNear(this.nx[n], this.nz[n], 1.2, near)) {
        if (s === own || this.sa[s] === n || this.sb[s] === n || grade(s) !== level) continue;
        const hit = this.distance(s, this.nx[n], this.nz[n]);
        if (hit.d < bestD) { bestD = hit.d; best = s; bestT = hit.t; }
      }
      if (best < 0) continue;
      const len = this.slen[best];
      const target = bestT * len < 0.5 ? this.sa[best] : (1 - bestT) * len < 0.5 ? this.sb[best] : this.split(best, bestT);
      if (target !== n) this.addSegment(n, target, this.sattr[own]);
    }
    // At-grade crossings without a shared vertex. Remainders created by a split
    // are appended and visited later, so long segments get every crossing.
    for (let s = 0; s < this.segmentCount; s++) {
      if (grade(s)[0] !== "g") continue;
      for (let guard = 0; guard < 64; guard++) {
        const a = this.sa[s], b = this.sb[s];
        const cx = (this.nx[a] + this.nx[b]) / 2, cz = (this.nz[a] + this.nz[b]) / 2;
        let split = false;
        for (const o of this.segmentsNear(cx, cz, this.slen[s] / 2 + 0.5, near).slice()) {
          if (o === s || grade(o) !== grade(s)) continue;
          const c = this.sa[o], d = this.sb[o];
          if (a === c || a === d || b === c || b === d) continue;
          const hit = intersect(this.nx[a], this.nz[a], this.nx[b], this.nz[b], this.nx[c], this.nz[c], this.nx[d], this.nz[d]);
          if (!hit || hit.t < 0.001 || hit.t > 0.999 || hit.u < 0.001 || hit.u > 0.999) continue;
          const m1 = this.split(o, hit.u), m2 = this.split(s, hit.t);
          if (m1 !== m2) this.addSegment(m1, m2, this.sattr[s]);
          split = true; break;
        }
        if (!split) break;
      }
    }
  }

  /** Graph distance search from a position to several target positions. */
  distances(from: GraphPosition, targets: readonly GraphPosition[], limit: number, cost: (segment: number) => number): { distance: number; path: number[] }[] {
    const results = targets.map(() => ({ distance: Infinity, path: [] as number[] }));
    // Same segment: direct travel along it.
    targets.forEach((target, i) => {
      if (target.segment === from.segment) results[i] = { distance: Math.abs(target.t - from.t) * this.slen[from.segment] * cost(from.segment), path: [] };
    });
    const dist = new Map<number, number>(), previous = new Map<number, number>(), heap = new MinHeap();
    const a = this.sa[from.segment], b = this.sb[from.segment], c0 = cost(from.segment);
    dist.set(a, from.t * this.slen[from.segment] * c0); dist.set(b, (1 - from.t) * this.slen[from.segment] * c0);
    heap.push(a, dist.get(a)!); heap.push(b, dist.get(b)!);
    const bySegment = new Map<number, number[]>();
    targets.forEach((target, i) => { const list = bySegment.get(target.segment) ?? []; list.push(i); bySegment.set(target.segment, list); });
    while (heap.size) {
      const [node, d] = heap.pop();
      if (d > (dist.get(node) ?? Infinity) + 1e-9) continue;
      if (d > limit) break;
      // Every later node is at least d away, so targets below d are final.
      if (results.every(r => r.distance <= d)) break;
      for (const s of this.adjacency[node]) {
        const w = this.slen[s] * cost(s);
        const hits = bySegment.get(s);
        if (hits) for (const i of hits) {
          const t = targets[i], along = (this.sa[s] === node ? t.t : 1 - t.t) * w, total = d + along;
          if (total < results[i].distance) results[i] = { distance: total, path: this.walk(previous, node) };
        }
        const other = this.sa[s] === node ? this.sb[s] : this.sa[s], next = d + w;
        if (next < (dist.get(other) ?? Infinity) && next <= limit) { dist.set(other, next); previous.set(other, node); heap.push(other, next); }
      }
    }
    return results;
  }
  private walk(previous: Map<number, number>, end: number): number[] {
    const path = [end];
    for (let n = previous.get(end); n !== undefined; n = previous.get(n)) path.push(n);
    return path.reverse();
  }
}

function intersect(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number) {
  const rx = bx - ax, rz = bz - az, sx = dx - cx, sz = dz - cz, denom = rx * sz - rz * sx;
  if (Math.abs(denom) < 1e-9) return null;
  const t = ((cx - ax) * sz - (cz - az) * sx) / denom, u = ((cx - ax) * rz - (cz - az) * rx) / denom;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { t, u } : null;
}

class MinHeap {
  private keys: number[] = []; private values: number[] = [];
  get size() { return this.keys.length; }
  push(key: number, value: number) {
    this.keys.push(key); this.values.push(value);
    let i = this.keys.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (this.values[p] <= this.values[i]) break; this.swap(i, p); i = p; }
  }
  pop(): [number, number] {
    const top: [number, number] = [this.keys[0], this.values[0]];
    const lastKey = this.keys.pop()!, lastValue = this.values.pop()!;
    if (this.keys.length) {
      this.keys[0] = lastKey; this.values[0] = lastValue;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1; let m = i;
        if (l < this.keys.length && this.values[l] < this.values[m]) m = l;
        if (r < this.keys.length && this.values[r] < this.values[m]) m = r;
        if (m === i) break; this.swap(i, m); i = m;
      }
    }
    return top;
  }
  private swap(i: number, j: number) {
    [this.keys[i], this.keys[j]] = [this.keys[j], this.keys[i]];
    [this.values[i], this.values[j]] = [this.values[j], this.values[i]];
  }
}
