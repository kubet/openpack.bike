// The mapped street network as kerbed geometry: carriageways meet in junctions whose outline is
// found as osm2streets and Streets GL find theirs (each node's streets sorted by angle, the kerb
// lines of neighbouring streets intersected, the streets trimmed back to that point), with the
// corner rounded into a curved kerb return (the curved kerb module of ref.png). Beside the kerb,
// sidewalks are raised bands (OSM2World's kerb and sidewalk lanes): a kerb face KERB_HEIGHT high,
// a light kerb stone along the top, a darker border, then the paving (or a red cycle track first),
// then a back face down to the ground; a sidewalk mapped beyond a grass verge is a strip of its
// own, the kerb keeping just its stone. Bands are clipped where a wall, water or another
// carriageway comes closer (a median keeps only its kerbs), so neighbouring streets never pave the
// same ground twice. Crossings drop the kerb (a ramp and a tactile strip), drives and paths
// reaching the carriageway too; paths meeting a band from behind climb onto it by a short ramp.
//
// The carriageway itself stays painted into the ground (`WorldField.roadMask`); this module also
// paints the kerb returns into that mask so the asphalt reaches every rounded kerb.
//
// The ridden road is one of these streets (`WorldRoad.ride`): its junctions, kerbs and sidewalks
// are built by the same rules as every other's.

import { RoadKind } from "@shared/routeWorld";
import {union,type MultiPolygon,type Polygon,type Pair} from "polygon-clipping";

/** Kerb height, the light kerb stone's width on top and the slightly darker border band behind it
 *  (the reference kerb, gameplay1), and how far faces reach below the ground (m). */
export const KERB_HEIGHT = .15, KERB_TOP = .3, BORDER = .3;
const KERB_SINK = .06;
/** Dropped kerbs at crossings: flush (DROP_KERB high) within DROP_CORE of the crossing's line
 *  along the kerb, easing back to full height by DROP_REACH; across the sidewalk the paving ramps
 *  back up over RAMP_DEPTH; a tactile strip TACTILE deep lies behind the kerb stone (m). */
const DROP_CORE = 1.6, DROP_REACH = 2.4, DROP_KERB = .02, RAMP_DEPTH = 1.2, TACTILE = .6;
/** Where a band ends (a gap in the mapping, out of town, a wall at the kerb) it ramps down to the
 *  ground over this length (m). */
const END_RAMP = 1.2;
/** Along a street, a gap in its sidewalk shorter than BAND_GAP_FILL between two stretches of it is
 *  paved on, and a stretch shorter than BAND_RUN_MIN between two gaps is left out: the sidewalk is
 *  decided every few metres (town land, the frontage) and flickered into loose pads (m). */
const BAND_GAP_FILL = 16, BAND_RUN_MIN = 10;
/** A sidewalk's offset and width ease over this length either way along it; the paving it keeps
 *  at least (m). */
const BAND_EASE = 6, BAND_MIN_KEEP = .6;
/** Where the ridden way runs over a band it lies flush, easing back up over FLUSH_EASE along the
 *  kerb; the ride is probed along each band every FLUSH_PROBE (m). */
const FLUSH_EASE = 1.2, FLUSH_PROBE = .25;
/** Endpoints this close are one node; ends within END_CLUSTER of each other are one junction
 *  (a mapped node and a way split a little off it); an endpoint this close outside another
 *  carriageway's kerb, heading into it, joins it at a T (m). */
const WELD = .8, END_CLUSTER = 3, T_JOIN = 2.5;
/** How far along two kerbs their meeting is searched from a node (m, and at most half each kerb). */
const CORNER_REACH = 45;
/** Kerb return radius by street class (the smaller street of a corner sets it), and the longest
 *  tangent a return may take along either kerb (m). */
const RETURN: Partial<Record<RoadKind, number>> = { [RoadKind.Motorway]: 8, [RoadKind.Trunk]: 7, [RoadKind.Primary]: 6, [RoadKind.Secondary]: 5.5, [RoadKind.Tertiary]: 4.5, [RoadKind.Minor]: 3.5, [RoadKind.Service]: 2.5 };
const RETURN_TANGENT = 14;
/** Narrowest raised band kept (m): narrower, the band ends there (a wall at the kerb). A kerb
 *  strip alone (KERB_STRIP) is wider. */
const BAND_MIN = .25;
/** A sidewalk mapped beyond a grass verge at least VERGE_SPLIT wide is its own raised strip; the
 *  kerb before the verge keeps a KERB_STRIP wide stone (the verge is the ground's own lawn) (m). */
export const KERB_STRIP = KERB_TOP;
const VERGE_SPLIT = .8;
/** Ground between two parallel carriageways MEDIAN_MIN to MEDIAN_MAX wide is a median: each side
 *  keeps its kerb stone and the ground between is the median's own (a hedge is planted there, see
 *  `WorldField.medians`); narrower, it is an island paved from both sides (m). */
const MEDIAN_MIN = 2.5, MEDIAN_MAX = 12;
/** A raised island between carriageways is at least ISLAND_WIDTH across and ISLAND_AREA in all
 *  (m, m²): smaller, it is asphalt. */
const ISLAND_WIDTH = 3, ISLAND_AREA = 40;
/** Carriageway search step out from the kerb, within the band and beyond it (a carriageway is at
 *  least 3 m wide, so the far step never steps over one) (m). */
const PROBE_STEP = .5, PROBE_FAR = 1.5;

/** A raised band beside a kerb, as offsets out from it (m): its back (`to`), a cycle track from the
 *  kerb (`track`, 0 none) and where the paving starts after a grass verge (`verge`, 0 none). */
export interface Band { to: number; track: number; verge: number }

/** A carriageway entering the network: centre line, half width per vertex, class, and per segment
 *  the band on each side (`bands[s * 2]` left, `bands[s * 2 + 1]` right of the line's direction;
 *  left is (dz, -dx) with x east and z south). */
export interface NetworkLine {
  x: ArrayLike<number>; z: ArrayLike<number>; half: ArrayLike<number>;
  kind: RoadKind;
  bands: (Band | null)[];
  /** Arc length of the street (its chain of pieces) at each vertex, the same in every chunk: the
   *  paving's slabs and kerb stones run on in one rhythm across pieces, chunks and bends. Absent,
   *  the kerb's own length from the line's start. */
  at?: ArrayLike<number>;
}

/** What the builder asks of the world. */
export interface NetworkContext {
  /** Height of the rendered ground. */
  ground(x: number, z: number): number;
  /** Ground normal for lighting the band tops. */
  normal(x: number, z: number): [number, number, number];
  /** Where bands stop: how far from (x, z) along (nx, nz) the first wall or shore is, looking up to
   *  `reach` (Infinity when clear). */
  obstacle(x: number, z: number, nx: number, nz: number, reach: number): number;
  /** Geometry at (x, z) belongs to this chunk. */
  owns(x: number, z: number): boolean;
  /** Raised geometry is built here (near the ride); elsewhere the painted ground stands in. */
  raised(x: number, z: number): boolean;
  /** The ridden way covers (x, z), well inside its width: a band there lies flush, so the rider
   *  never meets a kerb (a path along a sidewalk, a kerb crossed onto a path, a corner the route
   *  cuts). */
  ridden?(x: number, z: number): boolean;
  /** Urban land where an uncovered traffic-island boundary needs a kerb. */
  kerbed?(x:number,z:number):boolean;
  /** Ground-level ways that meet a raised band from behind (paths, drives): a ramp brings each up
   *  onto the band where it crosses the band's back. */
  paths?: readonly { x: ArrayLike<number>; z: ArrayLike<number>; half: number }[];
}

/** Where to put vertices: position, normal, linear colour, and the paving coordinates (metres
 *  along the kerb, metres out from it, surface code). */
export interface MeshSink {
  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, r: number, g: number, b: number, e0?: number, e1?: number, e2?: number): number;
  tri(a: number, b: number, c: number): void;
}

/** Surface codes for the paving shader (`sidewalkMaterial`). */
export const Surface = { Slabs: 0, KerbTop: 1, KerbFace: 2, Track: 3, Border: 4, Tactile: 5, Line: 6 } as const;
type Surface = typeof Surface[keyof typeof Surface];

const linear = (c: number) => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
const rgb = (hex: number): [number, number, number] => [linear(((hex >> 16) & 255) / 255), linear(((hex >> 8) & 255) / 255), linear((hex & 255) / 255)];
/** Light grey slabs; a lighter kerb stone with a greyer face and a slightly darker border band;
 *  brick-red cycle track with white lines; ochre tactile strips. */
export const PAVING = { slabs: rgb(0xc4c0b8), kerb: rgb(0xdedbd3), face: rgb(0xb8b5ad), border: rgb(0xafaba3), track: rgb(0xa3544a), line: rgb(0xe8e6e0), tactile: rgb(0xd8b870) } as const;

// ─── graph ───────────────────────────────────────────────────────────

/** A kerb line: points, arc length, outward normals, and the paving coordinate along it (`u`: the
 *  street's arc length at each point). */
interface Kerb { x: Float64Array; z: Float64Array; s: Float64Array; nx: Float64Array; nz: Float64Array; u: Float64Array }
/** Where a straight kerb run ends in a corner: its kerb point and outward normal, and the back of
 *  the band there when the corner sets it (a tight return's inner corner). */
interface Joint { x: number; z: number; nx: number; nz: number; back?: { x: number; z: number } }
interface Edge {
  x: number[]; z: number[]; h: number[]; bands: (Band | null)[]; kind: RoadKind; at: number[];
  /** Node at each end, -1 where the line was cut at the window. */
  node: [number, number];
  kerb: [Kerb, Kerb];
  /** Per side (0 left, 1 right): arc length where the straight kerb starts and ends. */
  trim: [[number, number], [number, number]];
  joint: [[Joint | null, Joint | null], [Joint | null, Joint | null]];
  /** Per side and end: the band ramps down there (a dead end carried on by another carriageway, an unresolved corner). */
  ramp: [[boolean, boolean], [boolean, boolean]];
  /** A complete, retained land island: never reject isolated pieces of its boundary. */
  island?: [boolean,boolean];
}
interface EdgeEnd { edge: number; end: 0 | 1; angle: number }
/** A corner piece round a node: kerb points with outward normals and the band width at each, from
 *  one straight run's joint to the next one's. */
interface Corner {
  x: number[]; z: number[]; nx: number[]; nz: number[];
  a: { edge: number; side: 0 | 1; end: 0 | 1 }; b: { edge: number; side: 0 | 1; end: 0 | 1 };
  /** Rounded return (the band's back cut at `back` when tight), or a join round the outside. */
  fillet: boolean; back?: { x: number; z: number };
}

export interface StreetNetwork {
  edges: Edge[];
  corners: Corner[];
  /** Asphalt bounded by these same kerbs; independent centre-line strokes must
   * not compete with the welded and trimmed network at junctions. */
  surfaces: number[][];
  /** Exposed boundaries of the asphalt union, including open medians. */
  boundaries?:{ring:number[];hole:boolean}[];
  /** Junction sectors, arm mouths and filled pockets, painted into the asphalt. */
  returns: number[][];
  /** Slivers joining a curved arm to a return: all their edges adjoin asphalt. */
  joins?: number[][];
  /** Rejected islands, also included in `returns` for the painted and exact road surfaces. */
  fills?: number[][];
  /** Where kerbs drop: mapped crossings (with a tactile strip), drive mouths (flush, none) and
   *  path mouths: centre on the street's line, unit vector along the street, and for a mouth the
   *  side it opens to (only that side's kerb drops). */
  drops: { x: number; z: number; ux: number; uz: number; drive?: boolean; side?: { x: number; z: number } }[];
}

/** Interpolated point, normal and arc length of a kerb at arc length s. */
function kerbAt(k: Kerb, s: number): { x: number; z: number; nx: number; nz: number; i: number; u: number } {
  const n = k.s.length;
  let i = 1;
  while (i < n - 1 && k.s[i] < s) i++;
  const t = Math.max(0, Math.min(1, (s - k.s[i - 1]) / Math.max(1e-9, k.s[i] - k.s[i - 1])));
  // The normal of the segment (not the vertex mitre) so a joint matches its straight run.
  const dx = k.x[i] - k.x[i - 1], dz = k.z[i] - k.z[i - 1], l = Math.hypot(dx, dz) || 1;
  const flip = k.nx[i] * dz - k.nz[i] * dx >= 0 ? 1 : -1;
  return { x: k.x[i - 1] + dx * t, z: k.z[i - 1] + dz * t, nx: dz / l * flip, nz: -dx / l * flip, i, u: k.u[i - 1] + (k.u[i] - k.u[i - 1]) * t };
}

/** Offset polyline of a centre line on one side (0 left, 1 right), with mitred joins, and the unit
 *  normal pointing away from the carriageway at each vertex. */
function offsetKerb(x: number[], z: number[], h: number[], side: 0 | 1, at?: readonly number[]): Kerb {
  const n = x.length, sign = side === 0 ? 1 : -1, out: Kerb = { x: new Float64Array(n), z: new Float64Array(n), s: new Float64Array(n), nx: new Float64Array(n), nz: new Float64Array(n), u: new Float64Array(n) };
  const closed=n>3&&Math.hypot(x[0]-x[n-1],z[0]-z[n-1])<.01;
  for (let i = 0; i < n; i++) {
    const a = i===0&&closed?n-2:Math.max(0, i - 1), b = i===n-1&&closed?1:Math.min(n - 1, i + 1);
    let dx0 = x[i] - x[a], dz0 = z[i] - z[a], dx1 = x[b] - x[i], dz1 = z[b] - z[i];
    const l0 = Math.hypot(dx0, dz0), l1 = Math.hypot(dx1, dz1);
    if (l0 < 1e-9) { dx0 = dx1; dz0 = dz1; } else { dx0 /= l0; dz0 /= l0; }
    if (l1 < 1e-9) { dx1 = dx0; dz1 = dz0; } else { dx1 /= l1; dz1 /= l1; }
    // Left of the direction (x east, z south): (dz, -dx).
    let lx = dz0 + dz1, lz = -(dx0 + dx1);
    const ll = Math.hypot(lx, lz) || 1; lx /= ll; lz /= ll;
    const mitre = Math.min(2, 1 / Math.max(.5, lx * dz1 - lz * dx1));
    out.x[i] = x[i] + lx * h[i] * mitre * sign; out.z[i] = z[i] + lz * h[i] * mitre * sign;
    out.nx[i] = lx * sign; out.nz[i] = lz * sign;
  }
  // The inner offset of a tight turnaround folds back across itself. Collapse that
  // loop at its actual crossing before junction trimming or sidewalk bands use it.
  for(let i=0;i+1<n;i++)for(let j=Math.min(n-2,i+48);j>=i+2;j--){
    const hit=crossing(out.x[i],out.z[i],out.x[i+1],out.z[i+1],out.x[j],out.z[j],out.x[j+1],out.z[j+1]);
    if(!hit||hit[0]<=1e-6||hit[0]>=1-1e-6||hit[1]<=1e-6||hit[1]>=1-1e-6)continue;
    const px=out.x[i]+(out.x[i+1]-out.x[i])*hit[0],pz=out.z[i]+(out.z[i+1]-out.z[i])*hit[0];
    for(let k=i+1;k<=j;k++){out.x[k]=px;out.z[k]=pz;}
    i=j-1;break;
  }
  for(let i=1;i<n;i++)out.s[i]=out.s[i-1]+Math.hypot(out.x[i]-out.x[i-1],out.z[i]-out.z[i-1]);
  const street = !!at && at.length === n && at.every(v => Number.isFinite(v));
  for (let i = 0; i < n; i++) out.u[i] = street ? at![i] : out.s[i];
  return out;
}

/** Segment intersection parameters (t along a, u along b), or null. */
function crossing(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number): [number, number] | null {
  const rx = bx - ax, rz = bz - az, sx = dx - cx, sz = dz - cz, den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((cx - ax) * sz - (cz - az) * sx) / den, u = ((cx - ax) * rz - (cz - az) * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [t, u] : null;
}

/** The same kerb-bounded quadrilateral used by the asphalt surface. */
function streetQuad(e:Edge,i:number):number[]{
  const [a,b]=e.kerb;return [a.x[i-1],a.z[i-1],a.x[i],a.z[i],b.x[i],b.z[i],b.x[i-1],b.z[i-1]];
}
function insideStreetQuad(poly:readonly number[],x:number,z:number,margin=0):boolean{
  let inside=false;
  for(let i=0,j=poly.length-2;i<poly.length;j=i,i+=2){
    const ax=poly[j],az=poly[j+1],dx=poly[i]-ax,dz=poly[i+1]-az;
    if((poly[i+1]>z)!==(az>z)&&x<dx*(z-az)/dz+ax)inside=!inside;
    if(margin>0&&i%4===2){const t=Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/(dx*dx+dz*dz||1)));if(Math.hypot(x-ax-dx*t,z-az-dz*t)<margin)return false;}
  }
  return inside;
}

/**
 * The network over a window: lines cut to it, joined at shared ends and at T-junctions (an end
 * just outside another carriageway's kerb, heading into it, splits that one), each node's corners
 * resolved. Lines must reach well past the area whose geometry is wanted (corners look ~30 m along
 * their kerbs).
 */
export function buildNetwork(lines: readonly NetworkLine[], window: { minX: number; minZ: number; maxX: number; maxZ: number }): StreetNetwork {
  const inWindow = (x: number, z: number) => x >= window.minX && x <= window.maxX && z >= window.minZ && z <= window.maxZ;
  // Lines cut to the window (whole segments, so neighbouring chunks see the same vertices).
  type Piece = { x: number[]; z: number[]; h: number[]; at: number[]; bands: (Band | null)[]; kind: RoadKind; open: [boolean, boolean] };
  const pieces: Piece[] = [];
  for (const line of lines) {
    const n = line.x.length;
    let run: Piece | null = null;
    for (let s = 1; s < n; s++) {
      const ax = line.x[s - 1], az = line.z[s - 1], bx = line.x[s], bz = line.z[s];
      const hit = inWindow(ax, az) || inWindow(bx, bz) || crossesBox(ax, az, bx, bz, window);
      if (!hit) { if (run) { run.open[1] = true; pieces.push(run); run = null; } continue; }
      if (!run) run = { x: [ax], z: [az], h: [line.half[s - 1]], at: [line.at?.[s - 1] ?? NaN], bands: [], kind: line.kind, open: [s > 1, false] };
      run.x.push(bx); run.z.push(bz); run.h.push(line.half[s]); run.at.push(line.at?.[s] ?? NaN); run.bands.push(line.bands[(s - 1) * 2], line.bands[(s - 1) * 2 + 1]);
    }
    if (run) pieces.push(run);
  }
  // Ends within END_CLUSTER of each other meet at their mean (ways mapped to nodes a few metres
  // apart at the same junction), and join a T together.
  const partners = new Map<string, { p: number; i: number }[]>();
  {
    const ends: { p: number; i: number }[] = [];
    pieces.forEach((piece, p) => { if (!piece.open[0]) ends.push({ p, i: 0 }); if (!piece.open[1]) ends.push({ p, i: piece.x.length - 1 }); });
    const parent = ends.map((_, k) => k), find = (k: number): number => parent[k] === k ? k : (parent[k] = find(parent[k]));
    const cellOf = (k: number) => `${Math.floor(pieces[ends[k].p].x[ends[k].i] / END_CLUSTER)},${Math.floor(pieces[ends[k].p].z[ends[k].i] / END_CLUSTER)}`, cells = new Map<string, number[]>();
    ends.forEach((_, k) => { const key = cellOf(k); (cells.get(key) ?? (cells.set(key, []), cells.get(key)!)).push(k); });
    ends.forEach((e, k) => {
      const x = pieces[e.p].x[e.i], z = pieces[e.p].z[e.i], gx = Math.floor(x / END_CLUSTER), gz = Math.floor(z / END_CLUSTER);
      for (let i = gx - 1; i <= gx + 1; i++) for (let j = gz - 1; j <= gz + 1; j++) for (const o of cells.get(`${i},${j}`) ?? []) {
        if (o <= k || (ends[o].p === e.p && pieces[e.p].x.length <= 2)) continue;
        if (Math.hypot(pieces[ends[o].p].x[ends[o].i] - x, pieces[ends[o].p].z[ends[o].i] - z) <= END_CLUSTER) parent[find(o)] = find(k);
      }
    });
    const groups = new Map<number, number[]>();
    ends.forEach((_, k) => { const r = find(k); (groups.get(r) ?? (groups.set(r, []), groups.get(r)!)).push(k); });
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      let mx = 0, mz = 0;
      for (const k of group) { mx += pieces[ends[k].p].x[ends[k].i]; mz += pieces[ends[k].p].z[ends[k].i]; }
      mx /= group.length; mz /= group.length;
      const members = group.map(k => ends[k]);
      for (const m of members) { pieces[m.p].x[m.i] = mx; pieces[m.p].z[m.i] = mz; partners.set(`${m.p}:${m.i}`, members); }
    }
  }
  const joined = new Set<string>();
  // Segments of every piece on a grid, for the T-join search.
  const T_CELL = 16, tGrid = new Map<number, number[]>(), tKey = (i: number, j: number) => (i + 32768) * 65536 + j + 32768;
  pieces.forEach((b, q) => {
    for (let s = 1; s < b.x.length; s++) {
      const pad = Math.max(b.h[s - 1], b.h[s]) + T_JOIN;
      for (let i = Math.floor((Math.min(b.x[s - 1], b.x[s]) - pad) / T_CELL); i <= Math.floor((Math.max(b.x[s - 1], b.x[s]) + pad) / T_CELL); i++)
        for (let j = Math.floor((Math.min(b.z[s - 1], b.z[s]) - pad) / T_CELL); j <= Math.floor((Math.max(b.z[s - 1], b.z[s]) + pad) / T_CELL); j++) {
          const k = tKey(i, j); let list = tGrid.get(k); if (!list) tGrid.set(k, list = []); list.push(q * 65536 + s);
        }
    }
  });
  // T-junctions: an end within T_JOIN outside another piece's kerb, off that piece's own ends,
  // splits it at the foot of the perpendicular and moves onto it.
  const splits = new Map<number, { s: number; t: number; x: number; z: number }[]>();
  for (let p = 0; p < pieces.length; p++) for (const end of [0, 1] as const) {
    const a = pieces[p];
    if (a.open[end] || joined.has(`${p}:${end ? a.x.length - 1 : 0}`)) continue;
    const i = end ? a.x.length - 1 : 0, j = end ? a.x.length - 2 : 1, ex = a.x[i], ez = a.z[i];
    const group = partners.get(`${p}:${i}`) ?? [{ p, i }];
    const hx = ex - a.x[j], hz = ez - a.z[j], hl = Math.hypot(hx, hz) || 1;
    let best: { q: number; s: number; t: number; x: number; z: number; d: number } | null = null;
    for (const code of tGrid.get(tKey(Math.floor(ex / T_CELL), Math.floor(ez / T_CELL))) ?? []) {
      const q = Math.floor(code / 65536), s = code % 65536;
      if (q === p || group.some(m => m.p === q)) continue;
      const b = pieces[q];
      {
        const ax = b.x[s - 1], az = b.z[s - 1], dx = b.x[s] - ax, dz = b.z[s] - az, l2 = dx * dx + dz * dz;
        if (l2 < 1e-9) continue;
        const t = ((ex - ax) * dx + (ez - az) * dz) / l2;
        if (t < 0 || t > 1) continue;
        const fx = ax + dx * t, fz = az + dz * t, d = Math.hypot(fx - ex, fz - ez), half = b.h[s - 1] + (b.h[s] - b.h[s - 1]) * t;
        if (d > half + T_JOIN || (best && d >= best.d)) continue;
        // Heading into it (or already on it), not running alongside.
        if (d > .5 && ((fx - ex) * hx + (fz - ez) * hz) / (d * hl) < .5) continue;
        if (Math.abs(((dx * hx + dz * hz) / (Math.sqrt(l2) * hl))) > .9) continue;
        // At that piece's own end it is a plain meeting of ends, welded below.
        const along = t * Math.sqrt(l2);
        if ((s === 1 && along < WELD && !b.open[0]) || (s === b.x.length - 1 && Math.sqrt(l2) - along < WELD && !b.open[1])) continue;
        best = { q, s, t, x: fx, z: fz, d };
      }
    }
    if (!best) continue;
    for (const m of group) { pieces[m.p].x[m.i] = best.x; pieces[m.p].z[m.i] = best.z; joined.add(`${m.p}:${m.i}`); }
    let list = splits.get(best.q);
    if (!list) splits.set(best.q, list = []);
    list.push({ s: best.s, t: best.t, x: best.x, z: best.z });
  }
  // Cut the split pieces.
  const cut: Piece[] = [];
  pieces.forEach((piece, p) => {
    const list = splits.get(p);
    if (!list) { cut.push(piece); return; }
    list.sort((a, b) => a.s - b.s || a.t - b.t);
    let start = 0, from: { x: number; z: number; h: number; at: number } | null = null, openStart = piece.open[0];
    const emit = (endS: number, to: { x: number; z: number; h: number; at: number } | null, openEnd: boolean) => {
      const x: number[] = [], z: number[] = [], h: number[] = [], at: number[] = [], bands: (Band | null)[] = [];
      if (from) { x.push(from.x); z.push(from.z); h.push(from.h); at.push(from.at); }
      for (let v = start; v < endS; v++) {
        if (!from || v > start || Math.hypot(piece.x[v] - from.x, piece.z[v] - from.z) > 1e-6) { x.push(piece.x[v]); z.push(piece.z[v]); h.push(piece.h[v]); at.push(piece.at[v]); }
      }
      if (to) { x.push(to.x); z.push(to.z); h.push(to.h); at.push(to.at); }
      // Band of each resulting segment: the segment of the source it lies on.
      for (let k = 1; k < x.length; k++) {
        const mx = (x[k - 1] + x[k]) / 2, mz = (z[k - 1] + z[k]) / 2;
        let bestS = 1, bestD = Infinity;
        for (let s = Math.max(1, start - 1); s < Math.min(piece.x.length, endS + 2); s++) {
          const ax = piece.x[s - 1], az = piece.z[s - 1], dx = piece.x[s] - ax, dz = piece.z[s] - az, l2 = dx * dx + dz * dz || 1;
          const t = Math.max(0, Math.min(1, ((mx - ax) * dx + (mz - az) * dz) / l2)), d = Math.hypot(ax + dx * t - mx, az + dz * t - mz);
          if (d < bestD) { bestD = d; bestS = s; }
        }
        bands.push(piece.bands[(bestS - 1) * 2], piece.bands[(bestS - 1) * 2 + 1]);
      }
      if (x.length >= 2) cut.push({ x, z, h, at, bands, kind: piece.kind, open: [openStart, openEnd] });
    };
    for (const sp of list) {
      const h = piece.h[sp.s - 1] + (piece.h[sp.s] - piece.h[sp.s - 1]) * sp.t, at = piece.at[sp.s - 1] + (piece.at[sp.s] - piece.at[sp.s - 1]) * sp.t, to = { x: sp.x, z: sp.z, h, at };
      emit(sp.s, to, false);
      start = sp.s; from = to; openStart = false;
      // Vertices before the split on this segment are behind it now.
    }
    emit(piece.x.length, null, piece.open[1]);
  });
  // T projections can introduce several nodes inside the same junction after
  // the first weld. Contract those short internal links before building kerbs.
  // Otherwise a four-way crossing becomes a tiny triangular road network.
  {
    const ends:{p:Piece;i:number}[]=[],cells=new Map<string,number[]>();
    for(const p of cut)for(const end of [0,1] as const)if(!p.open[end])ends.push({p,i:end?p.x.length-1:0});
    const parent=ends.map((_,i)=>i),find=(i:number):number=>parent[i]===i?i:(parent[i]=find(parent[i]));
    ends.forEach(({p,i},id)=>{
      const x=p.x[i],z=p.z[i],cx=Math.floor(x/END_CLUSTER),cz=Math.floor(z/END_CLUSTER);
      for(let a=cx-1;a<=cx+1;a++)for(let b=cz-1;b<=cz+1;b++)for(const other of cells.get(`${a},${b}`)??[]){const q=ends[other];if(Math.hypot(q.p.x[q.i]-x,q.p.z[q.i]-z)<=END_CLUSTER)parent[find(id)]=find(other);}
      const key=`${cx},${cz}`,list=cells.get(key)??[];list.push(id);cells.set(key,list);
    });
    const groups=new Map<number,typeof ends>();
    ends.forEach((e,i)=>{const id=find(i),list=groups.get(id)??[];list.push(e);groups.set(id,list);});
    for(const group of groups.values()){
      const unique=new Map(group.map(e=>[`${e.p.x[e.i]},${e.p.z[e.i]}`,e]));
      if(unique.size<2)continue;
      let x=0,z=0;for(const e of unique.values()){x+=e.p.x[e.i];z+=e.p.z[e.i];}x/=unique.size;z/=unique.size;
      for(const e of group){e.p.x[e.i]=x;e.p.z[e.i]=z;}
    }
    for(let i=cut.length-1;i>=0;i--){const p=cut[i];if(Math.hypot(p.x.at(-1)!-p.x[0],p.z.at(-1)!-p.z[0])<.01&&p.x.every((x,k)=>Math.hypot(x-p.x[0],p.z[k]-p.z[0])<END_CLUSTER))cut.splice(i,1);}
  }
  // Matching can leave two short representations of the same street between
  // the same junctions. An entirely enclosed carriageway has no separate kerbs;
  // treating it as another arm made tiny loops and gaps in the outer boundary.
  const duplicates=new Map<string,Piece[]>(),redundant=new Set<Piece>();
  for(const p of cut){
    const a=`${p.x[0].toFixed(3)},${p.z[0].toFixed(3)}`,b=`${p.x.at(-1)!.toFixed(3)},${p.z.at(-1)!.toFixed(3)}`;
    if(a===b||p.open.some(Boolean))continue;
    const key=a<b?`${a}:${b}`:`${b}:${a}`,list=duplicates.get(key)??[];list.push(p);duplicates.set(key,list);
  }
  const nearest=(p:Piece,x:number,z:number)=>{
    let d=Infinity,h=0,segment=0;
    for(let i=1;i<p.x.length;i++){
      const dx=p.x[i]-p.x[i-1],dz=p.z[i]-p.z[i-1],t=Math.max(0,Math.min(1,((x-p.x[i-1])*dx+(z-p.z[i-1])*dz)/(dx*dx+dz*dz||1))),distance=Math.hypot(x-p.x[i-1]-dx*t,z-p.z[i-1]-dz*t);
      if(distance<d){d=distance;h=p.h[i-1]+(p.h[i]-p.h[i-1])*t;segment=i-1;}
    }
    return {d,h,segment};
  };
  for(const list of duplicates.values()){
    list.sort((a,b)=>Math.max(...b.h)-Math.max(...a.h));
    for(let i=0;i<list.length;i++)for(let j=i+1;j<list.length;j++){
      const a=list[i],b=list[j];if(redundant.has(a)||redundant.has(b))continue;
      if(!b.x.every((x,k)=>{const q=nearest(a,x,b.z[k]);return q.d+b.h[k]<=q.h+.05;}))continue;
      const reverse=Math.hypot(a.x[0]-b.x[0],a.z[0]-b.z[0])>.1;
      for(let k=1;k<a.x.length;k++)for(const side of [0,1]){
        const q=nearest(b,(a.x[k-1]+a.x[k])/2,(a.z[k-1]+a.z[k])/2),other=b.bands[q.segment*2+(reverse?1-side:side)];
        if(!other)continue;
        const shift=(a.h[k-1]+a.h[k])/2-q.h,to=Math.max(0,other.to-shift),own=a.bands[(k-1)*2+side];
        if(to>(own?.to??0))a.bands[(k-1)*2+side]={to,track:Math.max(own?.track??0,other.track-shift),verge:Math.max(0,other.verge-shift)};
      }
      redundant.add(b);
    }
  }
  for(let i=cut.length-1;i>=0;i--)if(redundant.has(cut[i]))cut.splice(i,1);
  // Layout/ride boundaries split a continuous street into short pieces. Resolve corners on the
  // whole run: a 3 m metadata piece must not limit a junction's kerb search to 1.5 m.
  const ends = new Map<string, { p: number; end: 0 | 1 }[]>();
  cut.forEach((p, id) => {
    for (const end of [0, 1] as const) {
      if (p.open[end]) continue;
      const i = end ? p.x.length - 1 : 0, key = `${p.x[i].toFixed(3)},${p.z[i].toFixed(3)}`;
      const list = ends.get(key) ?? []; list.push({ p: id, end }); ends.set(key, list);
    }
  });
  const links = cut.map(() => [null, null] as ({ p: number; end: 0 | 1 } | null)[]);
  for (const list of ends.values()) {
    if (list.length !== 2) continue;
    const [a, b] = list, A = cut[a.p], B = cut[b.p];
    if (a.p === b.p || A.kind !== B.kind) continue;
    const dir = (p: Piece, end: 0 | 1) => {
      const i = end ? p.x.length - 1 : 0, j = end ? i - 1 : 1;
      const x = p.x[j] - p.x[i], z = p.z[j] - p.z[i], l = Math.hypot(x, z) || 1;
      return [x / l, z / l];
    };
    const da = dir(A, a.end), db = dir(B, b.end);
    if (da[0] * db[0] + da[1] * db[1] > -.85) continue;
    links[a.p][a.end] = b; links[b.p][b.end] = a;
  }
  const joinedPieces: Piece[] = [], used = new Set<number>();
  cut.forEach((seed, id) => {
    if (used.has(id)) return;
    const chain = [{ p: id, reverse: false }]; used.add(id);
    for (const side of [0, 1] as const) for (;;) {
      const at = chain[side ? chain.length - 1 : 0], end = (at.reverse ? 1 - side : side) as 0 | 1, next = links[at.p][end];
      if (!next || used.has(next.p)) break;
      used.add(next.p);
      const q = { p: next.p, reverse: side ? next.end === 1 : next.end === 0 };
      if (side) chain.push(q); else chain.unshift(q);
    }
    if (chain.length === 1) { joinedPieces.push(seed); return; }
    const p: Piece = { x: [], z: [], h: [], at: [], bands: [], kind: seed.kind, open: [false, false] };
    chain.forEach((q, k) => {
      const a = cut[q.p], n = a.x.length;
      for (let j = k ? 1 : 0; j < n; j++) {
        const i = q.reverse ? n - 1 - j : j;
        p.x.push(a.x[i]); p.z.push(a.z[i]); p.h.push(a.h[i]); p.at.push(a.at[i]);
      }
      for (let j = 0; j < n - 1; j++) {
        const i = q.reverse ? n - 2 - j : j;
        p.bands.push(a.bands[i * 2 + (q.reverse ? 1 : 0)], a.bands[i * 2 + (q.reverse ? 0 : 1)]);
      }
      if (!k) p.open[0] = a.open[q.reverse ? 1 : 0];
      if (k === chain.length - 1) p.open[1] = a.open[q.reverse ? 0 : 1];
    });
    joinedPieces.push(p);
  });
  // Nodes: welded ends.
  const nodes: { x: number; z: number; ends: EdgeEnd[] }[] = [], grid = new Map<string, number[]>();
  const nodeAt = (x: number, z: number) => {
    const gx = Math.floor(x / WELD), gz = Math.floor(z / WELD);
    for (let i = gx - 1; i <= gx + 1; i++) for (let j = gz - 1; j <= gz + 1; j++) for (const id of grid.get(`${i},${j}`) ?? []) if (Math.hypot(nodes[id].x - x, nodes[id].z - z) <= WELD) return id;
    const id = nodes.length; nodes.push({ x, z, ends: [] });
    const key = `${gx},${gz}`; (grid.get(key) ?? (grid.set(key, []), grid.get(key)!)).push(id);
    return id;
  };
  const edges: Edge[] = [];
  for (const piece of joinedPieces) {
    // Drop repeated points; a piece shorter than a metre is noise.
    const x: number[] = [], z: number[] = [], h: number[] = [], at: number[] = [], bands: (Band | null)[] = [];
    for (let i = 0; i < piece.x.length; i++) {
      if (i && Math.hypot(piece.x[i] - x[x.length - 1], piece.z[i] - z[z.length - 1]) < .05) { if (i === piece.x.length - 1) { x[x.length - 1] = piece.x[i]; z[z.length - 1] = piece.z[i]; at[at.length - 1] = piece.at[i]; } continue; }
      if (i) bands.push(piece.bands[(i - 1) * 2], piece.bands[(i - 1) * 2 + 1]);
      x.push(piece.x[i]); z.push(piece.z[i]); h.push(piece.h[i]); at.push(piece.at[i]);
    }
    // Welding a junction can leave a sub-metre last chord pointing sideways.
    // It must not determine a several-metre kerb offset or an outside return.
    for(const end of [0,1] as const)while(x.length>2){
      const i=end?x.length-2:1,j=end?x.length-1:0;
      if(Math.hypot(x[i]-x[j],z[i]-z[j])>=WELD)break;
      x.splice(i,1);z.splice(i,1);h.splice(i,1);at.splice(i,1);bands.splice((end?i-1:0)*2,2);
    }
    let length = 0;
    for (let i = 1; i < x.length; i++) length += Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]);
    if (x.length < 2 || length < 1) continue;
    steadyBands(x, z, bands);
    const id = edges.length, node: [number, number] = [piece.open[0] ? -1 : nodeAt(x[0], z[0]), piece.open[1] ? -1 : nodeAt(x[x.length - 1], z[z.length - 1])];
    edges.push({ x, z, h, at, bands, kind: piece.kind, node, kerb: [offsetKerb(x, z, h, 0, at), offsetKerb(x, z, h, 1, at)], trim: [[0, Infinity], [0, Infinity]], joint: [[null, null], [null, null]], ramp: [[false, false], [false, false]] });
    for (const end of [0, 1] as const) {
      if (node[end] < 0) continue;
      // Direction leaving the node, from a point a few metres along (tiny first segments are noise).
      const ox = end ? x[x.length - 1] : x[0], oz = end ? z[z.length - 1] : z[0];
      let px = ox, pz = oz;
      for (let k = 1; k < x.length; k++) { const i = end ? x.length - 1 - k : k; px = x[i]; pz = z[i]; if (Math.hypot(px - ox, pz - oz) >= 3) break; }
      nodes[node[end]].ends.push({ edge: id, end, angle: Math.atan2(pz - oz, px - ox) });
    }
  }
  for (const e of edges) for (const side of [0, 1] as const) e.trim[side][1] = e.kerb[side].s[e.kerb[side].s.length - 1];
  const corners: Corner[] = [], returns: number[][] = [], joins: number[][] = [];
  for (const node of nodes) {
    node.ends.sort((a, b) => a.angle - b.angle);
    const m = node.ends.length;
    for (let k = 0; k < m; k++) {
      const a = node.ends[k], b = node.ends[(k + 1) % m];
      // Clockwise from `a` (angles grow clockwise with z south): its outgoing right, then `b`'s outgoing left.
      let sweep = b.angle - a.angle;
      if (m === 1) sweep = 2 * Math.PI; else if (sweep <= 0) sweep += 2 * Math.PI;
      resolveCorner(edges, node, a, b, sweep, corners, returns);
    }
  }
  const surfaces:number[][]=[];
  for(const e of edges)for(let from=0;from<e.x.length-1;){
    let to=from+1,length=0;
    while(to<e.x.length-1){length+=Math.hypot(e.x[to]-e.x[to-1],e.z[to]-e.z[to-1]);if(length>=12&&to>from+1)break;to++;}
    const poly:number[]=[];
    for(const side of [0,1] as const){
      const k=e.kerb[side],[lo,hi]=e.trim[side];
      for(let j=from;j<=to;j++){
        const i=side?to+from-j:j;
        const p=hi<=lo?{x:k.x[i],z:k.z[i]}:k.s[i]<=lo?(e.joint[side][0]??kerbAt(k,lo)):k.s[i]>=hi?(e.joint[side][1]??kerbAt(k,hi)):{x:k.x[i],z:k.z[i]};
        poly.push(p.x,p.z);
      }
    }
    surfaces.push(poly);
    // One segment of overlap hides the artificial cross-section edges. Bounded
    // strips also avoid hundreds of skinny triangles in a long road's lookup cell.
    if(to===e.x.length-1)break;from=to-1;
  }
  // Each trimmed arm ends at a cross-section, not at the junction's centre.
  // Its mouth and the neighbouring corner sectors together cover the node.
  for(const e of edges)for(const end of [0,1] as const){
    if(e.node[end]<0)continue;
    const poly=[e.x[end?e.x.length-1:0],e.z[end?e.z.length-1:0]];
    for(const side of [0,1] as const){
      const k=e.kerb[side],[lo,hi]=e.trim[side],s=hi<=lo?(end?k.s.at(-1)!:0):(end?hi:lo),p=hi<=lo?kerbAt(k,s):(e.joint[side][end]??kerbAt(k,s));
      poly.push(p.x,p.z);
    }
    returns.push(poly);joins.push(poly);
  }
  const net:StreetNetwork={ edges, corners, surfaces, returns, joins, fills: [], drops: [] };
  removeSmallIslands(net);
  fillFootprintHoles(net);
  return net;
}

/** Each side of an edge: short gaps between sidewalk stretches paved on, then isolated short
 *  stretches left out (BAND_GAP_FILL, BAND_RUN_MIN). Gaps at the edge's ends stay (a junction,
 *  a bridge's approach). */
export function steadyBands(x: ArrayLike<number>, z: ArrayLike<number>, bands: (Band | null)[]) {
  const n = x.length - 1, len = Array.from({ length: n }, (_, i) => Math.hypot(x[i + 1] - x[i], z[i + 1] - z[i]));
  for (const side of [0, 1]) {
    const runs = () => {
      const out: { from: number; to: number; on: boolean; length: number }[] = [];
      for (let i = 0; i < n; i++) { const on = !!bands[i * 2 + side], last = out.at(-1); if (last && last.on === on) { last.to = i; last.length += len[i]; } else out.push({ from: i, to: i, on, length: len[i] }); }
      return out;
    };
    for (const g of runs().slice(1, -1)) {
      if (g.on || g.length >= BAND_GAP_FILL) continue;
      const before = bands[(g.from - 1) * 2 + side], after = bands[(g.to + 1) * 2 + side];
      for (let i = g.from; i <= g.to; i++) bands[i * 2 + side] = i - g.from < g.to - i ? before : after;
    }
    for (const r of runs().slice(1, -1)) if (r.on && r.length < BAND_RUN_MIN) for (let i = r.from; i <= r.to; i++) bands[i * 2 + side] = null;
    // Along a stretch of sidewalk its offset from the kerb and its width ease over BAND_EASE either
    // way: a mapped sidewalk's distance from the kerb, sampled per segment, stepped sideways.
    const mid: number[] = []; for (let i = 0, a = 0; i < n; a += len[i], i++) mid.push(a + len[i] / 2);
    const paved = (i: number) => { const b = bands[i * 2 + side]; return !!b && b.to > KERB_STRIP + .05; };
    const eased: (Band | null)[] = [];
    for (let i = 0; i < n; i++) {
      const b = bands[i * 2 + side];
      if (!b || !paved(i)) { eased.push(b); continue; }
      let w = 0, verge = 0, to = 0;
      for (let j = i; j >= 0 && paved(j) && mid[i] - mid[j] <= BAND_EASE; j--) { const q = bands[j * 2 + side]!; w += len[j]; verge += q.verge * len[j]; to += q.to * len[j]; }
      for (let j = i + 1; j < n && paved(j) && mid[j] - mid[i] <= BAND_EASE; j++) { const q = bands[j * 2 + side]!; w += len[j]; verge += q.verge * len[j]; to += q.to * len[j]; }
      eased.push(Math.abs(verge / w - b.verge) < 1e-3 && Math.abs(to / w - b.to) < 1e-3 ? b : { ...b, verge: Math.min(verge / w, to / w - BAND_MIN_KEEP), to: to / w });
    }
    for (let i = 0; i < n; i++) bands[i * 2 + side] = eased[i];
  }
}

/** Grids (m) the asphalt union snaps to, finest first. */
const UNION_GRIDS=[1e-4,1e-3];

/** Union of flat rings ([x0,z0,x1,z1,...]). polygon-clipping's sweep line fails ("Unable to find
 * segment ... in SweepLine tree") on points a hair apart, as neighbouring kerbs and trimmed arms
 * leave them where junction pieces meet; one failure took the whole terrain chunk with it, and a
 * route with three such chunks never loaded. Snapped to a 0.1 mm grid those points coincide
 * exactly (the same world point snaps the same in every chunk); a coarser grid is the fallback,
 * and null means no union could be made. */
export function robustUnion(rings:readonly (readonly number[])[]):MultiPolygon|null{
  for(const grid of UNION_GRIDS){
    const polygons:Polygon[]=[];
    for(const p of rings){
      const ring:Pair[]=[];
      for(let i=0;i<p.length;i+=2){
        const x=Math.round(p[i]/grid)*grid,z=Math.round(p[i+1]/grid)*grid,last=ring.at(-1);
        if(!last||last[0]!==x||last[1]!==z)ring.push([x,z]);
      }
      if(ring.length>1&&ring[0][0]===ring.at(-1)![0]&&ring[0][1]===ring.at(-1)![1])ring.pop();
      if(ring.length<3)continue;
      let area=0;for(let i=0,j=ring.length-1;i<ring.length;j=i++)area+=ring[j][0]*ring[i][1]-ring[i][0]*ring[j][1];
      if(Math.abs(area)>1e-6)polygons.push([ring]);
    }
    if(!polygons.length)return [];
    try{return union(polygons);}catch{/* try the coarser grid */}
  }
  return null;
}

/** Intersecting junctions can enclose a pocket without forming a cycle in the
 * source graph. Judge holes in the actual asphalt union, not individual arms. */
function fillFootprintHoles(net:StreetNetwork){
  // Without a union this chunk keeps its streets and only goes without the pocket fills.
  const merged=robustUnion([...net.surfaces,...net.returns]);
  if(!merged)return;
  for(const polygon of merged){
    (net.boundaries??=[]).push({ring:polygon[0].flat(),hole:false});
    for(const ring of polygon.slice(1)){
    let area=0,length=0;
    for(let i=1;i<ring.length;i++){const a=ring[i-1],b=ring[i];area+=a[0]*b[1]-b[0]*a[1];length+=Math.hypot(b[0]-a[0],b[1]-a[1]);}
    area=Math.abs(area)/2;
    if(area>=ISLAND_AREA&&2*area/Math.max(1,length)>=ISLAND_WIDTH/2){net.boundaries.push({ring:ring.flat(),hole:true});continue;}
    const p=ring.flat();net.returns.push(p);net.fills!.push(p);
    }
  }
}

/** Judge a closed island as one area. Per-arm width probes alone leave little
 * grass holes and isolated kerbs where three short junction arms meet. */
function removeSmallIslands(net:StreetNetwork){
  const key=(edge:number,side:number)=>edge*2+side,ends=new Map<number,{c:Corner;forward:boolean}>(),seen=new Set<number>();
  for(const c of net.corners){ends.set(key(c.a.edge,c.a.side)*2+c.a.end,{c,forward:true});ends.set(key(c.b.edge,c.b.side)*2+c.b.end,{c,forward:false});}
  for(let edge=0;edge<net.edges.length;edge++)for(const side of [0,1] as const){
    const seed=key(edge,side);if(seen.has(seed))continue;
    const ring:number[]=[],runs:number[]=[];let id=seed,from:0|1=0,closed=false;
    const push=(x:number,z:number)=>{if(!ring.length||Math.hypot(x-ring[ring.length-2],z-ring[ring.length-1])>1e-5)ring.push(x,z);};
    for(let steps=0;steps<net.edges.length*2;steps++){
      if(runs.includes(id)){closed=id===seed&&from===0;break;}
      runs.push(id);seen.add(id);
      const e=net.edges[id>>1],s=(id%2) as 0|1,k=e.kerb[s],[lo,hi]=e.trim[s],to=(1-from) as 0|1;
      if(hi<lo)break;
      const a=kerbAt(k,from?hi:lo),b=kerbAt(k,from?lo:hi);push(a.x,a.z);
      for(let j=0;j<k.x.length;j++){const i=from?k.x.length-1-j:j;if(k.s[i]>lo&&k.s[i]<hi)push(k.x[i],k.z[i]);}
      push(b.x,b.z);
      const join=ends.get(id*2+to);if(!join)break;
      const {c,forward}=join;
      for(let j=0;j<c.x.length;j++){const i=forward?j:c.x.length-1-j;push(c.x[i],c.z[i]);}
      const next=forward?c.b:c.a;id=key(next.edge,next.side);from=next.end;
    }
    if(!closed||ring.length<6)continue;
    let area=0,perimeter=0;
    for(let i=0,j=ring.length-2;i<ring.length;j=i,i+=2){area+=ring[j]*ring[i+1]-ring[i]*ring[j+1];perimeter+=Math.hypot(ring[i]-ring[j],ring[i+1]-ring[j+1]);}
    const k=net.edges[edge].kerb[side],a=kerbAt(k,net.edges[edge].trim[side][0]),b=kerbAt(k,Math.min(net.edges[edge].trim[side][1],net.edges[edge].trim[side][0]+.1));
    // Only land enclosed by kerbs, not the enclosing outline of a carriageway.
    if(area*((a.z-b.z)*a.nx+(b.x-a.x)*a.nz)<=0)continue;
    area=Math.abs(area)/2;
    if(area>=ISLAND_AREA&&2*area/Math.max(1,perimeter)>=ISLAND_WIDTH/2){
      for(const run of runs){const e=net.edges[run>>1];(e.island??=[false,false])[run%2]=true;}
      continue;
    }
    net.returns.push(ring);net.fills!.push(ring);
    for(const run of runs)net.edges[run>>1].trim[run%2]=[0,0];
  }
}

function crossesBox(ax: number, az: number, bx: number, bz: number, b: { minX: number; minZ: number; maxX: number; maxZ: number }) {
  return !(Math.max(ax, bx) < b.minX || Math.min(ax, bx) > b.maxX || Math.max(az, bz) < b.minZ || Math.min(az, bz) > b.maxZ)
    && [[b.minX, b.minZ, b.maxX, b.minZ], [b.maxX, b.minZ, b.maxX, b.maxZ], [b.maxX, b.maxZ, b.minX, b.maxZ], [b.minX, b.maxZ, b.minX, b.minZ]].some(([cx, cz, dx, dz]) => crossing(ax, az, bx, bz, cx, cz, dx, dz));
}

/** Which kerb of an edge an end's outgoing side (0 left, 1 right) is, and arc length from the node. */
const kerbSide = (end: 0 | 1, outgoing: 0 | 1): 0 | 1 => (end === 0 ? outgoing : 1 - outgoing) as 0 | 1;
function fromNode(e: Edge, side: 0 | 1, end: 0 | 1, d: number) { const total = e.kerb[side].s[e.kerb[side].s.length - 1]; return end === 0 ? d : total - d; }

/**
 * The corner between two neighbouring streets at a node, clockwise from `a` to `b`: `a`'s
 * outgoing right kerb meets `b`'s outgoing left kerb. Under half a turn they cross: both are
 * trimmed back to a rounded return (tangent length r / tan(α/2) from the crossing, the curve a
 * quadratic Bézier through the crossing). Past half a turn (the outside of a bend, a dead end)
 * they are joined round the node.
 */
function resolveCorner(edges: Edge[], node: { x: number; z: number; ends: EdgeEnd[] }, a: EdgeEnd, b: EdgeEnd, sweep: number, corners: Corner[], returns: number[][]) {
  const ea = edges[a.edge], eb = edges[b.edge], sa = kerbSide(a.end, 1), sb = kerbSide(b.end, 0);
  const ka = ea.kerb[sa], kb = eb.kerb[sb];
  const join=(da:number,db:number,taper=false)=>{
    if(taper){da=Math.max(da,Math.min(2,ka.s.at(-1)!*.25));db=Math.max(db,Math.min(2,kb.s.at(-1)!*.25));}
    setTrim(ea,sa,a.end,da);setTrim(eb,sb,b.end,db);
    const ta=kerbAt(ka,fromNode(ea,sa,a.end,da)),tb=kerbAt(kb,fromNode(eb,sb,b.end,db));
    ea.joint[sa][a.end]=ta;eb.joint[sb][b.end]=tb;
    corners.push({x:[ta.x,tb.x],z:[ta.z,tb.z],nx:[ta.nx,tb.nx],nz:[ta.nz,tb.nz],a:{edge:a.edge,side:sa,end:a.end},b:{edge:b.edge,side:sb,end:b.end},fillet:false});
    returns.push([node.x,node.z,ta.x,ta.z,tb.x,tb.z]);
  };
  if (sweep < Math.PI - .05) {
    // Walk both kerbs out from the node; the first crossing is the corner point.
    const la = ka.s[ka.s.length - 1], lb = kb.s[kb.s.length - 1], reachA = Math.min(CORNER_REACH, la * .5), reachB = Math.min(CORNER_REACH, lb * .5);
    const na = ka.s.length, nb = kb.s.length;
    const idxA = (k: number) => a.end === 0 ? k : na - 1 - k, idxB = (k: number) => b.end === 0 ? k : nb - 1 - k;
    let hit: { da: number; db: number; x: number; z: number } | null = null;
    for (let i = 1; i < na && !hit; i++) {
      const i0 = idxA(i - 1), i1 = idxA(i), da0 = Math.abs(ka.s[i0] - (a.end === 0 ? 0 : la));
      if (da0 > reachA) break;
      for (let j = 1; j < nb; j++) {
        const j0 = idxB(j - 1), j1 = idxB(j), db0 = Math.abs(kb.s[j0] - (b.end === 0 ? 0 : lb));
        if (db0 > reachB) break;
        const c = crossing(ka.x[i0], ka.z[i0], ka.x[i1], ka.z[i1], kb.x[j0], kb.z[j0], kb.x[j1], kb.z[j1]);
        if (!c) continue;
        const da = da0 + c[0] * Math.abs(ka.s[i1] - ka.s[i0]), db = db0 + c[1] * Math.abs(kb.s[j1] - kb.s[j0]);
        hit = { da, db, x: ka.x[i0] + (ka.x[i1] - ka.x[i0]) * c[0], z: ka.z[i0] + (ka.z[i1] - ka.z[i0]) * c[0] };
        break;
      }
    }
    if (!hit) {
      // Nearly straight continuations can miss after endpoint welding (especially
      // the inside of a roundabout). Join the actual kerb ends, rather than deleting
      // eight metres from both sides of an otherwise continuous boundary.
      const ia=a.end===0?0:na-1,ib=b.end===0?0:nb-1;
      if(sweep>Math.PI/2&&Math.hypot(ka.x[ia]-kb.x[ib],ka.z[ia]-kb.z[ib])<3){
        const da=emerge(ea,sa,a.end,eb),db=emerge(eb,sb,b.end,ea);
        if(da||db){join(da,db,true);return;}
        ea.joint[sa][a.end]={x:ka.x[ia],z:ka.z[ia],nx:ka.nx[ia],nz:ka.nz[ia]};
        eb.joint[sb][b.end]={x:kb.x[ib],z:kb.z[ib],nx:kb.nx[ib],nz:kb.nz[ib]};
        corners.push({x:[ka.x[ia],kb.x[ib]],z:[ka.z[ia],kb.z[ib]],nx:[ka.nx[ia],kb.nx[ib]],nz:[ka.nz[ia],kb.nz[ib]],a:{edge:a.edge,side:sa,end:a.end},b:{edge:b.edge,side:sb,end:b.end},fillet:false});
        return;
      }
      // Keep the boundary closed even when a short arm has no room for a fillet.
      // Disconnected ramp ends cannot define (or remove) the little island between them.
      join(Math.min(8,la*.4),Math.min(8,lb*.4));
      return;
    }
    // Directions away from the corner point along each kerb, and the angle between them.
    const pa = kerbAt(ka, fromNode(ea, sa, a.end, Math.min(la, hit.da + 1))), pb = kerbAt(kb, fromNode(eb, sb, b.end, Math.min(lb, hit.db + 1)));
    let ux = pa.x - hit.x, uz = pa.z - hit.z, vx = pb.x - hit.x, vz = pb.z - hit.z;
    const ul = Math.hypot(ux, uz) || 1, vl = Math.hypot(vx, vz) || 1; ux /= ul; uz /= ul; vx /= vl; vz /= vl;
    const alpha = Math.acos(Math.max(-1, Math.min(1, ux * vx + uz * vz)));
    const radius = Math.min(RETURN[ea.kind] ?? 3, RETURN[eb.kind] ?? 3);
    let tangent = radius / Math.tan(Math.max(.05, alpha) / 2);
    tangent = Math.min(tangent, RETURN_TANGENT, (la * .5 - hit.da) * .9, (lb * .5 - hit.db) * .9);
    if (tangent < .3) {
      join(hit.da,hit.db);
      return;
    }
    const ta = kerbAt(ka, fromNode(ea, sa, a.end, hit.da + tangent)), tb = kerbAt(kb, fromNode(eb, sb, b.end, hit.db + tangent));
    setTrim(ea, sa, a.end, hit.da + tangent); setTrim(eb, sb, b.end, hit.db + tangent);
    // Round between the actual trim points, through the kerbs' intersection.
    // Forcing a circle's endpoints onto curved arms made loops and pointed seams.
    // This quadratic stays inside its control triangle and cannot fold over itself.
    const steps = Math.max(3, Math.min(24, Math.ceil((Math.hypot(ta.x-hit.x,ta.z-hit.z)+Math.hypot(tb.x-hit.x,tb.z-hit.z))/.8)));
    const corner: Corner = { x: [], z: [], nx: [], nz: [], a: { edge: a.edge, side: sa, end: a.end }, b: { edge: b.edge, side: sb, end: b.end }, fillet: true };
    const poly: number[] = [node.x, node.z];
    for (let k = 0; k <= steps; k++) {
      const t=k/steps,u=1-t,x=u*u*ta.x+2*u*t*hit.x+t*t*tb.x,z=u*u*ta.z+2*u*t*hit.z+t*t*tb.z;
      const dx=2*(u*(hit.x-ta.x)+t*(tb.x-hit.x)),dz=2*(u*(hit.z-ta.z)+t*(tb.z-hit.z)),len=Math.hypot(dx,dz)||1;
      let nx=-dz/len,nz=dx/len;if(nx*(x-hit.x)+nz*(z-hit.z)<0){nx=-nx;nz=-nz;}
      corner.x.push(x); corner.z.push(z); corner.nx.push(nx); corner.nz.push(nz);
      poly.push(x, z);
    }
    // Ends match the straight runs exactly.
    corner.nx[0] = ta.nx; corner.nz[0] = ta.nz; corner.nx[steps] = tb.nx; corner.nz[steps] = tb.nz;
    ea.joint[sa][a.end] = { x: ta.x, z: ta.z, nx: ta.nx, nz: ta.nz };
    eb.joint[sb][b.end] = { x: tb.x, z: tb.z, nx: tb.nx, nz: tb.nz };
    corners.push(corner); returns.push(poly);
    return;
  }
  // The outside of a bend or a dead end: join round the node (as the painted carriageway's
  // round cap does). A dead end carried on by something else (a bridge, a service road) is cut.
  const ia = a.end === 0 ? 0 : ka.x.length - 1, ib = b.end === 0 ? 0 : kb.x.length - 1;
  const ax = ka.x[ia], az = ka.z[ia], bx = kb.x[ib], bz = kb.z[ib];
  if (a.edge === b.edge && a.end === b.end && deadEndCarriedOn(node)) {
    ea.ramp[sa][a.end] = true; eb.ramp[sb][b.end] = true;
    return;
  }
  // At a width change the narrower kerb can begin inside the wider arm's
  // rounded end. Start its return where it actually emerges; later overlap
  // clipping otherwise removes the joint and the whole first sidewalk segment.
  function emerge(own:Edge,side:0|1,end:0|1,other:Edge){
    const kerb=own.kerb[side],total=kerb.s.at(-1)!,limit=Math.min(CORNER_REACH,total*.5);
    const covered=(d:number)=>{
      const p=kerbAt(kerb,fromNode(own,side,end,d));
      for(let i=1;i<other.x.length;i++){
        if(insideStreetQuad(streetQuad(other,i),p.x,p.z))return true;
      }
      return false;
    };
    if(!covered(0))return 0;
    for(let d=.25;d<=limit;d+=.25)if(!covered(d))return d;
    return 0;
  };
  if(ea!==eb){
    const da=emerge(ea,sa,a.end,eb),db=emerge(eb,sb,b.end,ea);
    if(da||db){
      // A width transition needs an actual taper, not a half-metre sideways
      // kerb segment whose sidewalk folds back into the adjoining carriageway.
      join(da,db,true);return;
    }
  }
  ea.joint[sa][a.end] = { x: ax, z: az, nx: ka.nx[ia], nz: ka.nz[ia] };
  eb.joint[sb][b.end] = { x: bx, z: bz, nx: kb.nx[ib], nz: kb.nz[ib] };
  const r0 = Math.hypot(ax - node.x, az - node.z), r1 = Math.hypot(bx - node.x, bz - node.z), turn = Math.max(0, sweep - Math.PI);
  if (turn < .02 && Math.hypot(ax - bx, az - bz) < .05) return;
  const a0 = Math.atan2(az - node.z, ax - node.x), steps = Math.max(1, Math.ceil(turn * Math.max(r0, r1) / .9));
  const corner: Corner = { x: [], z: [], nx: [], nz: [], a: { edge: a.edge, side: sa, end: a.end }, b: { edge: b.edge, side: sb, end: b.end }, fillet: false };
  for (let k = 0; k <= steps; k++) {
    const t = k / steps, ang = a0 + turn * t, r = r0 + (r1 - r0) * t;
    corner.x.push(node.x + Math.cos(ang) * r); corner.z.push(node.z + Math.sin(ang) * r); corner.nx.push(Math.cos(ang)); corner.nz.push(Math.sin(ang));
  }
  corner.x[0] = ax; corner.z[0] = az; corner.x[steps] = bx; corner.z[steps] = bz;
  corner.nx[0] = ka.nx[ia]; corner.nz[0] = ka.nz[ia]; corner.nx[steps] = kb.nx[ib]; corner.nz[steps] = kb.nz[ib];
  corners.push(corner);returns.push([node.x,node.z,...corner.x.flatMap((x,i)=>[x,corner.z[i]])]);
}
let continuedAt: ((x: number, z: number) => boolean) | null = null;
function deadEndCarriedOn(node: { x: number; z: number }) { return !!continuedAt?.(node.x, node.z); }

function setTrim(e: Edge, side: 0 | 1, end: 0 | 1, d: number) {
  const total = e.kerb[side].s[e.kerb[side].s.length - 1];
  if (end === 0) e.trim[side][0] = Math.max(e.trim[side][0], d); else e.trim[side][1] = Math.min(e.trim[side][1], total - d);
}

/** Resolve dead ends against `continued` (streets carrying on as a bridge or a service road). */
export function buildNetworkIn(lines: readonly NetworkLine[], window: { minX: number; minZ: number; maxX: number; maxZ: number }, continued: (x: number, z: number) => boolean): StreetNetwork {
  continuedAt = continued;
  try { return buildNetwork(lines, window); } finally { continuedAt = null; }
}

// ─── raised bands ────────────────────────────────────────────────────

/** Segment grid of the network's carriageways, for keeping bands off every other one. */
class Carriageways {
  private cells = new Map<number, number[]>();
  private quads:number[][]=[];
  private bands:boolean[]=[];
  private ax: number[] = []; private az: number[] = []; private bx: number[] = []; private bz: number[] = [];
  constructor(edges: readonly Edge[], private readonly cell = 12) {
    for (const e of edges) for (let i = 1; i < e.x.length; i++) {
      const id = this.ax.length;
      const q=streetQuad(e,i);this.quads.push(q);
      this.bands.push(!!(e.bands[(i-1)*2]||e.bands[(i-1)*2+1]));
      this.ax.push(e.x[i - 1]); this.az.push(e.z[i - 1]); this.bx.push(e.x[i]); this.bz.push(e.z[i]);
      for (let cx = Math.floor(Math.min(q[0],q[2],q[4],q[6])/cell); cx <= Math.floor(Math.max(q[0],q[2],q[4],q[6])/cell); cx++)
        for (let cz = Math.floor(Math.min(q[1],q[3],q[5],q[7])/cell); cz <= Math.floor(Math.max(q[1],q[3],q[5],q[7])/cell); cz++) {
          const k = (cx + 32768) * 65536 + cz + 32768; let list = this.cells.get(k); if (!list) this.cells.set(k, list = []); list.push(id);
        }
    }
  }
  /** Inside some carriageway (margin m inside its kerb). */
  inside(x: number, z: number, margin = .05): boolean { return this.hit(x, z, margin) >= 0; }
  /** The segment of the carriageway (x, z) is inside, or -1. */
  hit(x: number, z: number, margin = .05): number {
    for (const id of this.cells.get((Math.floor(x / this.cell) + 32768) * 65536 + Math.floor(z / this.cell) + 32768) ?? []) {
      if(insideStreetQuad(this.quads[id],x,z,margin))return id;
    }
    return -1;
  }
  /** Whether segment `id` runs along (tx, tz) (unit), within about 45°. */
  along(id: number, tx: number, tz: number): boolean {
    const dx = this.bx[id] - this.ax[id], dz = this.bz[id] - this.az[id];
    return Math.abs(dx * tx + dz * tz) > .7 * (Math.hypot(dx, dz) || 1);
  }
  kerbed(id:number):boolean{return this.bands[id];}
}

/** One cross-section of a band: kerb point, outward normal, back offset (m), rows (offsets and
 *  surfaces between them), and how far the kerb is dropped (0 full height, 1 flush). */
interface Section { x: number; z: number; nx: number; nz: number; u: number; w: number; back?: { x: number; z: number }; band: Band | null; drop: number; backDrop?:number; tactile?: boolean;
  /** How far the whole band is lowered to the ground where the ride runs over it (1 flush). */
  flush?: number;
  /** Across the band another carriageway's kerb this far out (an island between them; else absent). */
  gap?: number }

export interface NetworkStats { triangles: number; bands: number; corners: number;
  /** Footprints of the raised steps (kerb a, kerb b, back b, back a as x, z pairs), for seating
   *  what stands on the sidewalk (see `raisedAt`). */
  footprints: number[][] }

/** Whether (x, z) stands on a raised band of `stats` (its footprints), through a coarse grid. */
export function raisedIndex(stats: NetworkStats): (x: number, z: number) => boolean {
  return polygonIndex(stats.footprints);
}

/** The finished junction areas, indexed once for band and prop clearance. */
function polygonIndex(polygons:readonly number[][]): (x:number,z:number)=>boolean {
  const cell = 16, grid = new Map<number, number[][]>();
  for (const f of polygons) {
    const xs = f.filter((_,i)=>i%2===0), zs = f.filter((_,i)=>i%2===1);
    for (let i = Math.floor(Math.min(...xs) / cell); i <= Math.floor(Math.max(...xs) / cell); i++) for (let j = Math.floor(Math.min(...zs) / cell); j <= Math.floor(Math.max(...zs) / cell); j++) {
      const k = (i + 32768) * 65536 + j + 32768; let list = grid.get(k); if (!list) grid.set(k, list = []); list.push(f);
    }
  }
  return (x, z) => {
    for (const f of grid.get((Math.floor(x / cell) + 32768) * 65536 + Math.floor(z / cell) + 32768) ?? []) {
      let inside=false;
      for(let i=0,j=f.length-2;i<f.length;j=i,i+=2)if((f[i+1]>z)!==(f[j+1]>z)&&x<(f[j]-f[i])*(z-f[i+1])/(f[j+1]-f[i+1])+f[i])inside=!inside;
      if(inside)return true;
    }
    return false;
  };
}

/**
 * Raised geometry of the network: per kerb run and corner, a kerb face, the band's top in rows
 * (kerb stone, cycle track, verge, paving) and a back face. Heights follow the rendered ground
 * (`ctx.ground`) at every vertex. Only where `ctx.raised`, and only what `ctx.owns`.
 */
export function emitNetwork(net: StreetNetwork, ctx: NetworkContext, out: MeshSink): NetworkStats {
  const stats: NetworkStats = { triangles: 0, bands: 0, corners: 0, footprints: [] };
  const coverage:number[][]=[]; // All paving, including ramps, for boundary ownership.
  // Paths by segment on a grid: where one crosses a band's back, a ramp.
  const pathCells = new Map<number, number[]>(), pathSegs: number[] = [], PATH_CELL = 16;
  for (const path of ctx.paths ?? []) for (let i = 1; i < path.x.length; i++) {
    const id = pathSegs.length / 5; pathSegs.push(path.x[i - 1], path.z[i - 1], path.x[i], path.z[i], path.half);
    for (let cx = Math.floor(Math.min(path.x[i - 1], path.x[i]) / PATH_CELL); cx <= Math.floor(Math.max(path.x[i - 1], path.x[i]) / PATH_CELL); cx++)
      for (let cz = Math.floor(Math.min(path.z[i - 1], path.z[i]) / PATH_CELL); cz <= Math.floor(Math.max(path.z[i - 1], path.z[i]) / PATH_CELL); cz++) {
        const k = (cx + 32768) * 65536 + cz + 32768; let list = pathCells.get(k); if (!list) pathCells.set(k, list = []); list.push(id);
      }
  }
  const crossingPaths = (ax: number, az: number, bx: number, bz: number): { t: number; half: number }[] => {
    const hits: { t: number; half: number }[] = [], seen = new Set<number>();
    for (let cx = Math.floor(Math.min(ax, bx) / PATH_CELL); cx <= Math.floor(Math.max(ax, bx) / PATH_CELL); cx++) for (let cz = Math.floor(Math.min(az, bz) / PATH_CELL); cz <= Math.floor(Math.max(az, bz) / PATH_CELL); cz++)
      for (const id of pathCells.get((cx + 32768) * 65536 + cz + 32768) ?? []) {
        if (seen.has(id)) continue; seen.add(id);
        const c = crossing(ax, az, bx, bz, pathSegs[id * 5], pathSegs[id * 5 + 1], pathSegs[id * 5 + 2], pathSegs[id * 5 + 3]);
        if (c) hits.push({ t: c[0], half: pathSegs[id * 5 + 4] });
      }
    return hits;
  };
  const ways = new Carriageways(net.edges);
  const asphalt=polygonIndex([...net.surfaces,...net.returns]);
  // How far a band can reach out from a kerb point: up to a wall or water; across a median to a
  // parallel carriageway, only its kerb stone; halfway to another carriageway nearer than two bands
  // (an island, paved from both sides).
  // (`island` is set to the gap to the carriageway across when a band ends between two.)
  let island = Infinity;
  const reach = (x: number, z: number, nx: number, nz: number, want: number) => {
    island = Infinity;
    const wall = ctx.obstacle(x, z, nx, nz, want + .1), far = Math.max(want * 2, MEDIAN_MAX) + .01;
    for (let d = PROBE_STEP,previous=0; d <= far; previous=d,d += d < want ? PROBE_STEP : PROBE_FAR) {
      if (d > wall) break;
      const hit = ways.hit(x + nx * d, z + nz * d);
      if (hit < 0||!asphalt(x+nx*d,z+nz*d)) continue;
      let lo=previous,hi=d;
      for(let k=0;k<8;k++){const mid=(lo+hi)/2;if(ways.inside(x+nx*mid,z+nz*mid)&&asphalt(x+nx*mid,z+nz*mid))hi=mid;else lo=mid;}
      const gap=(lo+hi)/2;
      if (gap >= MEDIAN_MIN && gap <= MEDIAN_MAX && ways.along(hit, -nz, nx)) { island = gap; return Math.min(want, KERB_STRIP); }
      if (gap < want * 2) island = gap;
      return gap < want * 2 ? Math.max(0, Math.min(want, wall - .05, gap / 2 - .05)) : Math.min(want, wall - .05);
    }
    return Math.max(0, Math.min(want, wall - .05));
  };
  // Whether the band is raised here, per 16 m cell (the reach test is a search along the ride).
  const raisedCells = new Map<number, boolean>(), raisedAt = (x: number, z: number) => {
    const key = (Math.floor(x / 16) + 32768) * 65536 + Math.floor(z / 16) + 32768;
    let v = raisedCells.get(key);
    if (v === undefined) raisedCells.set(key, v = ctx.raised(Math.floor(x / 16) * 16 + 8, Math.floor(z / 16) * 16 + 8));
    return v;
  };
  const widthOf = (b: Band | null) => b ? b.to : 0;
  const sections = (e: Edge, side: 0 | 1): Section[] => {
    const k = e.kerb[side], n = k.s.length, [s0, s1] = e.trim[side];
    if (s1 - s0 < .3) return [];
    // A kerb wholly outside the raised corridor (tested on 16 m cells, the same in every chunk, so
    // corners across a chunk's edge match) is only painted.
    let wanted = false, minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < n && !wanted; i += 3) wanted = raisedAt(k.x[i], k.z[i]);
    if (!wanted && !raisedAt(k.x[n - 1], k.z[n - 1])) return [];
    for (let i = 0; i < n; i++) { minX = Math.min(minX, k.x[i]); maxX = Math.max(maxX, k.x[i]); minZ = Math.min(minZ, k.z[i]); maxZ = Math.max(maxZ, k.z[i]); }
    const list: Section[] = [];
    const bandAt = (i: number) => e.bands[Math.min(n - 2, Math.max(0, i - 1)) * 2 + side];
    const push = (x: number, z: number, nx: number, nz: number, u: number, band: Band | null, joint?: Joint | null) => {
      if (joint) { x = joint.x; z = joint.z; nx = joint.nx; nz = joint.nz; }
      const previous=list.at(-1);if(previous&&Math.hypot(x-previous.x,z-previous.z)<.01)return;
      list.push({ x, z, nx, nz, u, w: 0, band, drop: 0, ...(joint?.back ? { back: joint.back } : {}) });
    };
    const a = kerbAt(k, s0);
    push(a.x, a.z, a.nx, a.nz, a.u, bandAt(a.i), e.joint[side][0]);
    for (let i = 1; i < n - 1; i++) if (k.s[i] > s0 + .05 && k.s[i] < s1 - .05) push(k.x[i], k.z[i], k.nx[i], k.nz[i], k.u[i], bandAt(i + (k.s[i] > s0 ? 0 : 1)));
    const b = kerbAt(k, s1);
    push(b.x, b.z, b.nx, b.nz, b.u, bandAt(b.i), e.joint[side][1]);
    // Dropped kerbs: sections at the edges of each crossing's zone along this kerb, and how far
    // each section drops.
    for (const d of net.drops) {
      if (d.x < minX - 14 || d.x > maxX + 14 || d.z < minZ - 14 || d.z > maxZ + 14) continue;
      const along = (q: Section) => (q.x - d.x) * d.ux + (q.z - d.z) * d.uz, across = (q: Section) => Math.abs((q.x - d.x) * -d.uz + (q.z - d.z) * d.ux);
      const facing = (q: Section) => !d.side || q.nx * d.side.x + q.nz * d.side.z > 0;
      if (!list.some(q => Math.abs(along(q)) < DROP_REACH + 6 && across(q) < 12 && Math.abs(q.nx * d.ux + q.nz * d.uz) < .5 && facing(q))) continue;
      for (const edge of [-DROP_REACH, -DROP_CORE, DROP_CORE, DROP_REACH]) for (let i = 1; i < list.length; i++) {
        const a = along(list[i - 1]) - edge, b = along(list[i]) - edge;
        if (a * b < 0 && Math.abs(a - b) > 1e-6) { list.splice(i, 0, mixSection(list[i - 1], list[i], a / (a - b))); i++; }
      }
      for (const q of list) {
        const t = Math.abs(along(q));
        if (t < DROP_REACH && across(q) < 12 && Math.abs(q.nx * d.ux + q.nz * d.uz) < .5 && facing(q)) { q.drop = Math.max(q.drop, t <= DROP_CORE ? 1 : 1 - (t - DROP_CORE) / (DROP_REACH - DROP_CORE)); if (!d.drive && t <= DROP_CORE) q.tactile = true; }
      }
    }
    // Inner side of tight bends: no band wider than the bend allows (it would fold over itself).
    for (let i = 1; i + 1 < list.length; i++) {
      const p = list[i - 1], q = list[i], r = list[i + 1];
      const ax = q.x - p.x, az = q.z - p.z, bx = r.x - q.x, bz = r.z - q.z, la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
      const turn = Math.atan2(ax * bz - az * bx, ax * bx + az * bz), inward = (bx - ax) * q.nx + (bz - az) * q.nz > 0;
      if (inward && Math.abs(turn) > 1e-3) q.w = -Math.max(0, (la + lb) / 2 / Math.abs(turn) - .3);
    }
    return list;
  };
  // Band widths, clamped, per section (w < 0 on entry holds a bend limit).
  const settle = (list: Section[],keptIsland=false) => {
    for (const sec of list) {
      const limit = sec.w < 0 ? -sec.w : Infinity, want = Math.min(Math.max(widthOf(sec.band),keptIsland?KERB_STRIP:0), limit);
      // A kerb running through another carriageway (streets crossing without a node) is no kerb there.
      island = Infinity;
      const overlap = asphalt(sec.x + sec.nx * .1, sec.z + sec.nz * .1);
      // Gap cleanup belongs to the carriageway, including streets with no mapped sidewalk.
      sec.w = raisedAt(sec.x, sec.z) && (!overlap||keptIsland) ? Math.min(want, reach(sec.x, sec.z, sec.nx, sec.nz, want || ISLAND_WIDTH)) : 0;
      if(keptIsland&&want>=KERB_STRIP&&ctx.obstacle(sec.x,sec.z,sec.nx,sec.nz,KERB_STRIP+.05)>KERB_STRIP)sec.w=Math.max(KERB_STRIP,sec.w);
      if (Number.isFinite(island)) sec.gap = island;
      if (sec.w < BAND_MIN) sec.w = 0;
    }
    if(!keptIsland)islands(list);
    // Ease width restrictions along the frontage rather than making a sawtooth at each probe.
    // Only narrow: walls, neighbouring streets and mapped verge boundaries remain clear.
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1], b = list[i];
      if (a.w > 0 && b.w > 0 && a.gap === undefined && b.gap === undefined) b.w = Math.min(b.w, a.w + .15 * Math.hypot(b.x - a.x, b.z - a.z));
    }
    for (let i = list.length - 2; i >= 0; i--) {
      const a = list[i + 1], b = list[i];
      if (a.w > 0 && b.w > 0 && a.gap === undefined && b.gap === undefined) b.w = Math.min(b.w, a.w + .15 * Math.hypot(b.x - a.x, b.z - a.z));
    }
  };
  // Only a genuinely narrow gap may be filled from local probes. An open verge
  // is not an island: measuring the area of a short arm painted long triangles
  // through neighbouring paths. Closed islands are judged by their complete ring.
  const islands = (list: Section[]) => {
    for(const s of list)if(s.gap!==undefined&&s.gap<ISLAND_WIDTH)s.w=0;
    for(let i=1;i<list.length;i++){
      const a=list[i-1],b=list[i];
      if(a.gap===undefined||b.gap===undefined||Math.max(a.gap,b.gap)>=ISLAND_WIDTH)continue;
      const quad=[a.x,a.z,b.x,b.z,b.x+b.nx*b.gap,b.z+b.nz*b.gap,a.x+a.nx*a.gap,a.z+a.nz*a.gap];
      net.returns.push(quad);(net.fills??=[]).push(quad);
    }
  };
  // Straight runs, remembering the width at each joint for the corners.
  const jointWidth = new Map<Joint, number>(), jointU = new Map<Joint, number>(),jointWalk=new Map<Joint,Section>();
  const runs: { e: Edge; side: 0 | 1; list: Section[] }[] = [], walks: {list:Section[];joints?:[Joint|null,Joint|null]}[] = [];
  for (const e of net.edges) for (const side of [0, 1] as const) {
    const list = sections(e, side);
    if (list.length < 2) continue;
    settle(list,!!e.island?.[side]);
    // A sidewalk beyond a verge: the kerb keeps a narrow stone (or its cycle track), the paving
    // is a strip of its own out past the verge.
    const walk: Section[] = [];
    let split = false;
    for (const sec of list) {
      const b = sec.band, verge = b && b.verge >= VERGE_SPLIT && sec.w > b.verge + BAND_MIN ? b.verge : 0;
      if (!verge) { walk.push({ ...sec, w: 0, band: null }); continue; }
      split = true;
      walk.push({ x: sec.x + sec.nx * verge, z: sec.z + sec.nz * verge, nx: sec.nx, nz: sec.nz, u: sec.u, w: sec.w - verge, band: { to: sec.w - verge, track: 0, verge: 0 }, drop: 0 });
      const kerb = Math.max(KERB_STRIP, b!.track);
      sec.w = kerb; sec.band = { to: kerb, track: b!.track, verge: 0 };
    }
    if (split) {
      walks.push({list:walk,joints:e.joint[side]});
      for(const end of [0,1] as const){const j=e.joint[side][end],s=walk[end?walk.length-1:0];if(j&&s.w>0)jointWalk.set(j,s);}
    }
    for (const end of [0, 1] as const) { const j = e.joint[side][end]; if (j) { jointWidth.set(j, list[end ? list.length - 1 : 0].w); jointU.set(j, list[end ? list.length - 1 : 0].u); } }
    runs.push({ e, side, list });
  }
  // Corners: widths from their joints; a tight return's band backs onto the inner corner of the
  // two straight bands' back lines (the corner is a fan from there, the runs end on it).
  const cornerLists: Section[][] = [];
  for (const c of net.corners) {
    const ea = net.edges[c.a.edge], eb = net.edges[c.b.edge], ja = ea.joint[c.a.side][c.a.end], jb = eb.joint[c.b.side][c.b.end];
    const walkA=ja&&jointWalk.get(ja),walkB=jb&&jointWalk.get(jb);
    if(walkA&&walkB){
      // The sidewalk beyond a grass verge is still one continuous path. Its
      // previous per-arm strips stopped at every junction, leaving detached ends.
      const n=Math.max(1,Math.ceil(Math.hypot(walkB.x-walkA.x,walkB.z-walkA.z)/2));
      walks.push({list:Array.from({length:n+1},(_,i)=>mixSection(walkA,walkB,i/n))});
    }
    const wa = ja ? jointWidth.get(ja) ?? 0 : 0, wb = jb ? jointWidth.get(jb) ?? 0 : 0;
    if (wa <= 0 && wb <= 0) continue;
    // The paving runs on round the corner from the first street's kerb, in its direction there.
    const m = c.x.length - 1, list: Section[] = [], ka = ea.kerb[c.a.side], rising = (ka.u[ka.u.length - 1] >= ka.u[0]) === (c.a.end === 1) ? 1 : -1;
    let u = ja ? jointU.get(ja) ?? 0 : 0;
    for (let k = 0; k <= m; k++) {
      if (k) u += rising * Math.hypot(c.x[k] - c.x[k - 1], c.z[k] - c.z[k - 1]);
      const t = k / m, w = wa + (wb - wa) * t;
      list.push({ x: c.x[k], z: c.z[k], nx: c.nx[k], nz: c.nz[k], u, w, band: { to: w, track: 0, verge: 0 }, drop: 0 });
    }
    if (c.fillet) {
      // The return folds its band's back when its curve is tighter than the band is wide.
      let fold = false;
      for (let k = 1; k <= m && !fold; k++) {
        const p = list[k - 1], q = list[k], kx = q.x - p.x, kz = q.z - p.z;
        const bx = q.x + q.nx * q.w - (p.x + p.nx * p.w), bz = q.z + q.nz * q.w - (p.z + p.nz * p.w);
        fold = kx * bx + kz * bz <= 0;
      }
      if (fold && wa > 0 && wb > 0 && ja && jb) {
        const q = lineMeet(ja.x + ja.nx * wa, ja.z + ja.nz * wa, -ja.nz, ja.nx, jb.x + jb.nx * wb, jb.z + jb.nz * wb, -jb.nz, jb.nx);
        if (q && ctx.obstacle(q.x, q.z, 1, 0, .01) > .01 && !ways.inside(q.x, q.z)) { ja.back = q; jb.back = q; for (const s of list) s.back = q; }
        else for (const s of list) s.w = 0;
      } else if (fold) for (const s of list) s.w = 0;
    }
    cornerLists.push(list);
    stats.corners++;
  }
  // The runs pick up their joints' backs (set by folded corners above).
  for (const run of runs) for (const end of [0, 1] as const) {
    const j = run.e.joint[run.side][end], sec = run.list[end ? run.list.length - 1 : 0];
    if (j?.back && sec.w > 0) sec.back = j.back;
  }
  // Island rejection happens on every arm before any geometry is emitted. A neighbouring arm
  // or corner must not leave a raised fragment in that new asphalt. Probe the complete union,
  // not just the original centre lines; add sections only where a band actually needs clipping.
  const inReturn=polygonIndex(net.returns),blocked=(x:number,z:number)=>asphalt(x,z)||inReturn(x,z);
  const clipped=(source:Section[])=>{
    const clip=(s:Section):Section=>{
      if(s.w<=0)return s;
      let w=Math.min(s.w,ctx.obstacle(s.x,s.z,s.nx,s.nz,s.w));
      for(let d=.12;d<=w;d+=.25)if(blocked(s.x+s.nx*d,s.z+s.nz*d)){w=Math.max(0,d-.25);break;}
      return w<s.w?{...s,w:w<BAND_MIN?0:w,back:undefined}:s;
    };
    const result:Section[]=[];
    for(let i=0;i<source.length;i++){
      const p=source[i],q=source[i+1];result.push(clip(p));if(!q)break;
      const steps=Math.ceil(Math.hypot(q.x-p.x,q.z-p.z));
      const middle:Section[]=[];let changed=false;
      for(let k=1;k<steps;k++){const s=mixSection(p,q,k/steps),c=clip(s);middle.push(c);changed||=c.w<s.w-.01;}
      if(changed||result.at(-1)!.w<p.w-.01||clip(q).w<q.w-.01)result.push(...middle);
    }
    return result;
  };
  for (const run of runs) {
    const { e, side, list } = run;
    // Ends: ramp down where the band stops (a gap, a cut dead end, an unresolved corner).
    stats.triangles += strip(clipped(list), ctx, out, e.ramp[side][0] || !e.joint[side][0], e.ramp[side][1] || !e.joint[side][1], stats.footprints, crossingPaths,coverage);
    stats.bands++;
  }
  for (const list of cornerLists) stats.triangles += strip(clipped(list), ctx, out, false, false, stats.footprints,undefined,coverage);
  const joinedWalks=new Set<Joint>();
  for(const c of net.corners){const a=net.edges[c.a.edge].joint[c.a.side][c.a.end],b=net.edges[c.b.edge].joint[c.b.side][c.b.end];if(a&&b&&jointWalk.has(a)&&jointWalk.has(b)){joinedWalks.add(a);joinedWalks.add(b);}}
  for (const {list,joints} of walks) stats.triangles += strip(clipped(list), ctx, out, !!joints&&!joinedWalks.has(joints[0]!), !!joints&&!joinedWalks.has(joints[1]!), stats.footprints, crossingPaths,coverage);
  // Exposed urban boundaries need one continuous kerb, including open medians
  // where overlapping source junctions have no corresponding graph boundary.
  const covered=polygonIndex(coverage);
  for(const {ring,hole} of net.boundaries??[]){
    const x=ring.filter((_,i)=>i%2===0),z=ring.filter((_,i)=>i%2===1);let area=0;
    for(let i=1;i<x.length;i++)area+=x[i-1]*z[i]-x[i]*z[i-1];
    const k=offsetKerb(x,z,x.map(()=>0),(area>0)===hole?1:0);
    const section=(i:number):Section=>({x:x[i],z:z[i],nx:k.nx[i],nz:k.nz[i],u:k.s[i],w:KERB_STRIP,band:{to:KERB_STRIP,track:0,verge:0},drop:0});
    const missing=(s:Section)=>{
      if(!raisedAt(s.x,s.z)||covered(s.x+s.nx*.15,s.z+s.nz*.15)||blocked(s.x+s.nx*.15,s.z+s.nz*.15))return false;
      // Longitudinal boundaries only: deck seams and drive mouths stay open.
      const road=ways.hit(s.x-s.nx*.15,s.z-s.nz*.15,0);
      return road>=0&&(ways.kerbed(road)||(ctx.kerbed?.(s.x,s.z)??true))&&ways.along(road,-s.nz,s.nx)&&ctx.obstacle(s.x,s.z,s.nx,s.nz,KERB_STRIP+.01)>KERB_STRIP;
    };
    for(let i=1;i<x.length;i++){
      const a=section(i-1),b=section(i),steps=Math.max(1,Math.ceil(Math.hypot(b.x-a.x,b.z-a.z)));
      let start:Section|null=null,end:Section|null=null;
      const flush=()=>{if(start&&end)stats.triangles+=strip([start,end],ctx,out,false,false,stats.footprints);start=end=null;};
      for(let j=0;j<steps;j++){
        let p=mixSection(a,b,j/steps),q=mixSection(a,b,(j+1)/steps);const ap=missing(p),bp=missing(q);
        if(!ap&&!bp){flush();continue;}
        if(ap!==bp){let lo=0,hi=1;for(let n=0;n<10;n++){const t=(lo+hi)/2;if(missing(mixSection(p,q,t))===ap)lo=t;else hi=t;}const edge=mixSection(p,q,(lo+hi)/2);if(ap)q=edge;else p=edge;}
        if(end&&Math.hypot(p.x-end.x,p.z-end.z)>.001)flush();
        start??=p;end=q;
      }
      flush();
    }
  }
  return stats;
}

/** Where two lines (point, direction) meet. */
function lineMeet(ax: number, az: number, dx: number, dz: number, bx: number, bz: number, ex: number, ez: number): { x: number; z: number } | null {
  const den = dx * ez - dz * ex;
  if (Math.abs(den) < 1e-6) return null;
  const t = ((bx - ax) * ez - (bz - az) * ex) / den;
  if (Math.abs(t) > 40) return null;
  return { x: ax + dx * t, z: az + dz * t };
}

/**
 * Geometry of a band along sections: for each step between two sections with a band, the kerb
 * face, the top rows and the back face. A step whose neighbour has no band (or an end marked to
 * ramp) slopes down to the ground over END_RAMP, so a band never ends in an open box.
 */
function strip(source: Section[], ctx: NetworkContext, out: MeshSink, rampStart: boolean, rampEnd: boolean, footprints: number[][], paths?: (ax: number, az: number, bx: number, bz: number) => { t: number; half: number }[],coverage?:number[][]): number {
  let tris = 0;
  if(paths){
    const joined:Section[]=[];
    for(let i=0;i<source.length;i++){
      const p=source[i],q=source[i+1];joined.push({...p});if(!q||p.w<=0||q.w<=0||p.back||q.back)continue;
      const ax=p.x+p.nx*p.w,az=p.z+p.nz*p.w,bx=q.x+q.nx*q.w,bz=q.z+q.nz*q.w,len=Math.hypot(bx-ax,bz-az);
      if(len<.01)continue;
      const hits=paths(ax,az,bx,bz);if(!hits.length)continue;
      // Lower the existing sidewalk at a path mouth. Appending a separate slab
      // left square wings and a vertical back face across the connecting path.
      const drop=(t:number)=>Math.max(...hits.map(h=>Math.max(0,Math.min(1,(h.half+.8-Math.abs(t-h.t)*len)/.8))));
      joined[joined.length-1].backDrop=Math.max(p.backDrop??0,drop(0));q.backDrop=Math.max(q.backDrop??0,drop(1));
      const cuts=hits.flatMap(h=>[-h.half-.8,-h.half,h.half,h.half+.8].map(d=>h.t+d/len)).filter(t=>t>.001&&t<.999).sort((a,b)=>a-b);
      for(const t of cuts)joined.push({...mixSection(p,q,t),backDrop:drop(t)});
    }
    source=joined;
  }
  if (ctx.ridden) source = flushRidden(source, ctx.ridden);
  // Where a banded run stops, its end section is at ground level and a section END_RAMP in from
  // it takes the full height: the band ramps down instead of ending in an open box.
  const list: Section[] = [], foot: boolean[] = [];
  for (let i = 0; i < source.length; i++) {
    const s = source[i], banded = s.w > 0;
    const startEnd = banded && (i === 0 ? rampStart : source[i - 1].w <= 0), endEnd = banded && (i === source.length - 1 ? rampEnd : source[i + 1].w <= 0);
    if (endEnd && !startEnd && i > 0 && source[i - 1].w > 0) {
      const p = source[i - 1], len = Math.hypot(s.x - p.x, s.z - p.z);
      if (len > END_RAMP * 1.5) { const t = 1 - END_RAMP / len; list.push(mixSection(p, s, t)); foot.push(false); }
    }
    list.push(s); foot.push(startEnd || endEnd);
    if (startEnd && !endEnd && i + 1 < source.length && source[i + 1].w > 0) {
      const q = source[i + 1], len = Math.hypot(q.x - s.x, q.z - s.z);
      if (len > END_RAMP * 1.5) { list.push(mixSection(s, q, END_RAMP / len)); foot.push(false); }
    }
  }
  const n = list.length;
  const rowsOf = (s: Section, ramp: boolean, tactile: boolean): { d: number; surface: Surface }[] => {
    // Offsets out from the kerb, each with the surface up to the next one: the kerb stone, a cycle
    // track, the paving; at a crossing a row where its ramp ends and the tactile strip.
    const b = s.band, w = s.w, rows: { d: number; surface: Surface }[] = [{ d: 0, surface: Surface.KerbTop }];
    if (w <= KERB_TOP + .05) { rows.push({ d: w, surface: Surface.Slabs }); return rows; }
    rows.push({ d: KERB_TOP, surface: Surface.Slabs });
    const track = b && b.track > KERB_TOP + .4 ? Math.min(b.track, w) : 0;
    if (ramp && w > RAMP_DEPTH + .2 && !track) {
      if (tactile && w > KERB_TOP + TACTILE + .2) { rows[1].surface = Surface.Tactile; rows.push({ d: KERB_TOP + TACTILE, surface: Surface.Slabs }); }
      rows.push({ d: RAMP_DEPTH, surface: Surface.Slabs });
    } else if (!track && w > KERB_TOP + BORDER + .6) { rows[1].surface = Surface.Border; rows.push({ d: KERB_TOP + BORDER, surface: Surface.Slabs }); }
    if (track) { rows[1].surface = Surface.Line; rows.push({ d: KERB_TOP + .12, surface: Surface.Track }, { d: track - .12, surface: Surface.Line }, { d: track, surface: Surface.Slabs }); }
    rows.push({ d: w, surface: Surface.Slabs });
    return rows.filter((r, i, all) => i === 0 || r.d > all[i - 1].d + .01);
  };
  const point = (s: Section, d: number) => {
    if (s.back && d > KERB_TOP) {
      // Rows between the kerb stone and a tight return's inner corner lie on the line to it.
      const kx = s.x + s.nx * KERB_TOP, kz = s.z + s.nz * KERB_TOP, t = Math.min(1, (d - KERB_TOP) / Math.max(1e-6, s.w - KERB_TOP));
      return { x: kx + (s.back.x - kx) * t, z: kz + (s.back.z - kz) * t };
    }
    return { x: s.x + s.nx * d, z: s.z + s.nz * d };
  };
  for (let i = 1; i < n; i++) {
    const p = list[i - 1], q = list[i];
    if (p.w <= 0 || q.w <= 0) continue;
    if (!ctx.owns((p.x + q.x) / 2, (p.z + q.z) / 2)) continue;
    const lp = foot[i - 1] ? .01 : KERB_HEIGHT, lq = foot[i] ? .01 : KERB_HEIGHT;
    // Height over the ground at d out from the kerb: a dropped kerb ramps up to the full height.
    const liftAt = (s: Section, l: number, d: number) => {
      const front=s.drop*Math.max(0,1-d/RAMP_DEPTH),back=(s.backDrop??0)*Math.max(0,1-(s.w-Math.min(s.w,d))/RAMP_DEPTH);
      return l>DROP_KERB?l-(l-DROP_KERB)*Math.max(front,back,s.flush??0):l;
    };
    // Rows of the wider end; the other end takes them at the same share of its own width.
    const wide = p.w >= q.w ? p : q, rows = rowsOf(wide, p.drop > 0 || q.drop > 0, !!p.tactile && !!q.tactile);
    const at = (s: Section, d: number) => point(s, d >= wide.w - 1e-6 ? s.w : d <= KERB_TOP ? Math.min(d, s.w * .5) : KERB_TOP + (d - KERB_TOP) * (s.w - KERB_TOP) / Math.max(1e-6, wide.w - KERB_TOP));
    if(coverage){const a=at(p,0),b=at(q,0),c=at(q,wide.w),d=at(p,wide.w);coverage.push([a.x,a.z,b.x,b.z,c.x,c.z,d.x,d.z]);}
    const y = (x: number, z: number, l: number) => ctx.ground(x, z) + l;
    // Kerb face (toward the carriageway) and back face (away from it, unless a return's fan closes it).
    const face = (d: number, outward: number) => {
      const a = at(p, d), b = at(q, d), fx = (p.nx + q.nx) / 2 * outward, fz = (p.nz + q.nz) / 2 * outward, c = PAVING.face;
      const ga = ctx.ground(a.x, a.z), gb = ctx.ground(b.x, b.z);
      const v0 = out.vertex(a.x, ga - KERB_SINK, a.z, fx, 0, fz, c[0], c[1], c[2], p.u, -KERB_SINK, Surface.KerbFace);
      const v1 = out.vertex(b.x, gb - KERB_SINK, b.z, fx, 0, fz, c[0], c[1], c[2], q.u, -KERB_SINK, Surface.KerbFace);
      const hq = liftAt(q, lq, d), hp = liftAt(p, lp, d);
      const v2 = out.vertex(b.x, gb + hq, b.z, fx, 0, fz, c[0], c[1], c[2], q.u, hq, Surface.KerbFace);
      const v3 = out.vertex(a.x, ga + hp, a.z, fx, 0, fz, c[0], c[1], c[2], p.u, hp, Surface.KerbFace);
      sideQuad(out, v0, v1, v2, v3, a, b, fx, fz); tris += 2;
    };
    face(0, -1);
    if (!(p.back && p.back === q.back)) {
      face(wide.w, 1);
    }
    // Where the top is at full height (not a ramp, nor a dropped kerb) things may stand on it.
    if (lp === KERB_HEIGHT && lq === KERB_HEIGHT && !p.drop && !q.drop && !p.backDrop && !q.backDrop && !p.flush && !q.flush) { const a = at(p, 0), b = at(q, 0), c = at(q, wide.w), d = at(p, wide.w); footprints.push([a.x, a.z, b.x, b.z, c.x, c.z, d.x, d.z]); }
    for (let r = 0; r + 1 < rows.length; r++) {
      const d0 = rows[r].d, d1 = rows[r + 1].d, surface = rows[r].surface;
      const c = surface === Surface.KerbTop ? PAVING.kerb : surface === Surface.Track ? PAVING.track : surface === Surface.Line ? PAVING.line : surface === Surface.Tactile ? PAVING.tactile : surface === Surface.Border ? PAVING.border : PAVING.slabs;
      const a0 = at(p, d0), a1 = at(p, d1), b0 = at(q, d0), b1 = at(q, d1);
      const na = ctx.normal(a0.x, a0.z), nb = ctx.normal(b0.x, b0.z);
      const v0 = out.vertex(a0.x, y(a0.x, a0.z, liftAt(p, lp, d0)), a0.z, na[0], na[1], na[2], c[0], c[1], c[2], p.u, d0, surface);
      const v1 = out.vertex(b0.x, y(b0.x, b0.z, liftAt(q, lq, d0)), b0.z, nb[0], nb[1], nb[2], c[0], c[1], c[2], q.u, d0, surface);
      const v2 = out.vertex(b1.x, y(b1.x, b1.z, liftAt(q, lq, d1)), b1.z, nb[0], nb[1], nb[2], c[0], c[1], c[2], q.u, d1, surface);
      const v3 = out.vertex(a1.x, y(a1.x, a1.z, liftAt(p, lp, d1)), a1.z, na[0], na[1], na[2], c[0], c[1], c[2], p.u, d1, surface);
      upQuad(out, v0, v1, v2, v3, a0, b0, b1, a1); tris += 2;
    }
  }
  return tris;
}

function mixSection(p: Section, q: Section, t: number): Section {
  const nx = p.nx + (q.nx - p.nx) * t, nz = p.nz + (q.nz - p.nz) * t, l = Math.hypot(nx, nz) || 1;
  return { x: p.x + (q.x - p.x) * t, z: p.z + (q.z - p.z) * t, nx: nx / l, nz: nz / l, u: p.u + (q.u - p.u) * t, w: p.w + (q.w - p.w) * t, band: t < .5 ? p.band : q.band, drop: p.drop + (q.drop - p.drop) * t, backDrop:(p.backDrop??0)+((q.backDrop??0)-(p.backDrop??0))*t, flush: (p.flush ?? 0) + ((q.flush ?? 0) - (p.flush ?? 0)) * t };
}

/** A band's stretches the ride covers lie flush (`flush` 1) and ease back up over FLUSH_EASE along
 *  the kerb, with sections added where each stretch and its ease end (not inside a tight
 *  return's fan, whose sections share its inner corner). */
function flushRidden(source: Section[], ridden: (x: number, z: number) => boolean): Section[] {
  const at = [0];
  for (let i = 1; i < source.length; i++) at.push(at[i - 1] + Math.hypot(source[i].x - source[i - 1].x, source[i].z - source[i - 1].z));
  const covered = (s: Section) => s.w > 0 && (ridden(s.x, s.z) || ridden(s.x + s.nx * s.w / 2, s.z + s.nz * s.w / 2) || ridden(s.x + s.nx * s.w, s.z + s.nz * s.w));
  const stretches: [number, number][] = [];
  for (let i = 1; i < source.length; i++) {
    const p = source[i - 1], q = source[i], len = at[i] - at[i - 1];
    if (p.w <= 0 && q.w <= 0) continue;
    const steps = Math.max(1, Math.ceil(len / FLUSH_PROBE));
    for (let k = i === 1 ? 0 : 1; k <= steps; k++) {
      if (!covered(k === 0 ? p : k === steps ? q : mixSection(p, q, k / steps))) continue;
      const a = at[i - 1] + len * k / steps, last = stretches.at(-1);
      if (last && a - last[1] <= FLUSH_PROBE * 1.5) last[1] = a; else stretches.push([a, a]);
    }
  }
  if (!stretches.length) return source;
  const cuts = stretches.flatMap(([a, b]) => [a - FLUSH_EASE, a, b, b + FLUSH_EASE]).filter(a => a > at[0] && a < at[at.length - 1]).sort((x, y) => x - y);
  const out: Section[] = [], pos: number[] = [];
  for (let i = 0, c = 0; i < source.length; i++) {
    if (i) for (; c < cuts.length && cuts[c] < at[i]; c++) {
      const p = source[i - 1], q = source[i];
      if (p.back || q.back || cuts[c] - at[i - 1] < .02 || at[i] - cuts[c] < .02) continue;
      out.push(mixSection(p, q, (cuts[c] - at[i - 1]) / (at[i] - at[i - 1]))); pos.push(cuts[c]);
    }
    out.push({ ...source[i] }); pos.push(at[i]);
  }
  for (let i = 0; i < out.length; i++) {
    let gap = Infinity;
    for (const [a, b] of stretches) gap = Math.min(gap, pos[i] < a ? a - pos[i] : pos[i] > b ? pos[i] - b : 0);
    out[i].flush = Math.max(out[i].flush ?? 0, 1 - Math.min(1, gap / FLUSH_EASE));
  }
  return out;
}

/** A vertical quad (bottom a, bottom b, top b, top a) wound to face (fx, 0, fz). */
function sideQuad(out: MeshSink, v0: number, v1: number, v2: number, v3: number, a: { x: number; z: number }, b: { x: number; z: number }, fx: number, fz: number) {
  // (b - a) × up = (-(bz - az), 0, bx - ax) is the front of (v0, v1, v2).
  if (-(b.z - a.z) * fx + (b.x - a.x) * fz >= 0) { out.tri(v0, v1, v2); out.tri(v0, v2, v3); } else { out.tri(v0, v2, v1); out.tri(v0, v3, v2); }
}
/** An upward quad (a, b, c, d in order round it), wound counter-clockwise seen from above. */
function upQuad(out: MeshSink, v0: number, v1: number, v2: number, v3: number, pa: { x: number; z: number }, pb: { x: number; z: number }, pc: { x: number; z: number }, pd: { x: number; z: number }) {
  // y of (b - a) × (c - a) is (bz - az)(cx - ax) - (bx - ax)(cz - az): positive faces up.
  const up = (pb.z - pa.z) * (pc.x - pa.x) - (pb.x - pa.x) * (pc.z - pa.z) + (pc.z - pa.z) * (pd.x - pa.x) - (pc.x - pa.x) * (pd.z - pa.z);
  if (up >= 0) { out.tri(v0, v1, v2); out.tri(v0, v2, v3); } else { out.tri(v0, v2, v1); out.tri(v0, v3, v2); }
}
