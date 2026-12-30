// Ridden bridges: one merged, vertex-coloured, flat-shaded mesh per span (one draw call, the
// mapped structures' material).
//
// Per span, from `planBridge` (bridgeProfile.ts):
//   DECK      — a girder under the ridden asphalt: dark top (verge-coloured beyond the lanes),
//               light concrete sides, soffit. On the approaches it lies in the fitted ground.
//   EDGES     — a free side: an edge beam with a steel railing (a stone balustrade on short
//               town bridges); beside a mapped carriageway: a concrete barrier with a steel
//               rail; beside a mapped footway: nothing (its own railing is the bridge edge);
//               beside either, a kerb strip closes the joint. None where a street joins at
//               grade, none on the approaches (the ground there is level with the road).
//   PIERS     — a cap beam across the whole structure (twin decks included) on columns, with
//               a footing at the waterline; kept off the streets under a viaduct.
//   PYLONS    — cable-stayed crossings: two pylons with fans of stays (bridgeProfile rules).
//   ABUTMENTS — a block under each end of the structure.

import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { RoadKind, type RouteWorld } from "@shared/routeWorld";
import { ElevationSampler } from "@shared/realTerrain";
import { getLakes, getRavines, getRealTerrain, getRouteWorld, getTrack, type Lake } from "../mapClient";
import type { TrackPath } from "../track";
import { urbanWeight } from "../world/worldField";
import { BRIDGE_PROFILE, CABLE_STAYED, deckExtent, deckSide, getBridgeSpans, junctionAt, mappedDeckSegments, neighbourDecks, planBridge, sampleBridge, stayPlanes, waterLevelField,
  type BridgePlan, type BridgeSample, type BridgeSpan, type DeckSegments, type NeighbourDeck } from "./bridgeProfile";
import { useDistanceCull } from "./distanceCull";
import { structureMaterial } from "./worldMaterials";

type RGB = [number, number, number];
type V3 = [number, number, number];
const rgb = (hex: number): RGB => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };

/** Girder depth under long decks and short ones (m); a long deck spans more than LONG_DECK m. */
const DECK_DEPTH = 1.5, SHORT_DEPTH = .7, LONG_DECK = 100;
/** Edge beam: inner face in from the deck edge, overhang, top above the road, fascia below (m). */
const EDGE_IN = .45, EDGE_OUT = .1, EDGE_TOP = .25, EDGE_FASCIA = .35;
/** Steel railing on the edge beam: a post every 4 m piece; top and middle rail heights (m). */
const RAIL_TOP = 1.12, RAIL_MID = .64;
/** Joint to a mapped deck alongside (a cycle track, a carriageway): a concrete kerb strip this
 *  high over the gap, lapping JOINT_LAP onto the other deck's surface. The mapped deck draws no
 *  top over its own edge band on that side (worldField `bridgeSection`), and its soffit faces
 *  down: stopping short, the strip left a sliver of river showing between the decks (m). */
const JOINT_KERB = .12, JOINT_LAP = .04;
/** A mapped street within this height of the deck meets it at grade (a junction); lower, it passes under (m). */
const JUNCTION_GRADE = 2.5;
/** Stone balustrade: plinth, balusters, coping, pedestal spacing (m). */
const PLINTH = .42, COPING = .86, BALUSTER_STEP = .34, PEDESTAL_STEP = 6;
/** Concrete barrier as ref2's guardrail module: a tapered block (half widths by height) with a
 *  steel rail on posts every 4 m. */
const BARRIER: [number, number][] = [[.28, -.05], [.16, .85]];
const BARRIER_RAIL = [.9, 1.14] as const;
/** Pier: columns about every PIER_COLUMN m across, cap beam height, footing above the water (m). */
const PIER_COLUMN = 10, PIER_CAP = 1.3, FOOTING_RISE = .7;
/** A pier needs this much column under its cap; lower down the deck rests on its embankment (m). */
const PIER_MIN_COLUMN = 1.2;
/** Stay cable half thickness (m). */
const STAY = .09;

/** Deck top: asphalt under the ridden lanes, the ride's concrete verge colour out to the edge
 *  (it shows where the verge gives way to a joining path). */
const VERGE = rgb(0x858b87), DECK_TOP = rgb(0x4a4a4a), CONCRETE = rgb(0xd3cfc6), GIRDER = rgb(0xbdb9b0), SOFFIT = rgb(0x8f8c86), PIER = rgb(0xb4b0a7), FOOTING = rgb(0x9a968d);
const BARRIER_CONCRETE = rgb(0xbfbbb2), STEEL = rgb(0x8a949b), BARRIER_STEEL = rgb(0xa9b1b6), STAYS = rgb(0xe4e5e3), STONE = rgb(0xc8bea8), STONE_CAP = rgb(0xd6cdb8);

/** Flat-shaded triangles with per-face normals, each facing away from a given inside point. */
class FacetBuilder {
  p: number[] = []; n: number[] = []; c: number[] = [];
  tri(a: V3, b: V3, c: V3, col: RGB, inside: V3) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz); if (l < 1e-9) return;
    nx /= l; ny /= l; nz /= l;
    const out = ((a[0] + b[0] + c[0]) / 3 - inside[0]) * nx + ((a[1] + b[1] + c[1]) / 3 - inside[1]) * ny + ((a[2] + b[2] + c[2]) / 3 - inside[2]) * nz;
    const [q, r, s] = out >= 0 ? [a, b, c] : [a, c, b], k = out >= 0 ? 1 : -1;
    // Lit tone per facet: tops lighter, undersides darker (the low-poly look of the reference kit).
    const tone = ny * k > .7 ? 1.05 : ny * k < -.5 ? .78 : 1;
    for (const v of [q, r, s]) { this.p.push(v[0], v[1], v[2]); this.n.push(nx * k, ny * k, nz * k); this.c.push(col[0] * tone, col[1] * tone, col[2] * tone); }
  }
  quad(a: V3, b: V3, c: V3, d: V3, col: RGB, inside: V3) { this.tri(a, b, c, col, inside); this.tri(a, c, d, col, inside); }
  /** A solid between a bottom and a top ring of four corners each (sides; top and bottom optional). */
  prism(bottom: V3[], top: V3[], col: RGB, caps = { top: true, bottom: false }) {
    const inside: V3 = [0, 0, 0];
    for (const v of [...bottom, ...top]) { inside[0] += v[0] / 8; inside[1] += v[1] / 8; inside[2] += v[2] / 8; }
    for (let k = 0; k < 4; k++) this.quad(bottom[k], bottom[(k + 1) % 4], top[(k + 1) % 4], top[k], col, inside);
    if (caps.top) this.quad(top[0], top[1], top[2], top[3], col, inside);
    if (caps.bottom) this.quad(bottom[0], bottom[1], bottom[2], bottom[3], col, inside);
  }
  /** Box on a frame: centre (x, z), heading (tx, tz), half length along and across, from y0 to y1;
   *  the top can shrink by `taper` (a share of the base half sizes). */
  block(x: number, z: number, tx: number, tz: number, along: number, across: number, y0: number, y1: number, col: RGB, taper = 0, bottom = false, top = true) {
    const ring = (y: number, k: number): V3[] => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [x + tx * u * along * k + tz * v * across * k, y, z + tz * u * along * k - tx * v * across * k] as V3);
    this.prism(ring(y0, 1), ring(y1, 1 - taper), col, { top, bottom });
  }
  /** Beam between two points (a rail, a stay): square section of half size `h`, no end caps;
   *  a rail can leave out its underside. */
  beam(a: V3, b: V3, h: number, col: RGB, underside = true) {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(d[0], d[1], d[2]) || 1;
    // Side vector horizontal and square to the beam; up square to both.
    let sx = -d[2], sz = d[0]; const sl = Math.hypot(sx, sz) || 1; sx /= sl; sz /= sl;
    const ux = (d[1] * sz) / l, uy = (d[2] * sx - d[0] * sz) / l, uz = (-d[1] * sx) / l, sign = uy < 0 ? -1 : 1;
    const off = (p: V3, u: number, v: number): V3 => [p[0] + sx * u * h + ux * sign * v * h, p[1] + uy * sign * v * h, p[2] + sz * u * h + uz * sign * v * h];
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]], inside: V3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    for (let k = underside ? 0 : 1; k < 4; k++) {
      const [u0, v0] = corners[k], [u1, v1] = corners[(k + 1) % 4];
      this.quad(off(a, u0, v0), off(a, u1, v1), off(b, u1, v1), off(b, u0, v0), col, inside);
    }
  }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.c, 3));
    g.computeBoundingBox(); g.computeBoundingSphere();
    return g;
  }
}

/** Point on a sample's cross-section: `lateral` along its side vector, `dy` above the road. */
const at = (s: BridgeSample, lateral: number, dy: number): V3 => [s.pos.x + s.tan.z * lateral, s.pos.y + dy, s.pos.z - s.tan.x * lateral];
/** An open profile [lateral, dy] extruded between two samples; each face faces away from `inner`. */
function extrude(out: FacetBuilder, a: BridgeSample, b: BridgeSample, profile: [number, number][], col: RGB, inner: [number, number], profileB = profile) {
  const inside = (s: BridgeSample) => at(s, inner[0], inner[1]);
  const mid: V3 = inside(a).map((v, k) => (v + inside(b)[k]) / 2) as V3;
  for (let k = 1; k < profile.length; k++)
    out.quad(at(a, profile[k - 1][0], profile[k - 1][1]), at(a, profile[k][0], profile[k][1]), at(b, profileB[k][0], profileB[k][1]), at(b, profileB[k - 1][0], profileB[k - 1][1]), col, mid);
}

/** `decks`: mapped bridge decks; `blockers`: streets and rails under the deck (no piers on them);
 *  `junctions`: every mapped road on the ground (no parapet across one joining at grade); `groundAt`:
 *  the elevation model (no pier where the deck rests on its embankment). */
interface SpanContext { track: TrackPath; span: BridgeSpan; plan: BridgePlan; decks: DeckSegments; blockers: DeckSegments; junctions: DeckSegments; levelAt: (x: number, z: number) => number | undefined; groundAt?: (x: number, z: number) => number | undefined;
  /** One-network routes: square, constant-width approach slabs overlap the terrain seam. */
  flush?: boolean }

/** The whole span as one geometry. */
export function buildBridgeGeometry(ctx: SpanContext): THREE.BufferGeometry {
  const { track, plan, span } = ctx, out = new FacetBuilder(), samples = sampleBridge(track, span, ctx.flush);
  const depth = span.core.end - span.core.start > LONG_DECK ? DECK_DEPTH : SHORT_DEPTH;
  const neighbours = samples.map(s => neighbourDecks(ctx.decks, s.pos.x, s.pos.z, s.tan.x, s.tan.z));
  buildDeck(out, samples, depth);
  if (!samples[0].fullLoop) for (const side of [1, -1] as const) buildEdge(out, samples, neighbours, ctx, side);
  for (const s of plan.piers) buildPier(out, ctx, s, depth);
  plan.pylons.forEach((s, k) => buildPylon(out, ctx, s, depth, k === 0 ? 1 : -1));
  if (!samples[0].fullLoop) {
    const start=ctx.flush?span.start:span.core.start,end=ctx.flush?span.end:span.core.end;
    for (const s of [start,end]) buildAbutment(out, ctx, s, depth, s === start ? -1 : 1);
  }
  return out.build();
}

// Deck: every 2 m sample (the road ribbon's own spacing), so its top never shows through the
// road: it lies only 15 mm under the asphalt, and a 4 m chord rose through it on a sag curve.
function buildDeck(out: FacetBuilder, samples: BridgeSample[], depth: number) {
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1], b = samples[i], ha = a.deckHalf, hb = b.deckHalf, la = a.deckLift, lb = b.deckLift;
    const inner: [number, number] = [0, (la + lb) / 2 - depth / 2];
    const ra = a.half, rb = b.half;
    extrude(out, a, b, [[-ra, la], [ra, la]], DECK_TOP, inner, [[-rb, lb], [rb, lb]]);
    for (const k of [1, -1]) extrude(out, a, b, [[ra * k, la], [ha * k, la]], VERGE, inner, [[rb * k, lb], [hb * k, lb]]);
    extrude(out, a, b, [[ha, la], [ha, la - depth], [-ha, la - depth], [-ha, la]], GIRDER, inner, [[hb, lb], [hb, lb - depth], [-hb, lb - depth], [-hb, lb]]);
  }
  // End faces.
  for (const [s, dir] of [[samples[0], -1], [samples.at(-1)!, 1]] as const) {
    const inside: V3 = [s.pos.x - s.tan.x * dir, s.pos.y + s.deckLift - depth / 2, s.pos.z - s.tan.z * dir];
    out.quad(at(s, -s.deckHalf, s.deckLift), at(s, s.deckHalf, s.deckLift), at(s, s.deckHalf, s.deckLift - depth), at(s, -s.deckHalf, s.deckLift - depth), SOFFIT, inside);
  }
}

/** Closes an extruded profile at one sample (a fan over its corners). */
function cap(out: FacetBuilder, s: BridgeSample, profile: [number, number][], col: RGB, inside: V3) {
  const p = profile.map(([l, y]) => at(s, l, y));
  for (let k = 2; k < p.length; k++) out.tri(p[0], p[k - 1], p[k], col, inside);
}

// Edges, per 4 m piece: what borders the deck decides the treatment (see the header); runs of
// one treatment are closed at their ends (end faces, end posts, pedestals).
function buildEdge(out: FacetBuilder, samples: BridgeSample[], neighbours: NeighbourDeck[][], ctx: SpanContext, side: 1 | -1) {
  const { span, plan } = ctx, depth = span.core.end - span.core.start > LONG_DECK ? DECK_DEPTH : SHORT_DEPTH;
  const pieces: number[] = [];
  for (let i = 0; i < samples.length; i += 2) pieces.push(i);
  if (pieces.at(-1) !== samples.length - 1) pieces.push(samples.length - 1);
  const kinds = pieces.slice(1).map((i1, k) => {
    const i0 = pieces[k], mid = (samples[i0].s + samples[i1].s) / 2, approach = mid < span.core.start || mid > span.core.end;
    if (approach) return "none";
    const s = samples[(i0 + i1) >> 1], [x, , z] = at(s, s.railOffset * side, 0), y = s.pos.y;
    if (junctionAt(ctx.junctions, x, z, s.tan.x, s.tan.z, (qx, qz) => { const g = ctx.groundAt?.(qx, qz); return g === undefined || Math.abs(g - y) < JUNCTION_GRADE; })) return "none";
    const kind = deckSide(neighbours[(i0 + i1) >> 1], side, samples[i0].railOffset);
    return kind === "path" ? "none" : kind === "traffic" ? "barrier" : "rail";
  });
  const beam = (s: BridgeSample): [number, number][] => [[s.deckHalf - EDGE_IN, .02], [s.deckHalf - EDGE_IN, EDGE_TOP], [s.deckHalf + EDGE_OUT, EDGE_TOP], [s.deckHalf + EDGE_OUT, -EDGE_FASCIA], [s.deckHalf, -EDGE_FASCIA]].map(([l, y]) => [l * side, y] as [number, number]);
  kinds.forEach((kind, k) => {
    const i0 = pieces[k], i1 = pieces[k + 1], a = samples[i0], b = samples[i1], first = kinds[k - 1] !== kind, last = kinds[k + 1] !== kind;
    if (kind === "barrier") barrier(out, samples, i0, i1, side, first, last);
    if (kind !== "rail") {
      const mid = (a.s + b.s) / 2;
      if (mid > span.core.start && mid < span.core.end) joint(out, samples, neighbours, i0, i1, side, depth, first, last);
      return;
    }
    // Edge beam: inner face, top, outer overhang, fascia underside.
    const inside = at(a, (a.deckHalf - .2) * side, 0);
    extrude(out, a, b, beam(a), CONCRETE, [(a.deckHalf - 1) * side, -1], beam(b));
    if (first) cap(out, a, beam(a), CONCRETE, at(b, (b.deckHalf - .2) * side, 0));
    if (last) cap(out, b, beam(b), CONCRETE, inside);
    if (plan.balustrade) balustrade(out, samples, i0, i1, side, first, last);
    else railing(out, samples, i0, i1, side, last);
  });
}

/** The gap between the ridden deck and a mapped deck alongside, closed by a kerb strip. */
function joint(out: FacetBuilder, samples: BridgeSample[], neighbours: NeighbourDeck[][], i0: number, i1: number, side: 1 | -1, depth: number, first: boolean, last: boolean) {
  const inner = (i: number) => { let e = Infinity; for (const n of neighbours[i]) if (n.offset * side > 0) e = Math.min(e, n.offset * side - n.half); return e; };
  let ea = inner(i0), eb = inner(i1);
  if (!Number.isFinite(ea)) ea = eb; if (!Number.isFinite(eb)) eb = ea;
  if (!Number.isFinite(ea)) return;
  const a = samples[i0], b = samples[i1];
  const strip = (s: BridgeSample, e: number): [number, number][] => { const o = Math.max(s.deckHalf + .05, e + JOINT_LAP); return [[s.deckHalf - .25, .02], [s.deckHalf - .25, JOINT_KERB], [o, JOINT_KERB], [o, -depth], [s.deckHalf, -depth]].map(([l, y]) => [l * side, y] as [number, number]); };
  extrude(out, a, b, strip(a, ea), CONCRETE, [a.deckHalf * side, -depth / 2], strip(b, eb));
  if (first) cap(out, a, strip(a, ea), CONCRETE, at(b, b.deckHalf * side, -depth / 2));
  if (last) cap(out, b, strip(b, eb), CONCRETE, at(a, a.deckHalf * side, -depth / 2));
}

function railing(out: FacetBuilder, samples: BridgeSample[], i0: number, i1: number, side: 1 | -1, last: boolean) {
  const a = samples[i0], b = samples[i1], o = (s: BridgeSample) => s.railOffset * side;
  for (const [y, h] of [[RAIL_TOP, .055], [RAIL_MID, .03]] as const) out.beam(at(a, o(a), y), at(b, o(b), y), h, STEEL, false);
  // A post every 4 m piece (and one closing the run).
  for (const i of last ? [i0, i1] : [i0]) {
    const s = samples[i], p = at(s, o(s), 0);
    // Posts end inside the top rail: no caps.
    out.block(p[0], p[2], s.tan.x, s.tan.z, .04, .04, s.pos.y + EDGE_TOP, s.pos.y + RAIL_TOP, STEEL, 0, false, false);
  }
}

function balustrade(out: FacetBuilder, samples: BridgeSample[], i0: number, i1: number, side: 1 | -1, first: boolean, last: boolean) {
  const a = samples[i0], b = samples[i1], o = (s: BridgeSample) => s.railOffset * side, w = .2;
  const band = (y0: number, y1: number, half: number): [number, number][] => [[-half, y0], [-half, y1], [half, y1], [half, y0]];
  const shift = (s: BridgeSample, p: [number, number][]) => p.map(([l, y]) => [o(s) + l, y] as [number, number]);
  extrude(out, a, b, shift(a, band(EDGE_TOP, PLINTH, w)), STONE, [o(a), EDGE_TOP], shift(b, band(EDGE_TOP, PLINTH, w)));
  extrude(out, a, b, shift(a, band(COPING, COPING + .16, w + .05)), STONE_CAP, [o(a), COPING + .08], shift(b, band(COPING, COPING + .16, w + .05)));
  const pa = at(a, o(a), 0), pb = at(b, o(b), 0), len = Math.hypot(pb[0] - pa[0], pb[2] - pa[2]);
  const pedestal = (x: number, z: number, y: number) => out.block(x, z, a.tan.x, a.tan.z, .28, .28, y + EDGE_TOP, y + COPING + .3, STONE_CAP);
  if (first) pedestal(pa[0], pa[2], a.pos.y);
  if (last) pedestal(pb[0], pb[2], b.pos.y);
  for (let d = BALUSTER_STEP / 2; d < len; d += BALUSTER_STEP) {
    const t = d / len, x = pa[0] + (pb[0] - pa[0]) * t, z = pa[2] + (pb[2] - pa[2]) * t, y = a.pos.y + (b.pos.y - a.pos.y) * t, station = a.s + (b.s - a.s) * t;
    if ((first && d < .5) || (last && len - d < .5)) continue;
    if (Math.abs(station - Math.round(station / PEDESTAL_STEP) * PEDESTAL_STEP) < BALUSTER_STEP / 2) pedestal(x, z, y);
    else out.block(x, z, a.tan.x, a.tan.z, .065, .065, y + PLINTH, y + COPING, STONE);
  }
}

/** Concrete barrier (ref2's guardrail module) with a steel rail on posts every 4 m piece. */
function barrier(out: FacetBuilder, samples: BridgeSample[], i0: number, i1: number, side: 1 | -1, first: boolean, last: boolean) {
  const a = samples[i0], b = samples[i1], centre = (s: BridgeSample) => s.railOffset * side;
  const profile = (s: BridgeSample): [number, number][] => {
    const c = centre(s);
    return [...BARRIER.map(([h, y]) => [c - h, y] as [number, number]), ...BARRIER.slice().reverse().map(([h, y]) => [c + h, y] as [number, number])];
  };
  extrude(out, a, b, profile(a), BARRIER_CONCRETE, [centre(a), .2], profile(b));
  if (first) cap(out, a, profile(a), BARRIER_CONCRETE, at(b, centre(b), .3));
  if (last) cap(out, b, profile(b), BARRIER_CONCRETE, at(a, centre(a), .3));
  const pa = at(a, centre(a), 0), pb = at(b, centre(b), 0);
  // The rail sits on the barrier's road side edge, as the reference guardrail.
  out.quad(at(a, centre(a) - .06 * side, BARRIER_RAIL[0]), at(b, centre(b) - .06 * side, BARRIER_RAIL[0]), at(b, centre(b) - .06 * side, BARRIER_RAIL[1]), at(a, centre(a) - .06 * side, BARRIER_RAIL[1]), BARRIER_STEEL, at(a, centre(a) + side, 1));
  out.quad(at(a, centre(a) + .02 * side, BARRIER_RAIL[1]), at(b, centre(b) + .02 * side, BARRIER_RAIL[1]), at(b, centre(b) - .06 * side, BARRIER_RAIL[1]), at(a, centre(a) - .06 * side, BARRIER_RAIL[1]), BARRIER_STEEL, at(a, centre(a), 0));
  out.quad(at(a, centre(a) + .02 * side, BARRIER_RAIL[0]), at(b, centre(b) + .02 * side, BARRIER_RAIL[0]), at(b, centre(b) + .02 * side, BARRIER_RAIL[1]), at(a, centre(a) + .02 * side, BARRIER_RAIL[1]), BARRIER_STEEL, at(a, centre(a) - side, 1));
  out.block(pa[0], pa[2], a.tan.x, a.tan.z, .05, .05, a.pos.y + .8, a.pos.y + BARRIER_RAIL[1] - .02, BARRIER_STEEL);
  if (last) out.block(pb[0], pb[2], b.tan.x, b.tan.z, .05, .05, b.pos.y + .8, b.pos.y + BARRIER_RAIL[1] - .02, BARRIER_STEEL);
}

/** Cross-section of the structure at a station: position, heading, side extents and water. */
function station(ctx: SpanContext, s: number) {
  const { track } = ctx, pos = track.positionAt(new THREE.Vector3(), s), tan = track.tangentAt(new THREE.Vector3(), s);
  tan.y = 0; tan.normalize();
  const half = track.halfWidthAt(s), deckHalf = half + BRIDGE_PROFILE.shoulder, neighbours = neighbourDecks(ctx.decks, pos.x, pos.z, tan.x, tan.z);
  const [lo, hi] = deckExtent(neighbours, deckHalf);
  return { pos, tan, half, deckHalf, neighbours, lo, hi, level: ctx.levelAt(pos.x, pos.z) };
}
const lateralPoint = (st: ReturnType<typeof station>, lateral: number, along = 0): [number, number] => [st.pos.x + st.tan.z * lateral + st.tan.x * along, st.pos.z - st.tan.x * lateral + st.tan.z * along];

/** Columns clear of streets and rails under the deck: the station moves up to 12 m, else no pier. */
function clearStation(ctx: SpanContext, s: number): number | null {
  for (const shift of [0, 4, -4, 8, -8, 12, -12]) {
    const st = station(ctx, s + shift), n = Math.max(1, Math.round((st.hi - st.lo) / PIER_COLUMN));
    let clear = true;
    for (let k = 0; k < n && clear; k++) {
      const [x, z] = lateralPoint(st, st.lo + (st.hi - st.lo) * (k + .5) / n), b = ctx.blockers;
      for (let j = 0; j < b.ax.length && clear; j++) {
        const dx = b.bx[j] - b.ax[j], dz = b.bz[j] - b.az[j], l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - b.ax[j]) * dx + (z - b.az[j]) * dz) / l2));
        if (Math.hypot(b.ax[j] + dx * t - x, b.az[j] + dz * t - z) < b.half[j] + 2.5) clear = false;
      }
    }
    if (clear) return s + shift;
  }
  return null;
}

function buildPier(out: FacetBuilder, ctx: SpanContext, s0: number, depth: number) {
  const s = clearStation(ctx, s0);
  if (s === null) return;
  const st = station(ctx, s), top = st.pos.y + BRIDGE_PROFILE.deckLift - depth, width = st.hi - st.lo, n = Math.max(1, Math.round(width / PIER_COLUMN));
  const bottom = st.level !== undefined ? st.level - 3 : ctx.span.floorY, across = Math.min(1.6, width / n * .22 + .5);
  const [cx, cz] = lateralPoint(st, (st.lo + st.hi) / 2), footing = st.level !== undefined ? st.level + FOOTING_RISE : undefined;
  // Over water a pier stands wherever its top clears its footing, its cap down to the footing when
  // the columns have no room (a 3 m deck's 1.5 m girder left the cap 1.5 m up: long low bridges
  // spanned the river with none); on land a low deck rests on its embankment.
  if (footing !== undefined ? top <= footing : top - (ctx.groundAt?.(cx, cz) ?? -Infinity) < PIER_CAP + PIER_MIN_COLUMN) return;
  const cap = Math.max(top - PIER_CAP, footing ?? -Infinity);
  out.block(cx, cz, st.tan.x, st.tan.z, 1.1, width / 2 - .15, cap, top, PIER, 0, true);
  if (cap === top - PIER_CAP) for (let k = 0; k < n; k++) {
    const [x, z] = lateralPoint(st, st.lo + width * (k + .5) / n);
    out.block(x, z, st.tan.x, st.tan.z, .9, across, bottom, cap, PIER, 0);
  }
  if (st.level !== undefined) out.block(cx, cz, st.tan.x, st.tan.z, 2.2, width / 2 + .8, st.level - 2, st.level + FOOTING_RISE, FOOTING, .08);
}

/** A pylon: a wide pier under the decks on a footing; above them one column in the median or two
 *  legs astride the deck (with a cross beam well above the chase camera); fans of stays. */
function buildPylon(out: FacetBuilder, ctx: SpanContext, s: number, depth: number, toMain: 1 | -1) {
  const { track, plan, span } = ctx, st = station(ctx, s), deckTop = st.pos.y + BRIDGE_PROFILE.deckLift, bottom = st.level !== undefined ? st.level - 3 : span.floorY;
  const height = Math.max(CABLE_STAYED.heightMin, Math.min(CABLE_STAYED.heightMax, plan.main * CABLE_STAYED.height)), top = deckTop + height;
  const [cx, cz] = lateralPoint(st, (st.lo + st.hi) / 2);
  out.block(cx, cz, st.tan.x, st.tan.z, 2.2, (st.hi - st.lo) / 2 + .4, bottom, deckTop - depth, PIER, 0, true);
  if (st.level !== undefined) out.block(cx, cz, st.tan.x, st.tan.z, 4.2, (st.hi - st.lo) / 2 + 2.2, st.level - 2, st.level + FOOTING_RISE + .3, FOOTING, .06);
  const planes = stayPlanes(st.half, st.deckHalf, st.neighbours);
  for (const lateral of planes) {
    const [x, z] = lateralPoint(st, lateral);
    out.block(x, z, st.tan.x, st.tan.z, 1.6, 1.25, deckTop - depth, top, CONCRETE, .32);
    // Chamfered cap.
    const apex: V3 = [x, top + 1.8, z], ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [x + st.tan.x * u * 1.09 + st.tan.z * v * .85, top, z + st.tan.z * u * 1.09 - st.tan.x * v * .85] as V3);
    for (let k = 0; k < 4; k++) out.tri(ring[k], ring[(k + 1) % 4], apex, CONCRETE, [x, top, z]);
  }
  if (planes.length === 2) {
    const [ax, az] = lateralPoint(st, planes[0]), [bx, bz] = lateralPoint(st, planes[1]), y = deckTop + height * .62;
    out.block((ax + bx) / 2, (az + bz) / 2, st.tan.x, st.tan.z, .9, Math.abs(planes[1] - planes[0]) / 2, y - .9, y + .9, CONCRETE, 0, true);
  }
  // Stays: two fans per plane, anchored up the top third of the pylon (the longest highest).
  const c = CABLE_STAYED, reachBack = Math.min(plan.main * .42, toMain > 0 ? s - span.core.start - 20 : span.core.end - s - 20), p = new THREE.Vector3(), t = new THREE.Vector3();
  for (const lateral of planes) for (const [dir, reach] of [[toMain, plan.main / 2 - c.midGap], [-toMain, reachBack]] as const) {
    if (reach < c.firstStay + 10) continue;
    for (let j = 0; j < c.stays; j++) {
      const u = j / (c.stays - 1), d = c.firstStay + (reach - c.firstStay) * u, sa = s + dir * d;
      track.positionAt(p, sa, lateral); track.tangentAt(t, sa);
      const y = top - 1.2 - (1 - u) * height * .32, [x, z] = lateralPoint(st, lateral, dir * .9 * (1 - .32 * (y - deckTop + depth) / (height + depth)));
      out.beam([p.x, p.y + BRIDGE_PROFILE.deckLift + .1, p.z], [x, y, z], STAY, STAYS);
    }
  }
}

function buildAbutment(out: FacetBuilder, ctx: SpanContext, s: number, depth: number, outward: 1 | -1) {
  const st = station(ctx, s), top = st.pos.y + BRIDGE_PROFILE.deckLift - depth, [cx, cz] = lateralPoint(st, (st.lo + st.hi) / 2, outward * -1.5);
  // A flush deck's abutment stays under the deck (the approach road's ground runs up to its end);
  // otherwise it reaches under the approach too.
  out.block(cx, cz, st.tan.x, st.tan.z, ctx.flush ? 1.5 : 4.5, (st.hi - st.lo) / 2 + .3, Math.min(ctx.span.floorY, top - 12), top, GIRDER, 0);
}

/** Water level along the ride for procedural lakes (routes without mapped water). */
const lakeLevel = (lakes: readonly Lake[]) => (x: number, z: number) => { for (const l of lakes) if (Math.hypot(x - l.x, z - l.z) < l.radius) return l.waterY; return undefined; };
const townCache = new WeakMap<RouteWorld, (x: number, z: number) => number>();

export function Bridge() {
  const lakes = getLakes(), ravines = getRavines(), track = getTrack(), world = getRouteWorld();
  const plan = useMemo(() => getBridgeSpans(track, lakes, ravines), [track, lakes, ravines]);
  const geometries = useMemo(() => {
    const levelAt = world ? waterLevelField(world) : lakeLevel(lakes), p = new THREE.Vector3(), real = getRealTerrain();
    const dem = real ? new ElevationSampler(real.reference, real.manifest.zoom, real.tiles) : null;
    const groundAt = dem ? (x: number, z: number) => { try { return dem.heightAt(x, z) - real!.manifest.datum; } catch { return undefined; } } : undefined;
    let town: ((x: number, z: number) => number) | undefined;
    if (world) { town = townCache.get(world); if (!town) townCache.set(world, town = urbanWeight(world)); }
    return plan.map(span => {
      let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
      for (let s = span.start; s <= span.end; s += 8) { track.positionAt(p, s); minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); }
      const box = { minX: minX - 60, minZ: minZ - 60, maxX: maxX + 60, maxZ: maxZ + 60 };
      // (The ride's own roads, in one-network worlds, are the ride itself: no neighbour of its deck.)
      const decks = mappedDeckSegments(world, box, road => !!road.bridge && !road.ride && !road.dup), blockers = mappedDeckSegments(world, box, road => !road.bridge && !road.tunnel && !road.ride && !road.dup && road.kind < RoadKind.Path);
      const junctions = mappedDeckSegments(world, box, road => !road.bridge && !road.tunnel && !road.ride && !road.dup);
      track.positionAt(p, (span.core.start + span.core.end) / 2);
      const bridgePlan = planBridge(span.core, s => { track.positionAt(p, s); return levelAt(p.x, p.z); }, town?.(p.x, p.z) ?? 0);
      return buildBridgeGeometry({ track, span, plan: bridgePlan, decks, blockers, junctions, levelAt, groundAt, flush: !!track.decks });
    });
  }, [track, plan, world, lakes]);
  useEffect(() => () => geometries.forEach(g => g.dispose()), [geometries]);
  // Bridges far down the route are switched off, not just frustum-culled every frame.
  const cullRef = useRef<THREE.Group>(null);
  useDistanceCull(cullRef, 2500);
  if (geometries.length === 0) return null;
  return (
    <group ref={cullRef}>
      {geometries.map((geometry, i) => (
        <group key={i} name={`Bridge ${i}`} userData={{ span: plan[i] }}>
          <mesh geometry={geometry} material={structureMaterial()} castShadow receiveShadow matrixAutoUpdate={false} />
        </group>
      ))}
    </group>
  );
}
