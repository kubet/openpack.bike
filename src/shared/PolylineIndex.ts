/** Worker-safe XZ segment BVH with interpolated elevation and route station. */
export interface PolylinePoint { x: number; y: number; z: number }
export interface NearestRoadPoint {
  distanceSq: number; x: number; y: number; z: number; s: number; segment: number; t: number;
}
interface Node { minX: number; minZ: number; maxX: number; maxZ: number; start: number; end: number; left: number; right: number }
export const makeNearestRoadPoint = (): NearestRoadPoint => ({ distanceSq: Infinity, x: 0, y: 0, z: 0, s: 0, segment: -1, t: 0 });

export class PolylineIndex {
  private nodes: Node[] = [];
  private order: Uint32Array;
  private station: Float64Array;
  private inverseXZ: Float64Array;
  private stack: number[] = [];
  private stationScale = 1;
  readonly count: number;

  constructor(readonly points: readonly PolylinePoint[], routeLength?: number) {
    this.count = Math.max(0, points.length - 1);
    this.order = Uint32Array.from({ length: this.count }, (_, index) => index);
    this.station = new Float64Array(this.count + 1);
    this.inverseXZ = new Float64Array(this.count);
    for (let i = 0; i < this.count; i++) {
      const a = points[i], b = points[i + 1];
      const x = b.x-a.x, y = b.y-a.y, z = b.z-a.z;
      this.station[i + 1] = this.station[i] + Math.hypot(x,y,z);
      this.inverseXZ[i] = x*x+z*z > 1e-16 ? 1/(x*x+z*z) : 0;
    }
    if (routeLength && this.station[this.count] > 0) this.stationScale = routeLength / this.station[this.count];
    if (this.count) this.build(0, this.count);
  }

  private build(start: number, end: number): number {
    const node: Node = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity, start, end, left: -1, right: -1 };
    for (let j = start; j < end; j++) {
      const i = this.order[j], a = this.points[i], b = this.points[i + 1];
      node.minX = Math.min(node.minX,a.x,b.x); node.maxX = Math.max(node.maxX,a.x,b.x);
      node.minZ = Math.min(node.minZ,a.z,b.z); node.maxZ = Math.max(node.maxZ,a.z,b.z);
    }
    const id = this.nodes.length; this.nodes.push(node);
    if (end-start <= 8) return id;
    const axis = node.maxX-node.minX >= node.maxZ-node.minZ ? "x" : "z";
    this.order.subarray(start,end).sort((a,b) => this.points[a][axis]+this.points[a+1][axis]-this.points[b][axis]-this.points[b+1][axis]);
    const mid = (start+end) >>> 1;
    node.left = this.build(start,mid); node.right = this.build(mid,end);
    return id;
  }

  private distanceToNode(node: Node, x: number, z: number): number {
    const dx = Math.max(node.minX-x,0,x-node.maxX), dz = Math.max(node.minZ-z,0,z-node.maxZ);
    return dx*dx+dz*dz;
  }

  /** Nearest point; with `minGap`, only on road at least that far along the route from station `awayFrom`
   *  (another pass of the same route). */
  nearest(x: number, z: number, out: NearestRoadPoint = makeNearestRoadPoint(), maxDistance = Infinity, awayFrom = 0, minGap = 0): NearestRoadPoint {
    out.distanceSq = Infinity; out.segment = -1; out.x = out.y = out.z = out.s = out.t = 0;
    if (!this.count) return out;
    let best = maxDistance*maxDistance;
    const stack = this.stack; stack.length = 0; stack.push(0);
    while (stack.length) {
      const node = this.nodes[stack.pop()!];
      if (this.distanceToNode(node,x,z) > best) continue;
      if (node.left >= 0) {
        const left = this.distanceToNode(this.nodes[node.left],x,z), right = this.distanceToNode(this.nodes[node.right],x,z);
        if (left < right) { if (right <= best) stack.push(node.right); if (left <= best) stack.push(node.left); }
        else { if (left <= best) stack.push(node.left); if (right <= best) stack.push(node.right); }
        continue;
      }
      for (let j = node.start; j < node.end; j++) {
        const i = this.order[j], a = this.points[i], b = this.points[i+1];
        if (minGap > 0) {
          const total = this.station[this.count]*this.stationScale, s0 = this.station[i]*this.stationScale, s1 = this.station[i+1]*this.stationScale;
          const from = Math.abs(s0-awayFrom), to = Math.abs(s1-awayFrom);
          if ((awayFrom >= s0 && awayFrom <= s1) || Math.min(from, total-from) < minGap || Math.min(to, total-to) < minGap) continue;
        }
        const dx = b.x-a.x, dz = b.z-a.z;
        const t = Math.max(0,Math.min(1,((x-a.x)*dx+(z-a.z)*dz)*this.inverseXZ[i]));
        const qx = a.x+dx*t, qz = a.z+dz*t;
        const d = (qx-x)**2+(qz-z)**2;
        if (d > best || (d === best && out.segment >= 0 && i >= out.segment)) continue;
        best = d; out.distanceSq = d; out.x = qx; out.z = qz; out.y = a.y+(b.y-a.y)*t;
        out.s = (this.station[i]+(this.station[i+1]-this.station[i])*t)*this.stationScale;
        out.segment = i; out.t = t;
      }
    }
    return out;
  }

  inBounds(minX: number, minZ: number, maxX: number, maxZ: number): number[] {
    const result: number[] = [];
    if (!this.count) return result;
    const stack = this.stack; stack.length = 0; stack.push(0);
    while (stack.length) {
      const node = this.nodes[stack.pop()!];
      if (node.maxX < minX || node.minX > maxX || node.maxZ < minZ || node.minZ > maxZ) continue;
      if (node.left >= 0) { stack.push(node.left,node.right); continue; }
      for (let j = node.start; j < node.end; j++) {
        const i = this.order[j], a = this.points[i], b = this.points[i+1];
        if (Math.max(a.x,b.x) >= minX && Math.min(a.x,b.x) <= maxX && Math.max(a.z,b.z) >= minZ && Math.min(a.z,b.z) <= maxZ) result.push(i);
      }
    }
    return result;
  }
}
