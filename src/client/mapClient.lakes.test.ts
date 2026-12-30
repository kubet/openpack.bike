import {afterAll,expect,test} from "bun:test";
import * as THREE from "three";
import {cancelMapLoad,getLakes,getRavines,getTrack,loadMapOnce} from "./mapClient";
import {getBridgeSpans} from "./scene/bridgeProfile";
import {drawnHeight,worldConformedHeight} from "./terrainPipeline";
import {OWN_ROAD_VERGE} from "./track";
import {PolylineIndex,makeNearestRoadPoint} from "@shared/PolylineIndex";
import {ROAD_PROFILE} from "@shared/roadProfile";
import {CATALOG_ROUTES} from "@shared/catalogRoutes";
import {buildCustomRoute} from "@shared/customRoute";
import type {MapData} from "@shared/mapFormat";
import {loadMap} from "../server/mapLoader";

const originalFetch=globalThis.fetch,originalWindow=globalThis.window;
afterAll(()=>{cancelMapLoad();globalThis.fetch=originalFetch;if(originalWindow)globalThis.window=originalWindow;else Reflect.deleteProperty(globalThis,"window");});

async function load(name:string,map:MapData){
  Object.defineProperty(globalThis,"window",{value:{location:{search:`?map=${name}`}},configurable:true,writable:true});
  globalThis.fetch=Object.assign(async()=>Response.json({ok:true,map}),{preconnect:originalFetch.preconnect}) as typeof fetch;
  await loadMapOnce();
}

/** Where the road meets its lakes badly: a crossing standing high over its water (a pit), the road
 *  in the water off a bridge, or off every bridge the ground under the road and its verges (as the
 *  chunks draw it: worldConformedHeight on the 8 m grid) lowered by the lakes more than 1 m. */
function lakeTrouble(){
  const track=getTrack(),lakes=getLakes(),ravines=getRavines(),spans=getBridgeSpans(track,lakes,ravines),L=track.length,out:string[]=[];
  const onBridge=(s:number)=>spans.some(p=>(s>=p.start&&s<=p.end)||(track.closed&&s+L>=p.start&&s+L<=p.end));
  const index=new PolylineIndex(track.terrainSupportPoints()),probe=makeNearestRoadPoint();
  const drawn=(withLakes:boolean)=>{const heights=new Map<number,number>();return (x:number,z:number)=>drawnHeight(x,z,(i,j)=>{
    const key=i*1e6+j;let y=heights.get(key);
    if(y===undefined){index.nearest(i*8,j*8,probe,ROAD_PROFILE.featherEnd);y=worldConformedHeight(i*8,j*8,probe.y,probe.y,Math.sqrt(probe.distanceSq),withLakes?lakes:[],ravines);heights.set(key,y);}
    return y;
  });};
  const withLakes=drawn(true),without=drawn(false),v=new THREE.Vector3(),tan=new THREE.Vector3(),stretches:{from:number;to:number;worst:number}[]=[];
  // Each crossing's lowest point (a loop read from a dry station on, so none is cut at the seam).
  const wet=(l:typeof lakes[number],s:number)=>Math.hypot(track.positionAt(v,track.closed?s%L:Math.min(s,L)).x-l.x,v.z-l.z)<l.radius;
  lakes.forEach(l=>{
    let from=0;if(track.closed)while(from<L&&wet(l,from))from+=2;
    let lowest=Infinity;
    for(let s=from;s<=from+L+2;s+=2){
      if(s<=from+L&&wet(l,s))lowest=Math.min(lowest,v.y);
      else if(lowest<Infinity){if(lowest-l.waterY>20)out.push(`r ${l.radius.toFixed(0)} crossed ${(lowest-l.waterY).toFixed(0)} m over its water`);lowest=Infinity;}
    }
  });
  for(let s=0;s<=L;s+=2){
    track.positionAt(v,s);
    const near=lakes.filter(l=>Math.hypot(v.x-l.x,v.z-l.z)<l.radius*2+30);
    if(!near.length||onBridge(s))continue;
    if(near.some(l=>Math.hypot(v.x-l.x,v.z-l.z)<l.radius))out.push(`km ${(s/1000).toFixed(3)} in the water off a bridge`);
    track.tangentAt(tan,s);const h=Math.hypot(tan.x,tan.z)||1,nx=tan.z/h,nz=-tan.x/h,half=track.halfWidthAt(s);
    const sag=Math.max(...[0,half-.25,half+OWN_ROAD_VERGE].flatMap(off=>[-off,off]).map(off=>{const x=v.x+nx*off,z=v.z+nz*off;return without(x,z)-withLakes(x,z);}));
    if(sag<=1)continue;
    const last=stretches.at(-1);
    if(last&&s-last.to<=10){last.to=s;last.worst=Math.max(last.worst,sag);}else stretches.push({from:s,to:s,worst:sag});
  }
  return [...out,...stretches.map(r=>`km ${(r.from/1000).toFixed(3)}-${(r.to/1000).toFixed(3)} hangs up to ${r.worst.toFixed(1)} m`)];
}

// Summit Road: ponds in the switchbacks with an arm 50-115 m over their water, one grazed (its
// edge 18.8 m over the ground at km 15.23); Lighthouse Hills: a pond grazing the road (12.6 m at
// km 3.07); Tour of the Peaks: a pond 194 m under its only crossing (km 30.53). Lakes kept per route.
const KEPT:Record<string,number>={harbour_crit:4,coastline_tt:6,dune_rollers:0,sunset_circuit:0,lighthouse_hills:7,valley_classic:8,caldera_rim:0,
  summit_road:3,long_road:0,volcano_switchbacks:0,fjord_fondo:8,metric_century:0,tour_of_the_peaks:6};
test.each(CATALOG_ROUTES.map(r=>r.id))("%s: the road meets its lakes on bridges and nowhere else",async id=>{
  await load(id,await loadMap(id));
  expect(lakeTrouble()).toEqual([]);
  expect(getLakes().length).toBe(KEPT[id]);
},30000);

// Short custom loops (twelve that hung the road or its verges over a lake's shore before).
test.each(["alpine-4-0.2-0.35-347673175","fjord-2-0.2-0.6-1123253195","alpine-1-0.2-1.0-1792362214","fjord-4-0.0-1.0-303869562","alpine-4-0.0-1.0-710165640",
  "fjord-4-0.7-0.85-1217698077","alpine-4-1.0-0.35-94980377","fjord-4-0.2-1.0-1873346111","fjord-2-1.0-1.0-994935965","alpine-1-0.7-0.35-1822801884",
  "alpine-3-1.0-0.6-1191320817","fjord-4-0.45-0.85-1011580249","alpine-2-1.0-0.85-2017192540","alpine-2-0.45-1.0-521752793","fjord-1-0.7-0.6-941281568",
  "alpine-1-0.7-0.35-1537820299","fjord-2-0.45-1.0-240329608","fjord-2-0.2-0.85-394385228","alpine-2-0.7-0.35-1676147949","alpine-2-0.2-0.6-640625561"])("custom loop %s: the road meets its lakes on bridges and nowhere else",async id=>{
  const [world,km,hills,twist,seed]=id.split("-");
  await load(`custom_${seed}`,buildCustomRoute({name:id,world,distanceKm:+km,hilliness:+hills,twistiness:+twist,seed:+seed}));
  expect(lakeTrouble()).toEqual([]);
},30000);
