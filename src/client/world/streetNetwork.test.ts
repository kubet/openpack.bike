import { expect, test } from "bun:test";
import { RoadKind } from "@shared/routeWorld";
import { buildNetwork, buildNetworkIn, emitNetwork, KERB_HEIGHT, KERB_STRIP, raisedIndex, steadyBands, type Band, type MeshSink, type NetworkContext, type NetworkLine } from "./streetNetwork";

/** A straight line of `kind` from (ax, az) to (bx, bz) in 4 m steps, `half` wide, `walk` m sidewalks both sides. */
function line(ax: number, az: number, bx: number, bz: number, half: number, walk: number | null, kind = RoadKind.Tertiary): NetworkLine {
  const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 4)), x: number[] = [], z: number[] = [], bands: (Band | null)[] = [];
  for (let i = 0; i <= n; i++) { x.push(ax + (bx - ax) * i / n); z.push(az + (bz - az) * i / n); }
  for (let i = 0; i < n; i++) { const b = walk ? { to: walk, track: 0, verge: 0 } : null; bands.push(b, b); }
  return { x, z, half: x.map(() => half), kind, bands };
}
const window = { minX: -200, minZ: -200, maxX: 200, maxZ: 200 };
/** Collects triangles; tops are those with an upward normal. */
function sink() {
  const p: number[] = [], n: number[] = [], e: number[] = [], tris: number[] = [];
  const out: MeshSink = { vertex: (x, y, z, nx, ny, nz, _r, _g, _b, e0 = 0, e1 = 0, e2 = 0) => { p.push(x, y, z); n.push(nx, ny, nz); e.push(e0, e1, e2); return p.length / 3 - 1; }, tri: (a, b, c) => { tris.push(a, b, c); } };
  return { out, p, n, e, tris };
}
const flat: NetworkContext = { ground: () => 0, normal: () => [0, 1, 0], obstacle: () => Infinity, owns: () => true, raised: () => true };

test("a collapsed corner fan does not mark its whole grid cell as sidewalk",()=>{
  const raised=raisedIndex({triangles:1,bands:1,corners:1,footprints:[[1,1,5,1,3,4,3,4]]});
  expect(raised(3,2)).toBe(true);expect(raised(10,10)).toBe(false);
});

test("junction infill removes neighbouring raised bands from the finished asphalt",()=>{
  const net=buildNetwork([line(-60,0,60,0,3.25,3.2)],window);
  net.returns.push([10,3.25,20,3.25,20,6,10,6]);
  const m=sink(),raised=raisedIndex(emitNetwork(net,flat,m.out));
  expect(raised(15,4)).toBe(false);expect(coverCount(m,15,4)).toBe(0);
  expect(raised(25,4)).toBe(true);
});
/** Top triangles covering (x, z) (their count; 2+ means overlapping bands). */
function coverCount(m: ReturnType<typeof sink>, x: number, z: number): number {
  let count = 0;
  for (let t = 0; t < m.tris.length; t += 3) {
    const [a, b, c] = [m.tris[t], m.tris[t + 1], m.tris[t + 2]];
    if (m.n[a * 3 + 1] < .5) continue;
    const ax = m.p[a * 3], az = m.p[a * 3 + 2], bx = m.p[b * 3], bz = m.p[b * 3 + 2], cx = m.p[c * 3], cz = m.p[c * 3 + 2];
    const d1 = (x - bx) * (az - bz) - (ax - bx) * (z - bz), d2 = (x - cx) * (bz - cz) - (bx - cx) * (z - cz), d3 = (x - ax) * (cz - az) - (cx - ax) * (z - az);
    // Strictly inside (a point on an edge two triangles share is not an overlap).
    if ((d1 > 1e-9 && d2 > 1e-9 && d3 > 1e-9) || (d1 < -1e-9 && d2 < -1e-9 && d3 < -1e-9)) count++;
  }
  return count;
}

test("a crossroads: four rounded kerb returns, bands that never overlap and never stand on a carriageway", () => {
  // Two tertiaries (6.5 m) crossing at the origin, split there (four edges, one node), 3.2 m sidewalks.
  const lines = [line(0, 0, 80, 0, 3.25, 3.2), line(0, 0, -80, 0, 3.25, 3.2), line(0, 0, 0, 80, 3.25, 3.2), line(0, 0, 0, -80, 3.25, 3.2)];
  const net = buildNetwork(lines, window), m = sink();
  expect(net.corners.filter(c => c.fillet).length).toBe(4);
  // Each return rounds its corner: it passes inside the square corner, clear of both carriageways.
  for (const c of net.corners) if (c.fillet) for (let k = 0; k < c.x.length; k++) expect(Math.min(Math.abs(c.x[k]), Math.abs(c.z[k]))).toBeGreaterThan(3.2);
  const q = net.corners[0], mid = Math.floor(q.x.length / 2);
  expect(Math.hypot(Math.abs(q.x[mid]) - 3.25, Math.abs(q.z[mid]) - 3.25)).toBeGreaterThan(1);
  emitNetwork(net, flat, m.out);
  // Tops: on the sidewalks exactly once, nowhere on the carriageways (nor the junction), none twice.
  for (let x = -40.13; x <= 40; x += .7) for (let z = -40.07; z <= 40; z += .7) {
    const covered = coverCount(m, x, z);
    expect(covered).toBeLessThanOrEqual(1);
    if (Math.abs(x) < 3.15 || Math.abs(z) < 3.15) expect(covered).toBe(0);
  }
  expect(coverCount(m, 20.3, 5.1)).toBe(1); expect(coverCount(m, -5.1, -20.3)).toBe(1);
  // Heights: tops at the kerb height, faces down below the ground.
  let low = Infinity, high = -Infinity;
  for (let i = 0; i < m.p.length; i += 3) { low = Math.min(low, m.p[i + 1]); high = Math.max(high, m.p[i + 1]); }
  expect(high).toBeCloseTo(KERB_HEIGHT, 6); expect(low).toBeLessThan(0);
});

test("a side street ending on a street's centre line joins it at a T; one ending a few metres short too; both corners rounded", () => {
  // A main street runs east along z = 0 (half 4.5 m, 3.6 m sidewalks); one side street ends on
  // its centre line, another 2 m short of its kerb.
  const main = line(-80, 0, 80, 0, 4.5, 3.6, RoadKind.Secondary);
  const net = buildNetwork([main, line(-30, 60, -30, 0, 3, 2.8, RoadKind.Minor), line(30, -60, 30, -6.5, 3, 2.8, RoadKind.Minor)], window);
  // Both joins split the main street: five edges; two rounded returns at each T.
  expect(net.edges.length).toBe(5);
  expect(net.corners.filter(c => c.fillet).length).toBe(4);
  const m = sink(), stats = emitNetwork(net, flat, m.out), raised = raisedIndex(stats);
  // The main street's sidewalks run on both sides (broken only by the side street's mouth), the
  // side streets' too; the band turns the corner round the return.
  expect(raised(0.1, 6.3)).toBe(true); expect(raised(0.1, -6.3)).toBe(true);
  expect(raised(-30, 6.3)).toBe(false); expect(raised(-30 + 3 + 1.4, 12)).toBe(true); expect(raised(30 - 3 - 1.4, -12)).toBe(true);
  expect(raised(-30 + 3 + 1.4, 6.3)).toBe(true);
  // No band on either carriageway, none twice.
  for (let x = -45.1; x <= 45; x += .6) for (let z = -20.1; z <= 20; z += .6) {
    const covered = coverCount(m, x, z);
    expect(covered).toBeLessThanOrEqual(1);
    if (Math.abs(z) < 4.4 || (Math.abs(x + 30) < 2.9 && z > 4.6) || (Math.abs(x - 30) < 2.9 && z < -4.6)) expect(covered).toBe(0);
  }
});

test("parallel carriageways: a wide median keeps its kerbs, a narrow sliver becomes asphalt", () => {
  // Two carriageways (7 m) with 6 m of ground between their kerbs, and two with 1.5 m.
  const a = line(-60, 0, 60, 0, 3.5, 3.6, RoadKind.Secondary), b = line(-60, 13, 60, 13, 3.5, 3.6, RoadKind.Secondary);
  const c = line(-60, 100, 60, 100, 3.5, 3.6, RoadKind.Secondary), d = line(-60, 108.5, 60, 108.5, 3.5, 3.6, RoadKind.Secondary);
  const m = sink(), stats = emitNetwork(buildNetwork([a, b, c, d], { minX: -200, minZ: -200, maxX: 200, maxZ: 200 }), flat, m.out), raised = raisedIndex(stats);
  // The median (6 m of ground): a kerb strip each side, the middle unraised.
  expect(raised(.3, 3.5 + KERB_STRIP / 2)).toBe(true); expect(raised(.3, 6.5)).toBe(false); expect(raised(.3, 13 - 3.5 - KERB_STRIP / 2)).toBe(true);
  // The outer sides keep full sidewalks.
  expect(raised(.3, -3.5 - 3)).toBe(true); expect(raised(.3, 13 + 3.5 + 3)).toBe(true);
  // The 1.5 m sliver has no raised strip or pointed island left between the carriageways.
  expect(raised(.3, 104.25)).toBe(false);
  for (let x = -20.1; x <= 20; x += .9) expect(coverCount(m, x, 104.25 + .3)).toBe(0);
});

test("an enclosed duplicate junction arm cannot break the outer kerbs",()=>{
  const duplicate:NetworkLine={x:[0,5,10],z:[0,.5,0],half:[2.1,2.1,2.1],kind:RoadKind.Minor,bands:Array(4).fill({to:1,track:0,verge:0})};
  const net=buildNetwork([line(-20,0,0,0,3.25,1),line(0,0,10,0,3.25,1),duplicate,line(10,0,30,0,3.25,1)],window),m=sink();
  emitNetwork(net,flat,m.out);
  expect(net.edges).toHaveLength(1);
  for(let x=-15.13;x<25;x+=2)for(const z of [-3.41,3.41])expect(coverCount(m,x,z)).toBe(1);
  expect(net.fills).toHaveLength(0);
});

test("nearby T projections form one crossing without raised fragments in its lanes",()=>{
  const net=buildNetwork([line(-40,0,40,0,3.25,2),line(-.9,-40,-.9,-4,3.25,2),line(.9,40,.9,4,3.25,2)],window),m=sink();
  emitNetwork(net,flat,m.out);
  for(let x=-2.2;x<=2.2;x+=.37)for(let z=-8;z<=8;z+=.43)expect(coverCount(m,x,z)).toBe(0);
  for(let x=-20;x<=20;x+=2)expect(coverCount(m,x,.1)).toBe(0);
  expect(net.corners.filter(c=>c.fillet)).toHaveLength(4);
});

test("a short frontage cannot classify an open verge as a traffic island",()=>{
  const net=buildNetwork([line(-3,0,3,0,3.5,4),line(-50,13,50,13,3.5,4)],window);
  emitNetwork(net,flat,sink().out);
  expect(net.fills).toHaveLength(0);
});

test("an open urban median keeps its exposed kerbs without closing road ends",()=>{
  const net=buildNetwork([line(-60,0,60,0,3.5,null),line(-60,13,60,13,3.5,null)],window),m=sink();
  emitNetwork(net,{...flat,kerbed:()=>true},m.out);
  for(let x=-20.13;x<20;x+=1.17){expect(coverCount(m,x,3.65)).toBe(1);expect(coverCount(m,x,9.35)).toBe(1);expect(coverCount(m,x,6.5)).toBe(0);}
  expect(coverCount(m,60.1,.1)).toBe(0);
  const country=sink();emitNetwork(buildNetwork([line(-60,0,60,0,3.5,null)],window),{...flat,kerbed:()=>false},country.out);
  expect(country.tris).toHaveLength(0);
});

test("a connecting path lowers the sidewalk edge instead of adding a detached slab",()=>{
  const net=buildNetwork([line(0,0,100,0,3,2)],window),m=sink();
  emitNetwork(net,{...flat,paths:[{x:[50,50],z:[10,0],half:1}]},m.out);
  const heights=(x:number,z:number)=>m.p.filter((_,i)=>i%3===1&&Math.abs(m.p[i-1]-x)<.001&&Math.abs(m.p[i+1]-z)<.001);
  expect(Math.max(...heights(49,5))).toBeLessThan(.03);
  expect(Math.max(...heights(49,3))).toBeCloseTo(KERB_HEIGHT,4);
  for(let x=47;x<=53;x+=.31)expect(coverCount(m,x,5.5)).toBe(0);
});

test("a closed splitter island keeps one continuous kerb rather than per-arm fragments",()=>{
  const net=buildNetwork([line(0,0,32,0,2,1),line(32,0,16,25,2,1),line(16,25,0,0,2,1)],window),m=sink();
  emitNetwork(net,flat,m.out);
  let checked=0;
  for(const e of net.edges)for(const side of [0,1] as const){
    if(!e.island?.[side])continue;
    const k=e.kerb[side],[lo,hi]=e.trim[side];
    for(let i=1;i<k.s.length;i++)if(k.s[i-1]>lo+.1&&k.s[i]<hi-.1){
      const x=(k.x[i-1]+k.x[i])/2+(k.nx[i-1]+k.nx[i])*.1,z=(k.z[i-1]+k.z[i])/2+(k.nz[i-1]+k.nz[i])*.1;
      expect(coverCount(m,x,z)).toBe(1);checked++;
    }
  }
  expect(checked).toBeGreaterThan(3);
  expect(net.fills).toHaveLength(0);
});

test("metadata splits in merging carriageways do not break their rounded junction", () => {
  // Same streets, cut into pieces (some reversed) where map attributes or the ridden section change.
  const net = buildNetwork([line(0, 0, 12, 0, 3.5, 3.6), line(60, 0, 12, 0, 3.5, 3.6), line(60, 0, 100, 0, 3.5, 3.6), line(0, 0, 12, 3, 3.5, 3.6), line(100, 25, 12, 3, 3.5, 3.6)], window);
  emitNetwork(net, flat, sink().out);
  const inside = (p: number[], x: number, z: number) => {
    let hit = false;
    for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
      if ((p[i + 1] > z) !== (p[j + 1] > z) && x < p[i] + (z - p[i + 1]) * (p[j] - p[i]) / (p[j + 1] - p[i + 1])) hit = !hit;
    }
    return hit;
  };
  // Halfway across the gap: above the straight road's kerb and below the slanted one's.
  for (const x of [29, 30, 31, 32, 33]) {
    const z = (3.5 + x / 4 - 3.5 * Math.hypot(1, .25)) / 2;
    expect(net.returns.some(p => inside(p, x, z))).toBe(true);
  }
});

test("narrow gaps become asphalt even without sidewalks; a wide unkerbed median stays open", () => {
  const fillAt = (gap: number) => {
    const net = buildNetwork([line(-60, 0, 60, 0, 3.5, null), line(-60, 7 + gap, 60, 7 + gap, 3.5, null)], window);
    emitNetwork(net, flat, sink().out);
    return (net.fills ?? []).some(p => {
      const x = .1, z = 3.5 + gap / 2;
      let inside = false;
      for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) if ((p[i + 1] > z) !== (p[j + 1] > z) && x < p[i] + (z - p[i + 1]) * (p[j] - p[i]) / (p[j + 1] - p[i + 1])) inside = !inside;
      return inside;
    });
  };
  expect(fillAt(1.5)).toBe(true);
  expect(fillAt(6)).toBe(false);
});

test("curved junction arms keep simple asphalt outlines without folded corner tips", () => {
  for (const bend of [-12, -6, 6, 12]) {
    const a = line(0, 0, 12, 0, 3.5, 2), b = line(12, 0, 55, bend, 3.5, 2);
    const curved = { ...a, x: [...Array.from(a.x), ...Array.from(b.x).slice(1)], z: [...Array.from(a.z), ...Array.from(b.z).slice(1)], half: [...Array.from(a.half), ...Array.from(b.half).slice(1)], bands: [...a.bands, ...b.bands] };
    const net = buildNetwork([curved, line(0, 0, 0, 60, 3.5, 2), line(0, 0, -60, 0, 3.5, 2)], window);
    expect(net.returns.length).toBeGreaterThan(0);
    for (const p of net.returns) for (let i = 0; i < p.length; i += 2) for (let j = i + 4; j < p.length; j += 2) {
      if (i === 0 && j === p.length - 2) continue;
      const b = (i + 2) % p.length, d = (j + 2) % p.length;
      const dx = p[b] - p[i], dz = p[b + 1] - p[i + 1], ex = p[d] - p[j], ez = p[d + 1] - p[j + 1], den = dx * ez - dz * ex;
      if (Math.abs(den) < 1e-8) continue;
      const t = ((p[j] - p[i]) * ez - (p[j + 1] - p[i + 1]) * ex) / den, u = ((p[j] - p[i]) * dz - (p[j + 1] - p[i + 1]) * dx) / den;
      expect(t > 1e-5 && t < 1 - 1e-5 && u > 1e-5 && u < 1 - 1e-5).toBe(false);
    }
  }
});

test("a mapped crossing drops the kerb flush with a ramp and a tactile strip behind it", () => {
  const net = buildNetwork([line(-60, 0, 60, 0, 3.25, 3.2)], window);
  net.drops.push({ x: 0, z: 0, ux: 1, uz: 0 });
  const m = sink();
  emitNetwork(net, flat, m.out);
  // Kerb-face tops near the crossing are nearly flush; away from it at full height.
  let nearTop = -Infinity, farTop = -Infinity, tactile = 0;
  for (let i = 0; i < m.p.length / 3; i++) {
    const x = m.p[i * 3], y = m.p[i * 3 + 1], z = m.p[i * 3 + 2], code = m.e[i * 3 + 2];
    if (code === 5) tactile++;
    if (Math.abs(Math.abs(z) - 3.25) > .01 || m.n[i * 3 + 1] > .5) continue;
    if (Math.abs(x) < 1) nearTop = Math.max(nearTop, y); else if (Math.abs(x) > 5) farTop = Math.max(farTop, y);
  }
  expect(nearTop).toBeLessThan(.05); expect(farTop).toBeCloseTo(KERB_HEIGHT, 6);
  expect(tactile).toBeGreaterThan(0);
});

test("tight-turn kerbs do not fold across themselves and a roundabout keeps its loop",()=>{
  const pts=[[-40,0],[-10,0],[0,0],[2,2],[0,4],[-10,4],[-40,4]],half=3.5;
  const net=buildNetwork([{x:pts.map(p=>p[0]),z:pts.map(p=>p[1]),half:pts.map(()=>half),bands:pts.slice(1).flatMap(()=>[{to:2,track:0,verge:0},{to:2,track:0,verge:0}]),kind:RoadKind.Minor}],window);
  for(const e of net.edges)for(const k of e.kerb)for(let i=0;i+1<k.x.length;i++)for(let j=i+2;j+1<k.x.length;j++){
    const ax=k.x[i+1]-k.x[i],az=k.z[i+1]-k.z[i],bx=k.x[j+1]-k.x[j],bz=k.z[j+1]-k.z[j],den=ax*bz-az*bx;
    if(Math.abs(den)<1e-8)continue;
    const dx=k.x[j]-k.x[i],dz=k.z[j]-k.z[i],t=(dx*bz-dz*bx)/den,u=(dx*az-dz*ax)/den;
    expect(t>1e-6&&t<1-1e-6&&u>1e-6&&u<1-1e-6).toBe(false);
  }
  const circle=Array.from({length:33},(_,i)=>[25*Math.cos(i/32*Math.PI*2),25*Math.sin(i/32*Math.PI*2)]);
  const round=buildNetwork([{x:circle.map(p=>p[0]),z:circle.map(p=>p[1]),half:circle.map(()=>half),bands:circle.slice(1).flatMap(()=>[null,null]),kind:RoadKind.Minor}],window);
  for(const e of round.edges)for(const k of e.kerb)expect(k.s.at(-1)!).toBeGreaterThan(120);
});

test("a dead end is capped round; one carried on by a bridge or a service road just ramps down", () => {
  const capped = buildNetwork([line(0, 0, 60, 0, 3, 2.8, RoadKind.Minor)], window);
  expect(capped.corners.filter(c => !c.fillet).length).toBe(2);
  const m = sink();
  emitNetwork(capped, flat, m.out);
  expect(coverCount(m, -4.5, .1)).toBe(1);                   // round the end
  const net = buildNetworkIn([line(0, 0, 60, 0, 3, 2.8, RoadKind.Minor)], window, (x, z) => Math.hypot(x, z) < 1);
  const n = sink();
  emitNetwork(net, flat, n.out);
  expect(net.corners.length).toBe(1);                         // only the far end is capped
  expect(coverCount(n, -4.5, .1)).toBe(0); expect(coverCount(n, 20.3, 4.5)).toBe(1);
});

test("the asphalt union survives kerb points a hair apart (the sweep line failed on them)", async () => {
  const { robustUnion } = await import("./streetNetwork");
  // Three junction pieces from a Novi Sad chunk, on which polygon-clipping's plain union threw.
  const failing: number[][][][] = [[[[-120.2313722797112,-896.5359753013958],[-120.94437408447266,-895.987060546875],[-121.5238699189151,-896.6754380299375],[-117.3793650606654,-898.7316343194784],[-120.94437408447266,-895.987060546875],[-123.84185325668494,-899.4289479621873]]],[[[-120.61060915867517,-899.0802911408329],[-121.5238699189151,-896.6754380299375],[-118.39435854386959,-890.7345896596886]]],[[[-120.61060915867517,-899.0802911408329],[-125.03188493540277,-890.0944539767042],[-124.9669501383469,-890.8218107749564],[-124.96724415512546,-891.4773584218402],[-125.03276698573848,-892.061096917356],[-125.16351863018599,-892.573026261504],[-125.35949908846794,-893.0131464542837],[-125.62070836058436,-893.3814574956955],[-125.94714644653524,-893.6779593857391],[-126.33881334632056,-893.9026521244148],[-126.79570905994036,-894.0555357117222],[-127.31783358739463,-894.1366101476617],[-127.90518692868335,-894.1458754322331],[-128.55776908380653,-894.0833315654365],[-129.27558005276416,-893.9489785472717]]]];
  const merged = robustUnion(failing.map(polygon => polygon[0].flat()));
  expect(merged).not.toBeNull();
  expect(merged!.length).toBe(1);
  expect(merged![0].length).toBe(2); // the outline and one enclosed pocket
  const area = (ring: number[][]) => { let a = 0; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]; return Math.abs(a) / 2; };
  expect(area(merged![0][0]) - area(merged![0][1])).toBeCloseTo(27.81, 1);
});

test("where the ride runs over a band it lies flush; along its own street the kerbs stay", () => {
  const net = () => buildNetwork([line(0, 0, 100, 0, 3, 3)], window);
  // Band tops (upward faces) over the sidewalk z > 3 at x, the highest.
  const top = (m: ReturnType<typeof sink>, x: number) => { let y = -Infinity; for (let i = 0; i < m.p.length / 3; i++) if (m.n[i * 3 + 1] > .5 && Math.abs(m.p[i * 3] - x) < .3 && m.p[i * 3 + 2] > 3.2) y = Math.max(y, m.p[i * 3 + 1]); return y; };
  // A path leaving the street across its kerb at x = 50.
  const across = sink(); emitNetwork(net(), { ...flat, ridden: (x, z) => Math.abs(x - 50) < .9 && z > 0 }, across.out);
  expect(top(across, 50)).toBeLessThan(.03);
  expect(top(across, 50.6 + 1.2 + .3)).toBeCloseTo(KERB_HEIGHT, 4);
  expect(top(across, 20)).toBeCloseTo(KERB_HEIGHT, 4);
  // A path along the sidewalk from x = 30 to 70: flush there, raised beyond, eased between.
  const along = sink(); emitNetwork(net(), { ...flat, ridden: (x, z) => x > 30 && x < 70 && z > 3.6 && z < 5.4 }, along.out);
  for (const x of [32, 50, 68]) expect(top(along, x)).toBeLessThan(.03);
  for (const x of [20, 80]) expect(top(along, x)).toBeCloseTo(KERB_HEIGHT, 4);
  // Ridden along the street itself (the carriageway, well inside its kerbs): nothing changes.
  const street = sink(), plain = sink();
  emitNetwork(net(), { ...flat, ridden: (x, z) => x > 0 && x < 100 && Math.abs(z) < 3 - .6 }, street.out); emitNetwork(net(), flat, plain.out);
  expect(street.p).toEqual(plain.p);
});

test("a sidewalk flickering in and out along a street is steadied: short gaps paved on, loose pads left out", () => {
  // 4 m segments, one side: 20 m on, 8 m off, 20 m on, 24 m off, 8 m on (a pad), 24 m off, 20 m on.
  const pattern = [5, -2, 5, -6, 2, -6, 5], x: number[] = [0], z: number[] = [0], bands: (Band | null)[] = [], b: Band = { to: 3, track: 0, verge: 0 };
  for (const run of pattern) for (let k = 0; k < Math.abs(run); k++) { x.push(x.length * 4); z.push(0); bands.push(run > 0 ? b : null, run > 0 ? b : null); }
  steadyBands(x, z, bands);
  const side = bands.filter((_, i) => i % 2 === 0).map(v => v ? 1 : 0).join("");
  // The 8 m gap is paved; the 24 m gaps stay; the 8 m pad between them goes.
  expect(side).toBe("1".repeat(12) + "0".repeat(14) + "1".repeat(5));
});
