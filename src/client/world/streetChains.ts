// A street's pieces followed as one street: the route world splits a way wherever its layout
// changes (a sidewalk starts, a crossing node), and `WorldField.linkChains` links the pieces that
// run on into chains with one arc length. Signs and guardrails are placed along chains, so a run
// or a rule's distances carry across the splits. Three.js-free.

import type { StreetLine } from "./worldField";

export const lengthOf = (l: StreetLine) => runs(l)[l.x.length - 1];

/** A street's pieces near the chunk (a chain, `PreparedLine.chain`) by arc length along the chain. */
export class Chains {
  private readonly byChain = new Map<number, { line: StreetLine; a0: number; a1: number }[]>();
  constructor(lines: readonly StreetLine[]) {
    for (const line of lines) {
      if (line.chain === undefined || line.phase === undefined) continue;
      const a = line.phase, b = a + (line.dir ?? 1) * lengthOf(line);
      let list = this.byChain.get(line.chain); if (!list) this.byChain.set(line.chain, list = []);
      list.push({ line, a0: Math.min(a, b), a1: Math.max(a, b) });
    }
    for (const list of this.byChain.values()) list.sort((p, q) => p.a0 - q.a0);
  }
  all() { return this.byChain.entries(); }
  /** Arc length at a line's end (0: its first point) and the way (±1) the arc runs into the line from there. */
  static end(line: StreetLine, end: 0 | 1): { a: number; k: number } {
    const dir = line.dir ?? 1;
    return end ? { a: line.phase! + dir * lengthOf(line), k: -dir } : { a: line.phase!, k: dir };
  }
  /** The point at arc length `a` along a chain, the unit tangent the way the arc runs; null where no piece near covers it. */
  at(chain: number, a: number): { x: number; z: number; tx: number; tz: number; line: StreetLine } | null {
    for (const p of this.byChain.get(chain) ?? []) {
      if (a < p.a0 - 1e-3 || a > p.a1 + 1e-3) continue;
      const dir = p.line.dir ?? 1, q = arcPoint(p.line, Math.max(0, Math.min(p.a1 - p.a0, dir > 0 ? a - p.line.phase! : p.line.phase! - a)));
      if (q) return { x: q.x, z: q.z, tx: q.tx * dir, tz: q.tz * dir, line: p.line };
    }
    return null;
  }
}

/** Arc length at each point of a line (cached: lines are the field's, fixed). */
const cumulative = new WeakMap<StreetLine, Float64Array>();
function runs(line: StreetLine): Float64Array {
  let c = cumulative.get(line);
  if (!c) { c = new Float64Array(line.x.length); for (let i = 1; i < line.x.length; i++) c[i] = c[i - 1] + Math.hypot(line.x[i] - line.x[i - 1], line.z[i] - line.z[i - 1]); cumulative.set(line, c); }
  return c;
}
/** The point `s` metres along a line from its start and the unit tangent there; null off its ends. */
export function arcPoint(line: StreetLine, s: number): { x: number; z: number; tx: number; tz: number } | null {
  const c = runs(line), n = c.length;
  if (s < 0 || s > c[n - 1] + 1e-3 || n < 2) return null;
  // The segment holding s (binary search), skipping zero-length ones for the tangent.
  let lo = 1, hi = n - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (c[m] < s) lo = m + 1; else hi = m; }
  let i = lo; while (i < n - 1 && c[i] - c[i - 1] < 1e-6) i++;
  while (i > 1 && c[i] - c[i - 1] < 1e-6) i--;
  const len = c[i] - c[i - 1] || 1e-6, t = Math.max(0, Math.min(1, (s - c[i - 1]) / len)), dx = line.x[i] - line.x[i - 1], dz = line.z[i] - line.z[i - 1];
  return { x: line.x[i - 1] + dx * t, z: line.z[i - 1] + dz * t, tx: dx / len, tz: dz / len };
}

/** A yes/no map of the ground (a settlement's land cover: a costly polygon test) looked up once
 *  per `cell`-metre square, at its middle. */
export function byCell(test: (x: number, z: number) => boolean, cell = 8): (x: number, z: number) => boolean {
  const known = new Map<number, boolean>();
  return (x, z) => {
    const i = Math.floor(x / cell), j = Math.floor(z / cell), k = (i + 32768) * 65536 + (j + 32768);
    let v = known.get(k); if (v === undefined) known.set(k, v = test((i + .5) * cell, (j + .5) * cell));
    return v;
  };
}
