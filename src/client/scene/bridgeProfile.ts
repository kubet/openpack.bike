import * as THREE from "three";
import { ROAD_HALF } from "@shared/track";
import { ROAD_SURFACE_LIFT } from "@shared/roadProfile";
import { BRIDGE_APPROACH, type TrackPath } from "../track";
import { getMap, type Lake,type Ravine } from "../mapClient";
import { RoadKind, type RouteWorld } from "@shared/routeWorld";
import { TWIN_DECK_REACH } from "../world/worldField";
import { planBridgeSpans, type BridgeSpan } from "./bridgeSpans";

export const BRIDGE_PROFILE={approach:BRIDGE_APPROACH,transition:12,shoulder:1.05,deckHalf:ROAD_HALF+1.05,
  railOffset:ROAD_HALF+.86,railHeight:1.15,terminal:5,deckLift:ROAD_SURFACE_LIFT-.015,thickness:.5} as const;
export type { BridgeSpan };
export interface BridgeSample {
  /** `half`: the ridden asphalt's half width. */
  s:number;pos:THREE.Vector3;tan:THREE.Vector3;half:number;deckHalf:number;deckLift:number;railHeight:number;railOffset:number;postBottom:number;fullLoop:boolean;
}
const cache=new WeakMap<TrackPath,{lakes:readonly Lake[];ravines:readonly Ravine[];spans:BridgeSpan[]}>();
const ease=(x:number)=>{const t=Math.max(0,Math.min(1,x));return t*t*(3-2*t);};

/** One interval plan drives structure, shoulder cross-sections and road surfaces (planBridgeSpans). */
export function getBridgeSpans(track:TrackPath,lakes:readonly Lake[],ravines:readonly Ravine[]):BridgeSpan[]{
  const cached=cache.get(track);if(cached?.lakes===lakes && cached.ravines===ravines)return cached.spans;
  const spans=planBridgeSpans(track,lakes,ravines,getMap().meta.realWorld?.structures?.bridges??[]);
  cache.set(track,{lakes,ravines,spans});return spans;
}

export function bridgeWeightAt(s:number,spans:readonly {start:number;end:number}[],length:number,closed=true):number {
  let weight=0;
  for(const span of spans){
    const width=span.end-span.start;
    if(closed && width>=length-.001)return 1;
    const offset=closed?((s-span.start)%length+length)%length:s-span.start;
    if(offset<0 || offset>width)continue;
    weight=Math.max(weight,ease(Math.min(offset,width-offset)/BRIDGE_PROFILE.transition));
  }
  return weight;
}

/** `flush`: the deck ends square where the road it carries does (one-network routes: the
 *  network's road takes over there), with no widened approach. */
/** A flush approach slab keeps this much over the edges of the way it lands on (m). */
const FLUSH_LAP=.1;
/** 1 on the structure (the core), falling to 0 along each approach to the span's end. */
function onStructure(span:{start:number;end:number;core?:{start:number;end:number}},s:number):number{
  const core=span.core;if(!core)return 1;
  if(s<core.start)return core.start>span.start?(s-span.start)/(core.start-span.start):1;
  if(s>core.end)return span.end>core.end?(span.end-s)/(span.end-core.end):1;
  return 1;
}
/** The deck's shoulder beside the ridden way at station `s` of `span` (m): its full width on the
 *  structure. A flush (one-network) approach slab narrows off it to FLUSH_LAP over the way it lands
 *  on: at full width its shoulders spread over the paths below as a second, lighter surface. The
 *  deck (Bridge.tsx) and the ride's own shoulder bands (rideCrossSection.ts) both follow it. */
export function deckShoulder(span:{start:number;end:number;core?:{start:number;end:number}},s:number,flush:boolean):number{
  return flush?FLUSH_LAP+(BRIDGE_PROFILE.shoulder-FLUSH_LAP)*ease(onStructure(span,s)):BRIDGE_PROFILE.shoulder;
}
export function sampleBridge(track:TrackPath,span:BridgeSpan,flush=false):BridgeSample[]{
  const count=Math.max(1,Math.ceil((span.end-span.start)/2)),fullLoop=track.closed && span.end-span.start>=track.length-.001;
  return Array.from({length:count+1},(_,i)=>{
    const s=span.start+(span.end-span.start)*i/count,pos=track.positionAt(new THREE.Vector3(),s),tan=track.tangentAt(new THREE.Vector3(),s);tan.y=0;tan.normalize();
    const distance=Math.min(s-span.start,span.end-s),t=fullLoop||flush?1:ease(distance/BRIDGE_PROFILE.transition),rail=fullLoop?1:ease(distance/BRIDGE_PROFILE.terminal);
    // The deck is as wide as the road it carries (real-world routes: the street's width), with its
    // shoulders (`deckShoulder`).
    const half=track.halfWidthAt(s);
    return {s,pos,tan,fullLoop,half,deckHalf:flush?half+(fullLoop?BRIDGE_PROFILE.shoulder:deckShoulder(span,s,true)):half+2.4+(BRIDGE_PROFILE.shoulder-2.4)*t,deckLift:BRIDGE_PROFILE.deckLift-.22*(1-t),
      railHeight:.28+(BRIDGE_PROFILE.railHeight-.28)*rail,railOffset:half+(BRIDGE_PROFILE.railOffset-ROAD_HALF)+.18*(1-rail),postBottom:-.10+(.10+BRIDGE_PROFILE.deckLift)*t};
  });
}

// ─── Structure: what stands under and over a ridden deck ─────────────────────────────

/** A long river crossing is cable-stayed: at least `minLength` of structure over at least
 *  `minWater` of open water. OpenStreetMap tags Most slobode in Novi Sad (1312 m, ~480 m of
 *  Danube) `bridge:structure=cable-stayed` and Varadinski most (474 m, ~300 m) `beam`. */
export const CABLE_STAYED={minLength:600,minWater:350,
  /** Main span as a share of the water crossed, within limits (m): Most slobode, 351 m over 476 m. */
  mainShare:.74,mainMin:150,mainMax:420,
  /** Pylon height above the deck per metre of main span (60 m over 351 m), within limits (m). */
  height:.17,heightMin:24,heightMax:72,
  /** Stays per fan (a pylon has one toward the main span and one toward the shore), the first
   *  one's distance out from the pylon and the gap left between the two fans at mid-span (m). */
  stays:9,firstStay:16,midGap:8,
  /** A stay plane in a median keeps this far from the ridden centre line beyond the asphalt
   *  (a pylon is 2.6 m across); legs of a pylon astride the deck stand this far outside it (m). */
  medianClear:3,legsOut:1.6} as const;
/** Pier spacing over land and over water; piers keep `clear` from the abutments (m). */
export const PIER_SPACING={land:36,water:80,clear:12} as const;
/** Short bridges in town carry a stone balustrade: up to `maxLength` m, town weight above `town`. */
export const BALUSTRADE={maxLength:80,town:.3} as const;

export interface WaterRun {start:number;end:number;level:number}
/** Stretches of [start, end] over mapped water, sampled every 4 m; a gap under 12 m (a sand
 *  bar, a jetty) does not split a run. */
export function waterRuns(start:number,end:number,levelAt:(s:number)=>number|undefined):WaterRun[]{
  const runs:WaterRun[]=[];
  for(let s=start;s<=end;s+=4){
    const level=levelAt(s);if(level===undefined)continue;
    const last=runs.at(-1);
    if(last && s-last.end<=12){last.end=s;last.level=Math.min(last.level,level);}else runs.push({start:s,end:s,level});
  }
  return runs;
}

export interface BridgePlan {cable:boolean;balustrade:boolean;main:number;pylons:number[];piers:number[];water:WaterRun[]}
/** One bridge's structure from its core stations: cable-stayed or beam, its pylons (two, the
 *  main span centred on the widest water) and piers (one on each bank, the rest evenly at
 *  PIER_SPACING, none in a cable-stayed main span), and a stone balustrade or steel railing.
 *  The approaches carry no barrier: the ground beside them is fitted level with the road. */
export function planBridge(core:{start:number;end:number},levelAt:(s:number)=>number|undefined,town=0):BridgePlan{
  const water=waterRuns(core.start,core.end,levelAt),length=core.end-core.start,c=CABLE_STAYED;
  let widest:WaterRun|undefined;for(const run of water)if(!widest||run.end-run.start>widest.end-widest.start)widest=run;
  const cable=!!widest && length>=c.minLength && widest.end-widest.start>=c.minWater;
  const main=cable?Math.max(c.mainMin,Math.min(c.mainMax,(widest!.end-widest!.start)*c.mainShare)):0;
  const pylons=cable?[(widest!.start+widest!.end-main)/2,(widest!.start+widest!.end+main)/2]:[];
  const inside=(s:number)=>s>core.start+PIER_SPACING.clear-1e-6 && s<core.end-PIER_SPACING.clear+1e-6;
  const inMain=(s:number)=>cable && s>pylons[0] && s<pylons[1];
  const banks=water.flatMap(run=>[run.start-4,run.end+4]).filter(s=>inside(s) && !inMain(s) && pylons.every(p=>Math.abs(p-s)>PIER_SPACING.clear));
  const marks=[core.start,core.end,...pylons,...banks].sort((a,b)=>a-b),piers=[...banks];
  for(let i=1;i<marks.length;i++){
    const a=marks[i-1],b=marks[i];
    if(inMain((a+b)/2))continue;
    const n=Math.max(1,Math.round((b-a)/(levelAt((a+b)/2)!==undefined?PIER_SPACING.water:PIER_SPACING.land)));
    for(let k=1;k<n;k++)piers.push(a+(b-a)*k/n);
  }
  const balustrade=!cable && length<=BALUSTRADE.maxLength && town>BALUSTRADE.town;
  return {cable,balustrade,main,pylons,piers:piers.filter(inside).sort((a,b)=>a-b),water};
}

/** A mapped bridge deck running alongside the ridden deck (a twin carriageway, a footway):
 *  its centre line's offset along the ridden side vector, half width, and whether it carries traffic. */
export interface NeighbourDeck {offset:number;half:number;traffic:boolean}
/** Mapped road segments (bridge decks by default) with half width and carriageway flag, for neighbour lookups. */
export interface DeckSegments {ax:number[];az:number[];bx:number[];bz:number[];half:number[];traffic:boolean[];road:number[]}
export function mappedDeckSegments(world:RouteWorld|null,box?:{minX:number;minZ:number;maxX:number;maxZ:number},keep:(road:RouteWorld["roads"][number])=>boolean=road=>!!road.bridge):DeckSegments{
  const out:DeckSegments={ax:[],az:[],bx:[],bz:[],half:[],traffic:[],road:[]};
  world?.roads.forEach((road,r)=>{
    if(!keep(road))return;
    for(let i=2;i<road.pts.length;i+=2){
      const ax=road.pts[i-2],az=road.pts[i-1],bx=road.pts[i],bz=road.pts[i+1];
      if(box && (Math.max(ax,bx)<box.minX || Math.min(ax,bx)>box.maxX || Math.max(az,bz)<box.minZ || Math.min(az,bz)>box.maxZ))continue;
      out.ax.push(ax);out.az.push(az);out.bx.push(bx);out.bz.push(bz);out.half.push(road.width/2);out.traffic.push(road.kind<RoadKind.Path);out.road.push(r);
    }
  });
  return out;
}
/** Mapped decks beside (x, z) on a ridden deck heading (tx, tz): parallel segments that pass
 *  abeam within `reach` of the centre line, nearest per road. */
export function neighbourDecks(decks:DeckSegments,x:number,z:number,tx:number,tz:number,reach:number=TWIN_DECK_REACH):NeighbourDeck[]{
  const found=new Map<number,NeighbourDeck>();
  for(let k=0;k<decks.ax.length;k++){
    const dx=decks.bx[k]-decks.ax[k],dz=decks.bz[k]-decks.az[k],len=Math.hypot(dx,dz);
    if(len<1e-3 || Math.abs((dx*tx+dz*tz)/len)<.85)continue;
    const t=((x-decks.ax[k])*dx+(z-decks.az[k])*dz)/(len*len);
    if(t< -.02 || t>1.02)continue;
    const qx=decks.ax[k]+dx*t-x,qz=decks.az[k]+dz*t-z,offset=qx*tz-qz*tx;
    // Within 2 m of the centre line it is the ridden street's own mapped line.
    if(Math.abs(qx*tx+qz*tz)>2 || Math.abs(offset)>reach || Math.abs(offset)<2)continue;
    const known=found.get(decks.road[k]);
    if(!known || Math.abs(offset)<Math.abs(known.offset))found.set(decks.road[k],{offset,half:decks.half[k],traffic:decks.traffic[k]});
  }
  return [...found.values()].sort((a,b)=>a.offset-b.offset);
}
/** A mapped road meeting the bridge (crossing or joining, not running alongside) within its
 *  half width plus `clearance` of (x, z), on a deck heading (tx, tz), where `atGrade` holds at
 *  its nearest point: a street joining at the bridge end, where no parapet stands. A street
 *  passing under the deck is not at grade. */
export function junctionAt(roads:DeckSegments,x:number,z:number,tx:number,tz:number,atGrade:(x:number,z:number)=>boolean=()=>true,clearance=1.5):boolean{
  for(let k=0;k<roads.ax.length;k++){
    const dx=roads.bx[k]-roads.ax[k],dz=roads.bz[k]-roads.az[k],len=Math.hypot(dx,dz);
    if(len<1e-3 || Math.abs((dx*tx+dz*tz)/len)>.7)continue;
    const t=Math.max(0,Math.min(1,((x-roads.ax[k])*dx+(z-roads.az[k])*dz)/(len*len))),qx=roads.ax[k]+dx*t,qz=roads.az[k]+dz*t;
    if(Math.hypot(qx-x,qz-z)<roads.half[k]+clearance && atGrade(qx,qz))return true;
  }
  return false;
}
/** What borders the ridden deck on one side (+1 along the side vector, −1 against): a mapped
 *  carriageway (a concrete barrier), a mapped footway (no parapet: its own railing is the edge)
 *  or nothing (the bridge edge). */
export function deckSide(neighbours:readonly NeighbourDeck[],side:1|-1,railOffset:number):"traffic"|"path"|"free"{
  let kind:"traffic"|"path"|"free"="free";
  for(const n of neighbours)if(n.offset*side>0 && n.offset*side-n.half<railOffset+1.5)kind=n.traffic?"traffic":kind==="traffic"?kind:"path";
  return kind;
}
/** Lateral extent of the whole structure (ridden deck and its neighbours), for piers. */
export function deckExtent(neighbours:readonly NeighbourDeck[],deckHalf:number):[number,number]{
  let lo=-deckHalf,hi=deckHalf;
  for(const n of neighbours){lo=Math.min(lo,n.offset-n.half-.4);hi=Math.max(hi,n.offset+n.half+.4);}
  return [lo,hi];
}
/** Stay planes of a cable-stayed crossing (lateral offsets): one in the median between two
 *  carriageways (Most slobode: pylons and stays between its twin decks) when a median is clear
 *  of the ridden asphalt; otherwise two, astride the whole structure, on the legs of an H pylon. */
export function stayPlanes(half:number,deckHalf:number,neighbours:readonly NeighbourDeck[]):number[]{
  const decks=[{offset:0,half},...neighbours.filter(n=>n.traffic)].sort((a,b)=>a.offset-b.offset),[lo,hi]=deckExtent(neighbours,deckHalf),centre=(lo+hi)/2;
  let best:number|undefined;
  for(let i=1;i<decks.length;i++){
    const median=(decks[i-1].offset+decks[i-1].half+decks[i].offset-decks[i].half)/2;
    if(Math.abs(median)<half+CABLE_STAYED.medianClear)continue;
    if(best===undefined || Math.abs(median-centre)<Math.abs(best-centre))best=median;
  }
  return best!==undefined?[best]:[lo-CABLE_STAYED.legsOut,hi+CABLE_STAYED.legsOut];
}

/** Mapped water level at a point (route datum), or undefined on land. */
export function waterLevelField(world:RouteWorld|null):(x:number,z:number)=>number|undefined{
  const bodies=(world?.water??[]).filter(w=>w.level!==undefined).map(w=>{
    let minX=Infinity,minZ=Infinity,maxX=-Infinity,maxZ=-Infinity;
    for(let i=0;i<w.rings[0].length;i+=2){minX=Math.min(minX,w.rings[0][i]);maxX=Math.max(maxX,w.rings[0][i]);minZ=Math.min(minZ,w.rings[0][i+1]);maxZ=Math.max(maxZ,w.rings[0][i+1]);}
    return {rings:w.rings,level:w.level!,minX,minZ,maxX,maxZ};
  });
  return (x,z)=>{
    for(const b of bodies){
      if(x<b.minX || x>b.maxX || z<b.minZ || z>b.maxZ)continue;
      let inside=false;
      for(const ring of b.rings)for(let i=0,n=ring.length/2,j=n-1;i<n;j=i++){
        const zi=ring[i*2+1],zj=ring[j*2+1];
        if((zi>z)!==(zj>z) && x<ring[j*2]+(ring[i*2]-ring[j*2])*(z-zj)/(zi-zj))inside=!inside;
      }
      if(inside)return b.level;
    }
    return undefined;
  };
}
