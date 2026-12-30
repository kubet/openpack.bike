import {earcut} from './earcut';

// Exact ground roads. The painted masks (`WorldField.roadMask`, `streamMask`) hold distances at
// 2 m texels: an edge drawn from them bulges between texels, a union of two lines (two paths side
// by side) wavers, a lane narrower than a texel falls apart. Near the camera the ground shader
// instead measures the distance to the drawn surfaces themselves: per chunk, every drawn
// carriageway, path, cycle lane, sidewalk band, kerb return and road marking as primitives
// (straights and arcs of the drawn alignments, `alignment.ts`, with their half widths), binned
// into VEC_CELL cells and packed into one float texture. Per fragment the shader walks its cell's
// list: exact unions (round joins), crisp edges at any distance, markings that run on through
// joints and bends. A cell holding more than VEC_CAP primitives falls back to the masks, as does
// everything beyond VEC_NEAR (blended over VEC_BLEND).
//
// Texture layout (RGBA32UI, VEC_WIDTH texels wide): VEC_CELLS² cells, one texel each (first
// record, count, the surfaces the cell lies wholly inside of (low bits), paint count (upper bits)); then
// the records, one texel each, eight 16-bit fields, coordinates relative to the cell's centre in
// VEC_UNIT steps (±VEC_SPAN m; a primitive is clipped to its cell's neighbourhood):
//   code (type + 4 × surface + 64 × flags), ax, az, bx, bz, h0 (straight) or curvature (arc, a
//   half float: 1 / radius, positive turning from +x toward +z), h1 (straight) or h (arc), and the
//   dash phase at a (m, of DASH_EVERY; DIR_BACK flags it counting down along the primitive).
// A return (kerb return's asphalt): the kerbs' crossing h and the fillet circle's centre c
// (in place of a and b), its radius (for h0). A triangle: a, b and c (for h0, h1… as two fields
// each is too few: triangles store c in h0/h1 as coordinates).
/** Cell size (m), texture width, records per cell at most, and where the exact roads give way to
 *  the masks (m from the camera, over the blend). Every fragment by a road edge walks its cell's
 *  whole list, so the cell is small: 4 m cells list 24% fewer records per fragment than 8 m ones
 *  did, even with the longer reach that makes each list complete (worldField's VEC_REACH). */
export const VEC_CELL = 4, VEC_WIDTH = 256, VEC_CAP = 96, VEC_NEAR = 300, VEC_BLEND = 50;

/** What a primitive draws. Carriageway asphalt; paving (pedestrian ways, squares, sidewalk bands);
 *  unpaved tracks and paths; footpaths (grey asphalt); cycleways (red, under a carriageway where
 *  one crosses it); painted cycle lanes and tracks (red, over the carriageway); white paint. */
export const enum Surface { Carriageway = 0, Paving = 1, Unpaved = 2, Footpath = 3, Cycleway = 4, CycleLane = 5, Paint = 6 }
export const enum PrimType { Straight = 0, Arc = 1, Return = 2, Triangle = 3 }
/** Flags: square start / end (else round), dashed paint, the chain's distance runs backward along
 *  it, white edge lines along the surface's edges (footpaths, cycleways). */
export const enum PrimFlag { SquareStart = 1, SquareEnd = 2, Dashed = 4, DirBack = 8, EdgeLines = 16, InternalAB = 32, InternalBC = 64, InternalCA = 128 }

/** Dash rhythm of dashed paint (m): on of every period, as the markings geometry had it. */
export const DASH_EVERY = 10, DASH_ON = 4;
/** White edge lines along footpaths and cycleways: this far in from the edge, this wide (m). */
export const EDGE_IN = .15, EDGE_WIDTH = .12;

/** Fixed-point step of the records' coordinates and widths, and their reach from a cell's centre (m). */
export const VEC_UNIT = 1 / 1024, VEC_SPAN = 32;
/** Independently rounded triangle vertices can leave a sub-millimetre crack along
 * a shared edge. Only internal edges get this tolerance; exposed boundaries stay exact. */
export const VEC_JOIN_EPS = 2 * VEC_UNIT;
const fix = (v: number) => Math.max(0, Math.min(65535, Math.round(v / VEC_UNIT + 32768)));
const ufix = (v: number) => Math.max(0, Math.min(65535, Math.round(v / VEC_UNIT)));
/** IEEE half float bits of v (for an arc's curvature). */
export function halfBits(v: number): number {
  const f = new Float32Array([v]), i = new Uint32Array(f.buffer)[0], sign = (i >>> 16) & 0x8000, e = ((i >>> 23) & 0xff) - 127 + 15, m = i & 0x7fffff;
  if (e <= 0) return sign; if (e >= 31) return sign | 0x7c00;
  return sign | (e << 10) | Math.round(m / 8192);
}

/** One drawn primitive, chunk-local (m): a straight or arc from a to b (an arc turning by
 *  curvature k), half widths h0 → h1, or a kerb return / triangle (see above). */
export interface VecPrim { type: PrimType; surface: Surface; flags: number; ax: number; az: number; bx: number; bz: number; h0: number; h1: number; k?: number; cx?: number; cz?: number; u0: number }

export class VectorPacker {
  private readonly cells: number[][];
  private readonly prims: VecPrim[] = [];
  private readonly inside: Uint8Array;
  readonly cellsPerSide: number;
  constructor(size: number) { this.cellsPerSide = Math.round(size / VEC_CELL); this.cells = Array.from({ length: this.cellsPerSide ** 2 }, () => []); this.inside = new Uint8Array(this.cellsPerSide ** 2); }
  get count() { return this.prims.length; }
  /** A primitive reaching over the box (chunk-local, its drawn extent); with `near`, only into the
   *  cells whose centre it passes within `reach` of (plus the cell's half diagonal), so a long
   *  diagonal line is not listed in every cell of its box. With `inside`, a cell wholly deep inside
   *  it is flagged instead. */
  add(prim: VecPrim, minX: number, minZ: number, maxX: number, maxZ: number, near?: (x: number, z: number) => number, reach = 0, inside?: { surface: number; depth: number }) {
    const n = this.cellsPerSide, i0 = Math.max(0, Math.floor(minX / VEC_CELL)), i1 = Math.min(n - 1, Math.floor(maxX / VEC_CELL));
    const j0 = Math.max(0, Math.floor(minZ / VEC_CELL)), j1 = Math.min(n - 1, Math.floor(maxZ / VEC_CELL));
    if (i0 > i1 || j0 > j1) return;
    let id = -1;
    const half = VEC_CELL * Math.SQRT1_2, limit = reach + half;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const d = near ? near((i + .5) * VEC_CELL, (j + .5) * VEC_CELL) : 0;
      if (d > limit) continue;
      if (inside && d + half <= inside.depth - VEC_INSIDE) { this.inside[j * n + i] |= 1 << inside.surface; continue; }
      if (id < 0) { id = this.prims.length; this.prims.push(prim); }
      this.cells[j * n + i].push(id);
    }
  }
  /** The texture's texels (RGBA32UI, VEC_WIDTH wide) and its height; over-full cells marked. */
  pack(): { data: Uint32Array; height: number; overflow: number; max: number } {
    const n = this.cellsPerSide, tableRows = Math.ceil(n * n / VEC_WIDTH);
    // Once a whole cell is asphalt, its individual asphalt triangles/edges add
    // nothing. Keeping them could overflow a busy junction back to coarse masks.
    const cells=this.cells.map((list,c)=>this.inside[c]&1?list.filter(id=>this.prims[id].surface!==Surface.Carriageway):list);
    let entries = 0, overflow = 0, max = 0;
    for (const list of cells) { if (list.length > VEC_CAP) overflow++; else entries += list.length; max = Math.max(max, list.length); }
    const height = tableRows + Math.ceil(entries / VEC_WIDTH), data = new Uint32Array(VEC_WIDTH * Math.max(1, height) * 4);
    let next = 0;
    cells.forEach((list, c) => {
      if (list.length > VEC_CAP) { data[c * 4 + 1] = 0xffffffff; return; }
      // Paint records last: fragments inside the road need only these, not every nearby edge.
      const surfaces: number[] = [], marks: number[] = [];
      for (const id of list) (this.prims[id].surface >= Surface.CycleLane ? marks : surfaces).push(id);
      data[c * 4] = next; data[c * 4 + 1] = list.length; data[c * 4 + 2] = this.inside[c] | (marks.length << 8);
      const ox = ((c % n) + .5) * VEC_CELL, oz = (Math.floor(c / n) + .5) * VEC_CELL;
      for (const ids of [surfaces, marks]) for (const id of ids) { this.record(this.prims[id], ox, oz, data, (tableRows * VEC_WIDTH + next) * 4); next++; }
    });
    return { data, height: Math.max(1, height), overflow, max };
  }
  /** A primitive's record for the cell centred at (ox, oz): a straight clipped to the cell's
   *  neighbourhood (its cut ends lie beyond anything they could draw in the cell). */
  private record(p: VecPrim, ox: number, oz: number, out: Uint32Array, at: number) {
    let { ax, az, bx, bz, h0, h1, u0 } = p;
    if (p.type === PrimType.Straight) {
      const lim = VEC_CELL / 2 + Math.max(h0, h1) + 2, dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz) || 1e-9;
      // Liang–Barsky against the box round the cell's centre.
      let t0 = 0, t1 = 1;
      for (const [q, pp] of [[-dx, ax - (ox - lim)], [dx, ox + lim - ax], [-dz, az - (oz - lim)], [dz, oz + lim - az]] as const) {
        if (Math.abs(q) < 1e-12) continue;
        const r = pp / q;
        if (q < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r);
      }
      if (t1 > t0 && (t0 > 0 || t1 < 1)) {
        const nh0 = h0 + (h1 - h0) * t0, nh1 = h0 + (h1 - h0) * t1, back = (p.flags & PrimFlag.DirBack) ? -1 : 1;
        u0 += back * t0 * len;
        const f = p.flags & ~((t0 > 0 ? PrimFlag.SquareStart : 0) | (t1 < 1 ? PrimFlag.SquareEnd : 0));
        [ax, az, bx, bz, h0, h1] = [ax + dx * t0, az + dz * t0, ax + dx * t1, az + dz * t1, nh0, nh1];
        out[at] = code(p.type, p.surface, f) | (fix(ax - ox) << 16);
      } else out[at] = code(p.type, p.surface, p.flags) | (fix(ax - ox) << 16);
    } else out[at] = code(p.type, p.surface, p.flags) | (fix(ax - ox) << 16);
    out[at + 1] = fix(az - oz) | (fix(bx - ox) << 16);
    const phase = Math.round(((u0 % DASH_EVERY) + DASH_EVERY) % DASH_EVERY / DASH_EVERY * 65535);
    if (p.type === PrimType.Straight) { out[at + 2] = fix(bz - oz) | (ufix(h0) << 16); out[at + 3] = ufix(h1) | (phase << 16); }
    else if (p.type === PrimType.Arc) { out[at + 2] = fix(bz - oz) | (halfBits(p.k!) << 16); out[at + 3] = ufix(h0) | (phase << 16); }
    else if (p.type === PrimType.Return) { out[at + 2] = fix(bz - oz) | (ufix(h0) << 16); out[at + 3] = 0; }
    else { out[at + 2] = fix(bz - oz) | (fix(p.cx! - ox) << 16); out[at + 3] = fix(p.cz! - oz); }
  }
}

/** The same polygon as a kerb return, with only its outer edges antialiased.
 *  Internal triangulation edges are not grass edges. Split long triangles before
 *  packing so their vertices fit the cell-relative fixed-point coordinates. */
export function addVectorPolygon(pack:VectorPacker,poly:number[],surface:Surface,reach=.6,joined:boolean|"all"=false){
  type Point=[number,number];
  const clean:number[]=[];
  for(let i=0;i<poly.length;i+=2)if(!clean.length||Math.hypot(poly[i]-clean[clean.length-2],poly[i+1]-clean[clean.length-1])>1e-6)clean.push(poly[i],poly[i+1]);
  if(clean.length>=4&&Math.hypot(clean[0]-clean[clean.length-2],clean[1]-clean[clean.length-1])<1e-6)clean.length-=2;
  // Millimetre jitter along an otherwise straight boundary creates needle
  // triangles whose winding can reverse in fixed-point storage. Remove only
  // intermediate collinear points, keeping corners and the radial origin.
  for(let i=2;clean.length>6&&i<clean.length;){
    const j=(i+2)%clean.length,ax=clean[i-2],az=clean[i-1],dx=clean[j]-ax,dz=clean[j+1]-az,l2=dx*dx+dz*dz,t=((clean[i]-ax)*dx+(clean[i+1]-az)*dz)/(l2||1);
    if(t>=0&&t<=1&&Math.abs(dx*(clean[i+1]-az)-dz*(clean[i]-ax))<=VEC_JOIN_EPS*Math.sqrt(l2)){clean.splice(i,2);i=Math.max(2,i-2);}else i+=2;
  }
  if(clean.length<6)return;poly=clean;
  // Straight network strips are rectangles. Keep their exact signed distance
  // (and one record per cell), rather than triangulating a long narrow surface.
  if(poly.length===8&&!joined){
    const ax=(poly[0]+poly[6])/2,az=(poly[1]+poly[7])/2,bx=(poly[2]+poly[4])/2,bz=(poly[3]+poly[5])/2;
    const dx=bx-ax,dz=bz-az,l=Math.hypot(dx,dz),wx=poly[0]-poly[6],wz=poly[1]-poly[7],h=Math.hypot(wx,wz)/2;
    if(l>0&&Math.abs(wx-(poly[2]-poly[4]))<VEC_UNIT&&Math.abs(wz-(poly[3]-poly[5]))<VEC_UNIT&&Math.abs(wx*dx+wz*dz)<VEC_UNIT*l){
      const near=(x:number,z:number)=>{const t=Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/(l*l)));return Math.hypot(x-ax-dx*t,z-az-dz*t);};
      pack.add({type:PrimType.Straight,surface,flags:PrimFlag.SquareStart|PrimFlag.SquareEnd,ax,az,bx,bz,h0:h,h1:h,u0:0},Math.min(ax,bx)-h-reach,Math.min(az,bz)-h-reach,Math.max(ax,bx)+h+reach,Math.max(az,bz)+h+reach,near,h+reach);
      return;
    }
  }
  // On triangles the low three bits mark joins to neighbouring road surfaces;
  // the high bits also hide triangulation edges, which need no overlap.
  const AB=PrimFlag.InternalAB,BC=PrimFlag.InternalBC,CA=PrimFlag.InternalCA;
  const emit=(a:Point,b:Point,c:Point,flags:number)=>{
    // An all-asphalt infill laps across subdivision edges too. Restricting the
    // lap to its original boundary clips it at every thin triangle's diagonal.
    if(joined==="all")flags|=AB|BC|CA|7;
    if(Math.abs((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]))<1e-6)return;
    if(Math.max(Math.hypot(a[0]-b[0],a[1]-b[1]),Math.hypot(b[0]-c[0],b[1]-c[1]),Math.hypot(c[0]-a[0],c[1]-a[1]))>VEC_SPAN-VEC_CELL-reach){
      const mid=(p:Point,q:Point):Point=>[(p[0]+q[0])/2,(p[1]+q[1])/2],ab=mid(a,b),bc=mid(b,c),ca=mid(c,a);
      emit(a,ab,ca,(flags&(AB|1))|BC|(flags&(CA|4)));emit(ab,b,bc,(flags&(AB|1))|(flags&(BC|2))|CA);
      emit(ca,bc,c,AB|(flags&(BC|2))|(flags&(CA|4)));emit(ab,bc,ca,AB|BC|CA);return;
    }
    const winding=Math.sign((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]));
    const near=(x:number,z:number)=>{
      let d=Infinity,inside=true;const points=[a,b,c];
      for(let i=0;i<3;i++){
        const p=points[i],q=points[(i+1)%3],dx=q[0]-p[0],dz=q[1]-p[1],side=winding*(dx*(z-p[1])-dz*(x-p[0]));
        // Test the square cell, not only its bounding circle. Thin junction
        // triangles otherwise occupy many neighbouring cells they cannot draw in.
        if(side< -VEC_CELL/2*(Math.abs(dx)+Math.abs(dz))-reach*Math.hypot(dx,dz))return Infinity;
        const t=Math.max(0,Math.min(1,((x-p[0])*dx+(z-p[1])*dz)/(dx*dx+dz*dz||1)));
        d=Math.min(d,Math.hypot(x-p[0]-dx*t,z-p[1]-dz*t));inside&&=side>=0;
      }
      return inside?-d:d;
    };
    pack.add({type:PrimType.Triangle,surface,flags,ax:a[0],az:a[1],bx:b[0],bz:b[1],cx:c[0],cz:c[1],h0:0,h1:0,u0:0},Math.min(a[0],b[0],c[0])-reach,Math.min(a[1],b[1],c[1])-reach,Math.max(a[0],b[0],c[0])+reach,Math.max(a[1],b[1],c[1])+reach,near,reach,surface===Surface.Carriageway?{surface,depth:0}:undefined);
  };
  // A junction sector's first vertex is its origin: its two radial edges meet
  // existing asphalt. Slivers along curved arms join asphalt on every edge.
   const triangles=earcut(poly),edges=new Map<string,number>(),key=(a:number,b:number)=>a<b?`${a},${b}`:`${b},${a}`;
   // Ear clipping can skip collinear polygon vertices. Index adjacency then
   // mislabels an exposed asphalt join as an internal edge and leaves a green seam.
   for(let i=0;i<triangles.length;i+=3)for(let e=0;e<3;e++){const k=key(triangles[i+e],triangles[i+(e+1)%3]);edges.set(k,(edges.get(k)??0)+1);}
   const edgeFlags=(a:number,b:number,edge:number)=>edges.get(key(a,b))===2?AB<<edge:joined&&(joined==="all"||a===0||b===0)?(AB|1)<<edge:0;
  for(let i=0;i<triangles.length;i+=3){
    const a=triangles[i],b=triangles[i+1],c=triangles[i+2],point=(j:number):Point=>[poly[j*2],poly[j*2+1]];
    emit(point(a),point(b),point(c),edgeFlags(a,b,0)|edgeFlags(b,c,1)|edgeFlags(c,a,2));
  }
}

/** A cell farther than this inside a surface's edge is flagged as inside it instead of listing it (m). */
export const VEC_INSIDE = 1;
/** Record code. */
export const code = (type: PrimType, surface: Surface, flags = 0) => type + 4 * surface + 64 * flags;

/** Arcs are split into pieces at most this long (m), so a record never reaches far from its cell. */
export const VEC_ARC_PIECE = 8;

/**
 * What the ground shader reads at chunk-local (x, z) (`worldMaterials.ts`, `groundVectors`), for
 * tests and probes: per surface the least signed distance (m, negative inside; Infinity for none,
 * −MASK_RANGE where the cell lies wholly inside), and white paint's coverage for pixels `px` m
 * wide. Null where the cell is over its cap (the masks draw it).
 */
export function sampleVectors(data: Uint32Array, x: number, z: number, px = .01, size = 512): { car: number; pave: number; dirt: number; foot: number; way: number; lane: number; paint: number } | null {
  const n = Math.round(size / VEC_CELL), tableRows = Math.ceil(n * n / VEC_WIDTH), ci = Math.min(n - 1, Math.max(0, Math.floor(z / VEC_CELL))) * n + Math.min(n - 1, Math.max(0, Math.floor(x / VEC_CELL)));
  if (data[ci * 4 + 1] === 0xffffffff) return null;
  const start = data[ci * 4], count = data[ci * 4 + 1], inside = data[ci * 4 + 2];
  const px0 = x - ((ci % n) + .5) * VEC_CELL, pz0 = z - (Math.floor(ci / n) + .5) * VEC_CELL;
  const out = { car: (inside & 1) ? -4 : Infinity, pave: Infinity, dirt: Infinity, foot: Infinity, way: Infinity, lane: Infinity, paint: 0 };
  const xy = (lo: number, hi: number) => [lo * VEC_UNIT - 32, hi * VEC_UNIT - 32];
  const half = (bits: number) => { const s = bits & 0x8000 ? -1 : 1, e = (bits >> 10) & 31, m = bits & 1023; return e === 0 ? s * m * 2 ** -24 : s * (1 + m / 1024) * 2 ** (e - 15); };
  for (let i = 0; i < count; i++) {
    const k = (tableRows * VEC_WIDTH + start + i) * 4, r = [data[k], data[k + 1], data[k + 2], data[k + 3]];
    const code = r[0] & 0xffff, type = code & 3, surf = (code >> 2) & 15, flags = code >> 6;
    const [ax, az] = xy(r[0] >>> 16, r[1] & 0xffff), [bx, bz] = xy(r[1] >>> 16, r[2] & 0xffff), phase = (r[3] >>> 16) * DASH_EVERY / 65535;
    let d: number, along = 0;
    if (type === PrimType.Straight) {
      const ex = bx - ax, ez = bz - az, len = Math.max(Math.hypot(ex, ez), 1e-5), ux = ex / len, uz = ez / len, h0 = (r[2] >>> 16) * VEC_UNIT, h1 = (r[3] & 0xffff) * VEC_UNIT;
      const tl = (px0 - ax) * ux + (pz0 - az) * uz, tc = Math.max(0, Math.min(len, tl)), h = h0 + (h1 - h0) * tc / len;
      d = Math.hypot(px0 - ax - ux * tc, pz0 - az - uz * tc) - h;
      const across = Math.abs(ux * (pz0 - az) - uz * (px0 - ax));
      if ((flags & PrimFlag.SquareStart) && tl < 0) d = Math.max(across - h, -tl);
      if ((flags & PrimFlag.SquareEnd) && tl > len) d = Math.max(across - h, tl - len);
      along = tc;
    } else if (type === PrimType.Arc) {
      const kk = half(r[2] >>> 16), h = (r[3] & 0xffff) * VEC_UNIT, rr = 1 / Math.abs(kk), sg = Math.sign(kk), chx = bx - ax, chz = bz - az, hc = Math.hypot(chx, chz) / 2, cl = 2 * hc || 1;
      const off = Math.sqrt(Math.max(rr * rr - hc * hc, 0)), cx = (ax + bx) / 2 + sg * -chz / cl * off, cz = (az + bz) / 2 + sg * chx / cl * off;
      const vx = px0 - cx, vz = pz0 - cz, vax = ax - cx, vaz = az - cz, vbx = bx - cx, vbz = bz - cz;
      const within = sg * (vax * vz - vaz * vx) >= 0 && sg * (vx * vbz - vz * vbx) >= 0;
      d = within ? Math.abs(Math.hypot(vx, vz) - rr) - h : Math.min(Math.hypot(px0 - ax, pz0 - az), Math.hypot(px0 - bx, pz0 - bz)) - h;
      if (within) along = Math.atan2(vax * vz - vaz * vx, vax * vx + vaz * vz) * sg * rr;
    } else if (type === PrimType.Return) {
      const rr = (r[2] >>> 16) * VEC_UNIT, vx = px0 - bx, vz = pz0 - bz;
      let nx = ax - bx, nz = az - bz; const dist = Math.max(Math.hypot(nx, nz), 1e-4); nx /= dist; nz /= dist;
      const cb = Math.min(1, rr / dist), sb = Math.sqrt(1 - cb * cb), ua = [nx * cb - nz * sb, nx * sb + nz * cb], ub = [nx * cb + nz * sb, nz * cb - nx * sb];
      d = Math.max(rr - Math.hypot(vx, vz), rr * cb - (vx * nx + vz * nz), Math.max(vx * ua[0] + vz * ua[1], vx * ub[0] + vz * ub[1]) - rr) - .15;
    } else {
      const [cx, cz] = xy(r[2] >>> 16, r[3] & 0xffff), P = [[ax, az], [bx, bz], [cx, cz]];
      let dd = Infinity, outer = 4, outside = false, lapped = false;
      const winding=Math.sign((bx-ax)*(cz-az)-(bz-az)*(cx-ax));
      // A thin join can collapse when packed to millimetres. With no winding every
      // point would pass its inside test, painting the entire 8 m lookup cell.
      if(!winding)continue;
      for (let e = 0; e < 3; e++) {
        const [p0,p1]=[P[e],P[(e+1)%3]],ex=p1[0]-p0[0],ez=p1[1]-p0[1],t=Math.max(0,Math.min(1,((px0-p0[0])*ex+(pz0-p0[1])*ez)/(ex*ex+ez*ez||1)));
        const distance=Math.hypot(px0-p0[0]-ex*t,pz0-p0[1]-ez*t),side=ex*(pz0-p0[1])-ez*(px0-p0[0]);
        const internal=!!(flags&(PrimFlag.InternalAB<<e));
        dd=Math.min(dd,distance);if(!internal)outer=Math.min(outer,distance);
        const join=!!(flags&(1<<e));
        lapped ||= winding*side<0&&join;
        outside ||= winding*side < -(join ? .15 : internal ? VEC_JOIN_EPS : 0)*Math.hypot(ex,ez);
      }
      d = outside ? dd : lapped ? dd-.15 : -outer;
    }
    if (surf === Surface.Carriageway) out.car = Math.min(out.car, d);
    else if (surf === Surface.Paving) out.pave = Math.min(out.pave, d);
    else if (surf === Surface.Unpaved) out.dirt = Math.min(out.dirt, d);
    else if (surf === Surface.Footpath) out.foot = Math.min(out.foot, d);
    else if (surf === Surface.Cycleway) out.way = Math.min(out.way, d);
    else if (surf === Surface.CycleLane) out.lane = Math.min(out.lane, d);
    else {
      let cover = Math.max(0, Math.min(1, .5 - d / px));
      if (flags & PrimFlag.Dashed) { const m = (((phase + (flags & PrimFlag.DirBack ? -along : along)) % DASH_EVERY) + DASH_EVERY) % DASH_EVERY; cover *= Math.max(0, Math.min(1, (DASH_ON - m) / px + .5)) * Math.max(0, Math.min(1, m / px + .5)); }
      out.paint = Math.max(out.paint, cover);
    }
  }
  return out;
}
