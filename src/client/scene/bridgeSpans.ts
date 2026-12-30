// Where the own road is on a bridge: over its lakes and ravines (routes without mapped streets)
// and its mapped decks. Stations every 2 m along the road, each structure's ends bisected; one plan
// for the deck, its approaches, the verges and the lakes the road keeps (mapClient).
import * as THREE from "three";
import { BRIDGE_APPROACH, DECK_APPROACH, OWN_ROAD_VERGE, type TrackPath } from "../track";
import type { Lake, Ravine } from "../mapClient";
import { LAKE_BASIN_REACH } from "../terrainPipeline";

/** `core` is the structure itself; start and end include the approaches. */
export interface BridgeSpan {start:number;end:number;floorY:number;core:{start:number;end:number}}

/** The plan's stations: every `step` m (about 2), `count` + 1 of them from 0 to the road's length. */
export function bridgeStations(track:TrackPath){const count=Math.max(1,Math.ceil(track.length/2));return {count,step:track.length/count};}

/** The stations within `reach` of (x, z), ascending (found from the road's points). */
export function stationsNear(track:TrackPath,x:number,z:number,reach:number):number[]{
  const {count,step}=bridgeStations(track),gap=track.length/track.samples,near=new Set<number>();
  track.points.forEach((p,k)=>{
    if(Math.hypot(p.x-x,p.z-z)>=reach+gap)return;
    for(let i=Math.floor((k-1)*gap/step)-1;i<=Math.ceil((k+1)*gap/step)+1;i++){
      if(!track.closed){near.add(Math.max(0,Math.min(count,i)));continue;}
      const w=(i%count+count)%count;near.add(w);if(w===0)near.add(count);
    }
  });
  return [...near].sort((a,b)=>a-b);
}

/** The stretches of road inside one structure (`inside`, held within `reach` of x, z). */
function runsInside(track:TrackPath,x:number,z:number,reach:number,inside:(p:THREE.Vector3)=>boolean):{start:number;end:number}[]{
  const {count,step}=bridgeStations(track),point=new THREE.Vector3(),runs:{start:number;end:number}[]=[];
  const at=(s:number)=>inside(track.positionAt(point,s));
  const boundary=(a:number,b:number,insideA:boolean)=>{for(let i=0;i<10;i++){const mid=(a+b)/2;if(at(mid)===insideA)a=mid;else b=mid;}return (a+b)/2;};
  const near=stationsNear(track,x,z,reach);
  let active=false,start=0,previous=-1;
  for(const i of near){
    const s=i*step,now=at(s);
    // (Stations next to each other only: the windows hold the road's way in and out.)
    if(i!==previous+1&&active){runs.push({start,end:boundary(previous*step,(previous+1)*step,true)});active=false;}
    if(now&&!active)start=i===0?0:boundary((i-1)*step,s,false);
    if(!now&&active)runs.push({start,end:boundary((i-1)*step,s,true)});
    active=now;previous=i;
  }
  if(active)runs.push({start,end:previous===count?track.length:boundary(previous*step,(previous+1)*step,true)});
  return runs;
}

/** The stretches of road with its centre line in the lake's water (a loop's seam joined). */
export function lakeCrossings(track:TrackPath,lake:Lake):{start:number;end:number}[]{
  const runs=runsInside(track,lake.x,lake.z,lake.radius,p=>Math.hypot(p.x-lake.x,p.z-lake.z)<lake.radius);
  if(track.closed&&runs.length>1&&runs[0].start===0&&runs.at(-1)!.end===track.length){const first=runs.shift()!;runs[runs.length-1].end=first.end+track.length;}
  return runs;
}

/** How far past station `from` (backwards with dir -1) the road's verges stay in the lake's basin (m). */
function inBasin(track:TrackPath,lake:Lake,from:number,dir:1|-1):number{
  const {count,step}=bridgeStations(track),point=new THREE.Vector3(),reach=lake.radius*LAKE_BASIN_REACH;
  let k=dir>0?Math.ceil(from/step):Math.floor(from/step);
  for(let n=0;n<=count;n++,k+=dir){
    const s=k*step;if(!track.closed&&(s<0||s>track.length))return Math.abs(s-from);
    track.positionAt(point,((s%track.length)+track.length)%track.length);
    if(Math.hypot(point.x-lake.x,point.z-lake.z)-track.halfWidthAt(s)-OWN_ROAD_VERGE>=reach)return Math.abs(s-from);
  }
  return track.length;
}

/** The bridges: mapped decks (with `mapped`), each lake's crossing (its water, carried on until
 *  the road's verges leave the basin), each ravine, with their approach slabs; overlapping spans
 *  merged, a loop's seam joined. */
export function planBridgeSpans(track:TrackPath,lakes:readonly Lake[],ravines:readonly Ravine[],mapped:readonly {start:number;end:number}[]):BridgeSpan[]{
  const point=new THREE.Vector3(),approach=track.decks?DECK_APPROACH:BRIDGE_APPROACH,raw:{span:BridgeSpan;before:number;after:number}[]=[];
  // Mapped bridges on real-world routes; piers reach well below the deck and end in ground or water.
  for(const span of mapped){
    let deck=Infinity;for(let s=span.start;s<=span.end;s+=4){track.positionAt(point,s);deck=Math.min(deck,point.y);}
    raw.push({span:{start:span.start,end:span.end,floorY:deck-30,core:{start:span.start,end:span.end}},before:approach,after:approach});
  }
  // A lake's bridge runs on until the verges leave its basin: short of that the ground under them
  // falls away to the shore (terrainPipeline).
  for(const lake of lakes)for(const run of runsInside(track,lake.x,lake.z,lake.radius,p=>Math.hypot(p.x-lake.x,p.z-lake.z)<lake.radius))
    raw.push({span:{...run,floorY:lake.waterY-lake.bedDepth,core:{...run}},before:Math.max(approach,inBasin(track,lake,run.start,-1)),after:Math.max(approach,inBasin(track,lake,run.end,1))});
  for(const r of ravines)for(const run of runsInside(track,r.x,r.z,Math.hypot(r.halfWidth,80),p=>{const dx=p.x-r.x,dz=p.z-r.z;return Math.abs(dx*r.nx+dz*r.nz)<r.halfWidth && Math.abs(-dx*r.nz+dz*r.nx)<80;}))
    raw.push({span:{...run,floorY:r.y-r.depth,core:{...run}},before:approach,after:approach});
  const expanded=raw.flatMap(({span,before,after})=>{
    const start=span.start-before,end=span.end+after;
    if(!track.closed)return [{...span,start:Math.max(0,start),end:Math.min(track.length,end)}];
    if(end-start>=track.length)return [{...span,start:0,end:track.length}];
    const a=((start%track.length)+track.length)%track.length,b=a+end-start;
    return b<=track.length?[{...span,start:a,end:b}]:[{...span,start:a,end:track.length},{...span,start:0,end:b-track.length}];
  }).sort((a,b)=>a.start-b.start);
  const merged:BridgeSpan[]=[];
  for(const span of expanded){const last=merged.at(-1);if(last && span.start<=last.end+.01){last.end=Math.max(last.end,span.end);last.floorY=Math.min(last.floorY,span.floorY);last.core={start:Math.min(last.core.start,span.core.start),end:Math.max(last.core.end,span.core.end)};}else merged.push({...span,core:{...span.core}});}
  if(track.closed && merged.length>1 && merged[0].start===0 && merged.at(-1)!.end===track.length){
    const first=merged.shift()!,last=merged.pop()!;merged.push({start:last.start,end:first.end+track.length,floorY:Math.min(first.floorY,last.floorY),core:{start:last.core.start,end:first.core.end+track.length}});
  }
  return merged;
}
