import {importedRouteName} from "./routeList";
import type { MapData, TrackControlPoint } from "@shared/mapFormat";
import { createRouteCurve } from "@shared/routeCurve";
import { readFit } from "./fitImport";
import { recordedRide } from "@shared/recordedRide";
import { snapRepeatedPasses, straightSeam, unifyRepeatedPasses } from "@shared/routeRepeat";
import { withoutHooks } from "@shared/routeHooks";
import type { GpxPoint } from "./gpxImport";
import { fmtClimb, fmtDistance, useUnits } from "../units";

/** A length in the rider's units, for the import's words. */
const dist = (m: number, digits = 1) => fmtDistance(m, useUnits.getState().units, digits), height = (m: number) => fmtClimb(m, useUnits.getState().units);

// A GPX of a long day recorded every second runs past 10 MB (about 380 bytes a point: 7-8 hours);
// its FIT is a tenth of that.
export const MAX_ROUTE_FILE_BYTES=25*1024*1024;
export interface RouteImport { map:MapData; warnings:string[]; parts?:{label:string;points:GpxPoint[]}[]; parserWarnings?:string[];sourceName?:string }

export function parseGpxRoute(text:string):{points:GpxPoint[];warnings:string[];parts:{label:string;points:GpxPoint[]}[];name?:string} {
  const doc=new DOMParser().parseFromString(text,"application/xml");
  if(doc.getElementsByTagName("parsererror").length || doc.documentElement.localName!=="gpx")throw new Error("Not a valid GPX document.");
  const segments=Array.from(doc.getElementsByTagNameNS("*","trkseg"));
  const groups=segments.length?segments:Array.from(doc.getElementsByTagNameNS("*","rte"));
  const parsed=groups.map(group=>({owner:segments.length?group.parentElement:group,points:Array.from(group.getElementsByTagNameNS("*",segments.length?"trkpt":"rtept")).map(node=>{
    const lat=node.getAttribute("lat"),lon=node.getAttribute("lon"),ele=node.getElementsByTagNameNS("*","ele")[0]?.textContent?.trim();
    if(!lat?.trim() || !lon?.trim())throw new Error("GPX point is missing latitude or longitude.");
    const time=Date.parse(node.getElementsByTagNameNS("*","time")[0]?.textContent??"");
    // An elevation that isn't a number is a missing one (interpolated), not a broken file.
    const height=ele?Number(ele):NaN;
    const point={lat:Number(lat),lon:Number(lon),ele:Number.isFinite(height)?height:undefined,...(Number.isFinite(time)?{time}:{})};
    if(!Number.isFinite(point.lat)||Math.abs(point.lat)>90||!Number.isFinite(point.lon)||Math.abs(point.lon)>180)throw new Error("GPX contains an invalid coordinate.");
    return point;
  })})).filter(part=>part.points.length);
  if(!parsed.length)throw new Error("GPX contains no track or route points.");
  if(parsed.reduce((sum,part)=>sum+part.points.length,0)>200000)throw new Error("GPX exceeds 200,000 GPS points.");
  // The file's own name for the ride: its metadata's, else its first track's or route's.
  const named=(el:Element|null|undefined)=>Array.from(el?.children??[]).find(c=>c.localName==="name")?.textContent?.trim()||undefined;
  const name=named(doc.getElementsByTagNameNS("*","metadata")[0])??named(doc.getElementsByTagNameNS("*","trk")[0])??named(doc.getElementsByTagNameNS("*","rte")[0]);
  return {...joinGpxSegments(parsed.map(part=>part.points),parsed.map(part=>part.owner)),...(name?{name}:{})};
}
function longitudeDelta(value:number){return ((value+180)%360+360)%360-180;}

const geographicDistance=(a:GpxPoint,b:GpxPoint)=>111320*Math.hypot(a.lat-b.lat,longitudeDelta(a.lon-b.lon)*Math.cos((a.lat+b.lat)/2*Math.PI/180));
/** GPS gaps: over this (m) the track isn't one road, unless it was ridden through (a tunnel, the
 *  signal lost a while) at a bike's speed, when the road goes straight across. A planned route's
 *  points have no times: its legs, up to PLANNED_LEG_M, are its roads (a planner's turn points
 *  5 km apart were refused as "no continuous rideable part"). */
const GAP_M=2000,RIDDEN_THROUGH_MPS=20,PLANNED_LEG_M=25000;
const planned=(a:GpxPoint,b:GpxPoint)=>a.time===undefined&&b.time===undefined&&geographicDistance(a,b)<=PLANNED_LEG_M;
const riddenThrough=(a:GpxPoint,b:GpxPoint)=>planned(a,b)||a.time!==undefined&&b.time!==undefined&&b.time>a.time&&geographicDistance(a,b)/((b.time-a.time)/1000)<=RIDDEN_THROUGH_MPS;
/** A track split where it jumps further than a road (a gap not ridden through). */
function splitAtGaps(points:GpxPoint[]):GpxPoint[][]{
  const out:GpxPoint[][]=[[]];
  points.forEach((p,i)=>{if(i&&geographicDistance(points[i-1],p)>GAP_M&&!riddenThrough(points[i-1],p))out.push([]);out.at(-1)!.push(p);});
  return out;
}
export function joinGpxSegments(segments:GpxPoint[][],owners:unknown[]=segments.map(()=>0)) {
  const runs:GpxPoint[][]=[];let previousOwner:unknown,joined=0,spikes=0,carried=0;
  // A ride by train or car is no road: the recording is cut there, into parts. Position spikes go
  // before the gaps are looked for: one fix at 0,0 split a ride in two. Then a gap inside one
  // recording is a break as one between its segments is: parts to choose from.
  const split=segments.flatMap((segment,i)=>splitAtTransport(untimed(segment)).flatMap(run=>{
    if(run.carried){carried+=run.carried;}
    const kept=dropSpikes(run.points);spikes+=kept.dropped;
    return splitAtGaps(kept.points).map(part=>({part,owner:owners[i]}));
  }));
  segments=split.map(s=>s.part);owners=split.map(s=>s.owner);
  segments.forEach((segment,i)=>{
    if(!segment.length)return;
    const previous=runs.at(-1),last=previous?.at(-1),first=segment[0];
    const chronological=last?.time===undefined||first.time===undefined||first.time>=last.time;
    // Segments of one track join as a gap inside one does: near, or ridden through (a recording
    // paused and walked on 500 m was two parts, the same file in one segment one ride).
    const apart=last&&geographicDistance(last,first);
    if(previous && last && owners[i]===previousOwner && chronological && (apart!<=60||apart!<=GAP_M&&riddenThrough(last,first))){for(const point of segment)previous.push(point);joined++;}
    else runs.push(segment.slice());
    previousOwner=owners[i];
  });
  const length=(points:GpxPoint[])=>points.reduce((sum,p,i)=>sum+(i?geographicDistance(points[i-1],p):0),0);
  const measured=runs.map(points=>({points,length:length(points)}));
  const parts=measured.filter(part=>part.points.length>=4&&part.length>=100&&part.length<=MAX_ROUTE_M).sort((a,b)=>b.length-a.length).slice(0,20).map((part,i)=>({points:part.points,label:`Part ${i+1} · ${dist(part.length,2)}`}));
  if(!parts.length){
    const longest=Math.max(0,...measured.map(part=>part.length));
    // (A 600 km brevet was told it had no part of at least 100 m.)
    if(longest>MAX_ROUTE_M)throw new Error(`This ride is ${dist(longest,0)}: a route can be up to ${dist(MAX_ROUTE_M,0)}. Export a part of it.`);
    throw new Error(`GPX contains no continuous rideable part of at least ${height(100)}.`);
  }
  const warnings:string[]=[];
  if(carried)warnings.push(`Left out ${dist(carried)} covered faster than a bike (a train or a car)${parts.length>1?": the ride is in parts":""}.`);
  if(spikes)warnings.push(`Removed ${spikes} GPS position spike${spikes===1?"":"s"} (points no bike could reach in their seconds).`);
  if(joined)warnings.push(`Reconnected ${joined} recording break${joined===1?"":"s"} within the same track.`);
  if(parts.length>1)warnings.push(`${parts.length} separate rideable parts found. Choose a part below; large gaps are not connected.`);
  return {points:parts[0].points,warnings,parts};
}

export function selectRoutePart(result:RouteImport,index:number):RouteImport {
  const part=result.parts?.[index];if(!part)return result;
  return {...result,...routeFromPoints(result.sourceName??result.map.meta.name,part.points,"gpx",result.parserWarnings??[])};
}

/** A bike's top speed (m/s): a recorded point further than this from the last, for its seconds,
 *  is a GPS position spike (a fix far off and straight back), not road. */
const SPIKE_MPS=30,SPIKE_RUN=10;
/** The longest route (m). */
export const MAX_ROUTE_M=300000;

/** A recording cut where it was carried faster than a bike for SPIKE_RUN fixes in a row, a minute
 *  and TRANSPORT_M at least (a train, a car on a motorway): those points aren't road (kept as
 *  spikes, one in eleven, a 25 km train ride stayed in the route), and the ride either side is a
 *  part of its own. A descent over 108 km/h for 10 s is still the ride. `carried`: the metres left
 *  out before a run. */
const TRANSPORT_S=60,TRANSPORT_M=1500;
export function splitAtTransport(points:GpxPoint[]):{points:GpxPoint[];carried:number}[]{
  const fast=(a:GpxPoint,b:GpxPoint)=>a.time!==undefined&&b.time!==undefined&&b.time>a.time&&geographicDistance(a,b)/((b.time-a.time)/1000)>SPIKE_MPS;
  const out:{points:GpxPoint[];carried:number}[]=[];let from=0,carried=0;
  for(let i=1;i<points.length;){
    let j=i;while(j<points.length&&fast(points[j-1],points[j]))j++;
    let run=0;for(let k=i;k<j;k++)run+=geographicDistance(points[k-1],points[k]);
    if(j-i>=SPIKE_RUN&&run>=TRANSPORT_M&&points[j-1].time!-points[i-1].time!>=TRANSPORT_S*1000){
      out.push({points:points.slice(from,i),carried});
      carried=run;from=j;i=j+1;
    } else i=j+1;
  }
  out.push({points:points.slice(from),carried});
  // (A drive home at the end is no part, but its metres are still said.)
  return out.filter(run=>run.points.length||run.carried);
}

/** A stop without auto-pause (a café, lights): fixes within STOP_M of where the rider stopped for
 *  STOP_S or longer, and their wandering after it within twice that, are one point. Kept, they
 *  knotted the road into hairpins (153 points round one café, 90 turns back). */
const STOP_M=15,STOP_S=20;
export function collapseStops(points:GpxPoint[]):GpxPoint[]{
  const out:GpxPoint[]=[];
  for(let i=0;i<points.length;){
    let j=i;while(j+1<points.length&&geographicDistance(points[i],points[j+1])<=STOP_M)j++;
    out.push(points[i]);
    const a=points[i].time,b=points[j].time;
    if(j>i&&a!==undefined&&b!==undefined&&b-a>=STOP_S*1000){
      let k=j+1;while(k<points.length&&geographicDistance(points[i],points[k])<=2*STOP_M)k++;
      i=k;
    } else i++;
  }
  return out;
}
/** A planner's course carries times it made up, a second a point however far apart its points:
 *  the steps leap (5 m, then 120 m, in a second each) at one step of time, or no step at all is a
 *  bike's (a point every 100 m, a second apart). Such times say nothing of speed (they cut a 60 km
 *  course into 15 "train" parts) and race no ghost: the course is a planned route. A recording is
 *  never one: a fix the device repeated (the same position again) is no step, so its next one spans
 *  both seconds; a drive home after the ride has the ride's steps (it is cut out as transport). A
 *  step leaps when its speed differs from the last one's by over LEAP_MPS and half the faster's. */
const LEAP_MPS=8,BIKE_SHARE=.1;
export function madeUpTimes(points:readonly GpxPoint[]):boolean{
  let leaps=0,steps=0,bike=0,last:number|undefined,from:GpxPoint|undefined;const lengths=new Map<number,number>();
  for(const b of points){
    const a=from;
    if(b.time===undefined){from=undefined;last=undefined;continue;}
    if(!a||a.time===undefined||!(b.time>a.time)){from=b;last=undefined;continue;}
    const d=geographicDistance(a,b);
    if(d===0)continue;
    const dt=b.time-a.time,v=d/(dt/1000);lengths.set(dt,(lengths.get(dt)??0)+1);
    if(last!==undefined&&Math.abs(v-last)>Math.max(LEAP_MPS,.5*Math.max(v,last)))leaps++;
    steps++;if(v<=RIDDEN_THROUGH_MPS)bike++;last=v;from=b;
  }
  if(steps<20)return false;
  let most=0;for(const n of lengths.values())most=Math.max(most,n);
  return bike<BIKE_SHARE*steps||leaps>steps*.25&&most>=.8*steps;
}
const untimed=(points:GpxPoint[]):GpxPoint[]=>madeUpTimes(points)?points.map(({time:_,...p})=>p):points;

/** The track without its position spikes: a recording's, whose times are a ride's (its median
 *  speed a bike's). A planned route has no times, or made-up ones (a course's 1 s apart however far
 *  its points), and keeps every point. A run of SPIKE_RUN points all too far from the last kept one
 *  means that one was the spike. */
export function dropSpikes(points:GpxPoint[]):{points:GpxPoint[];dropped:number}{
  const speeds:number[]=[];
  for(let i=1;i<points.length;i++){const a=points[i-1],b=points[i];if(a.time!==undefined&&b.time!==undefined&&b.time>a.time)speeds.push(geographicDistance(a,b)/((b.time-a.time)/1000));}
  speeds.sort((a,b)=>a-b);
  if(speeds.length<10||speeds[speeds.length>>1]>RIDDEN_THROUGH_MPS)return {points,dropped:0};
  const kept:GpxPoint[]=[];let dropped=0,run=0;
  for(const p of points){
    const last=kept.at(-1);
    const fast=!!last&&last.time!==undefined&&p.time!==undefined&&p.time>last.time&&geographicDistance(last,p)/((p.time-last.time)/1000)>SPIKE_MPS;
    if(fast&&run<SPIKE_RUN){run++;dropped++;continue;}
    run=0;kept.push(p);
  }
  return {points:kept,dropped};
}

/** Elevations that leap from their neighbours (a bad sample: a 4,000 m reading on a valley road)
 *  take the median of the five around them; a real summit's rise stays (within 30 % of the way to
 *  its neighbours, and 10 m). */
function dropElevationOutliers(path:TrackControlPoint[],stations:number[]):number{
  const known=path.flatMap((p,i)=>Number.isFinite(p.y)?[i]:[]),ys=known.map(i=>path[i].y);let fixed=0;
  for(let k=0;k<known.length;k++){
    const lo=Math.max(0,k-2),hi=Math.min(known.length-1,k+2);if(hi-lo<2)continue;
    const window=ys.slice(lo,hi+1).sort((a,b)=>a-b),median=window[window.length>>1];
    const reach=Math.max(stations[known[k]]-stations[known[lo]],stations[known[hi]]-stations[known[k]]);
    if(Math.abs(ys[k]-median)>10+.3*reach){path[known[k]].y=median;fixed++;}
  }
  return fixed;
}

/** A run of bad readings (a barometer's minute at 2,500 m on a valley road) gets past the
 *  five-sample median: each height is also held to the median of WIDE_M either way (medians of
 *  BIN_M bins), within WIDE_LIMIT_M (a 20 % road strays 50 m from it at most). It made a phantom
 *  hump: 152 m climbed for 120, a 20 % max grade on a 7.5 % loop. */
const BIN_M=50,WIDE_M=250,WIDE_LIMIT_M=85;
function dropElevationRuns(path:TrackControlPoint[],stations:number[]):number{
  const median=(v:number[])=>{const s=[...v].sort((a,b)=>a-b);return s[s.length>>1];};
  const bins=new Map<number,number[]>();
  path.forEach((p,i)=>{if(Number.isFinite(p.y)){const b=Math.floor(stations[i]/BIN_M);bins.set(b,[...(bins.get(b)??[]),p.y]);}});
  const binMedian=new Map([...bins].map(([b,ys])=>[b,median(ys)]));
  const bad=path.map((p,i)=>{
    if(!Number.isFinite(p.y))return false;
    const b=Math.floor(stations[i]/BIN_M),near:number[]=[];
    for(let k=b-WIDE_M/BIN_M;k<=b+WIDE_M/BIN_M;k++){const m=binMedian.get(k);if(m!==undefined)near.push(m);}
    return near.length>=3&&Math.abs(p.y-median(near))>WIDE_LIMIT_M;
  });
  // The run is the road between the good readings either side of it (its grade, not a level).
  let fixed=0;
  for(let i=0;i<path.length;i++){
    if(!bad[i])continue;
    let a=i-1;while(a>=0&&(bad[a]||!Number.isFinite(path[a].y)))a--;
    let c=i+1;while(c<path.length&&(bad[c]||!Number.isFinite(path[c].y)))c++;
    path[i].y=a<0?path[c].y:c>=path.length?path[a].y:path[a].y+(path[c].y-path[a].y)*(stations[i]-stations[a])/(stations[c]-stations[a]);
    fixed++;
  }
  return fixed;
}

/** A recording's elevation noise (m): the median distance of its heights from the straight line
 *  between the heights 25 m either side. A barometer's is a few tenths; a phone's GPS altitude
 *  metres, which on 15 m steps reads as 20-30 % grades on a flat road. Dense recordings only (those
 *  neighbours within 100 m): a planned route's points hundreds of metres apart are its hills. */
export function elevationNoise(ys:number[],stations:number[]):number{
  const r:number[]=[];let j=0,k=0;
  for(let i=0;i<ys.length;i++){
    while(j<i&&stations[i]-stations[j+1]>=25)j++;
    if(k<i)k=i;while(k<ys.length-1&&stations[k]-stations[i]<25)k++;
    if(j===i||stations[i]-stations[j]<25||stations[k]-stations[i]<25||stations[k]-stations[j]>100)continue;
    const t=(stations[i]-stations[j])/(stations[k]-stations[j]);r.push(Math.abs(ys[i]-(ys[j]+(ys[k]-ys[j])*t)));
  }
  r.sort((a,b)=>a-b);return r.length>=20?r[r.length>>1]:0;
}
/** Heights averaged over `half` metres either way, the nearer weighing more (a triangle). */
export function smoothByDistance(ys:number[],stations:number[],half:number):number[]{
  const out=new Array<number>(ys.length);let lo=0,hi=0;
  for(let i=0;i<ys.length;i++){
    while(stations[i]-stations[lo]>half)lo++;
    if(hi<i)hi=i;while(hi<ys.length-1&&stations[hi+1]-stations[i]<=half)hi++;
    let sum=0,weight=0;for(let m=lo;m<=hi;m++){const w=half-Math.abs(stations[m]-stations[i])+1;sum+=ys[m]*w;weight+=w;}
    out[i]=sum/weight;
  }
  return out;
}
const NOISY_ELEVATION_M=1,NOISY_SMOOTH_M=100;
/** How far past its start (m) a loop's recording is looked at for where it came back to it. */
const OVERRUN_M=100;

/** GPS → local metric coordinates, with missing altitude interpolated along distance. */
export function routeFromPoints(name:string,points:GpxPoint[],format:"gpx"|"fit",initialWarnings:string[]=[]):RouteImport {
  if(points.length<4 || points.length>200000)throw new Error("Routes need 4–200,000 GPS points.");
  for(const p of points)if(!Number.isFinite(p.lat) || Math.abs(p.lat)>90 || !Number.isFinite(p.lon) || Math.abs(p.lon)>180)throw new Error("Route contains an invalid coordinate.");
  // An elevation that can't be one is a missing one (interpolated), not a broken file.
  points=untimed(points).map(p=>p.ele!==undefined&&(!Number.isFinite(p.ele)||p.ele< -12000||p.ele>12000)?{...p,ele:undefined}:p);
  const warnings=[...initialWarnings],spikes=dropSpikes(points);
  if(spikes.dropped){points=spikes.points;warnings.push(`Removed ${spikes.dropped} GPS position spike${spikes.dropped===1?"":"s"} (points no bike could reach in their seconds).`);}
  // The ride raced as a ghost is every second of it: a stop's points shape the road, not its clock
  // (walked at 0.7 m/s, 14 minutes of a ride passed in 35 s).
  const ride=recordedRide(points),firstTime=points.find(p=>Number.isFinite(p.time))?.time,recordedAt=firstTime!==undefined&&firstTime>Date.UTC(1990,0,1)&&firstTime<Date.UTC(2100,0,1)?new Date(firstTime).toISOString():undefined;
  const moving=collapseStops(points);
  if(moving.length>=4)points=moving;
  if(points.length<4)throw new Error("Routes need 4–200,000 GPS points.");
  const projectionLatitude=points.reduce((sum,p)=>sum+p.lat,0)/points.length;
  const lat0=points[0].lat,lon0=points[0].lon,cos=Math.cos(projectionLatitude*Math.PI/180);
  const projected=points.map(p=>({x:longitudeDelta(p.lon-lon0)*111320*cos,z:-(p.lat-lat0)*111320,y:p.ele??NaN}));
  const path:TrackControlPoint[]=[projected[0]],stations=[0];let bridged=0,leg=0,from=0;
  for(let i=1;i<projected.length;i++) {
    const a=path.at(-1)!,b=projected[i],distance=Math.hypot(b.x-a.x,b.z-a.z);
    // A gap ridden through (a tunnel, the signal lost) goes straight across; any other isn't road.
    if(distance>GAP_M){if(!riddenThrough(points[from],points[i]))throw new Error(`Route has a GPS gap over ${dist(GAP_M)}. Export one continuous track.`);if(planned(points[from],points[i]))leg=Math.max(leg,distance);else bridged=Math.max(bridged,distance);}
    if(distance<.75)continue;
    path.push(b);stations.push(stations.at(-1)!+distance);from=i;
  }
  if(bridged)warnings.push(`A GPS gap of ${dist(bridged)} (ridden through: a tunnel, the signal lost) is a straight road across.`);
  if(leg)warnings.push(`The route's points are up to ${dist(leg)} apart: those legs are straight roads.`);
  // A loop recorded on past its start (stopped a little after the line) ends where it came closest to
  // it: ridden whole, the overrun was a U-turn and back on every lap.
  {const tail=path.length-1;let best=tail,bestD=Infinity;
    for(let i=tail;i>0&&stations[tail]-stations[i]<=OVERRUN_M;i--){const d=Math.hypot(path[i].x-path[0].x,path[i].z-path[0].z);if(d<bestD){bestD=d;best=i;}}
    if(best<tail&&stations[best]>1000&&bestD<=Math.min(40,stations[best]*.025)){path.splice(best+1);stations.splice(best+1);}}
  const total=stations.at(-1)!;
  if(path.length<4 || total<100 || total>MAX_ROUTE_M)throw new Error(`Rideable route distance must be between ${height(100)} and ${dist(MAX_ROUTE_M,0)}.`);
  if(dropElevationOutliers(path,stations)+dropElevationRuns(path,stations))warnings.push("Elevation readings far off their neighbours were set to the road's height around them.");
  const known=path.flatMap((p,i)=>Number.isFinite(p.y)?[i]:[]);
  if(known.length===0){warnings.push("No elevation data: the road will be level.");path.forEach(p=>p.y=0);}
  else {
    if(known.length<path.length)warnings.push("Missing elevations were interpolated between recorded samples.");
    let next=0;
    for(let i=0;i<path.length;i++) {
      while(next<known.length-1 && known[next]<i)next++;
      const b=known[next],a=known[Math.max(0,next-1)];
      if(!Number.isFinite(path[i].y))path[i].y=a===b?path[a].y:path[a].y+(path[b].y-path[a].y)*Math.max(0,Math.min(1,(stations[i]-stations[a])/(stations[b]-stations[a])));
    }
  }
  // A noisy altitude (a phone's GPS) is smoothed over 200 m; a barometer's stays as recorded.
  if(known.length){const ys=path.map(p=>p.y),noise=elevationNoise(ys,stations);if(noise>NOISY_ELEVATION_M){smoothByDistance(ys,stations,NOISY_SMOOTH_M).forEach((y,i)=>path[i].y=y);warnings.push(`Noisy elevation (about ${height(noise)} sample to sample, a GPS altitude) was smoothed over ${height(2*NOISY_SMOOTH_M)}.`);}}
  const last=path.at(-1)!,closed=Math.hypot(last.x-path[0].x,last.z-path[0].z)<=Math.min(40,total*.025);
  // Room under the 20,000 a route holds for the points the repeated streets add below.
  const n=Math.min(16000,Math.max(4,Math.ceil(total/15))),resampled:TrackControlPoint[]=[];
  let cursor=0;
  for(let i=0;i<=n;i++){
    const s=i/n*total;while(cursor<path.length-2 && stations[cursor+1]<s)cursor++;
    const a=path[cursor],b=path[cursor+1],t=(s-stations[cursor])/(stations[cursor+1]-stations[cursor]);
    resampled.push({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,z:a.z+(b.z-a.z)*t});
  }
  if(closed && Math.hypot(resampled.at(-1)!.x-resampled[0].x,resampled.at(-1)!.z-resampled[0].z)<15)resampled.pop();
  // A street recorded twice becomes one road: later passes snap onto the first.
  const merged=snapRepeatedPasses(resampled,closed);
  if(merged.snapped>=8)warnings.push("Streets ridden more than once were merged into one road.");
  resampled.splice(0,resampled.length,...merged.points);
  if(resampled.length>20000)throw new Error("This route's road needs more than 20,000 points (a long route that doubles back on itself a lot): choose a part of it, or a shorter route.");
  // Barometric drift: a loop ends where it started, so its closing height error is spread evenly.
  if(closed && known.length){
    const drift=resampled.at(-1)!.y-resampled[0].y,span=resampled.length;
    if(Number.isFinite(drift))resampled.forEach((p,i)=>{p.y-=drift*i/span;});
  }
  // Loops start on the nearest straight so the start/finish line is never bent round a corner.
  if(closed){const seam=straightSeam(resampled);if(seam>0)resampled.splice(0,resampled.length,...resampled.slice(seam),...resampled.slice(0,seam));}
  const count=resampled.length,base=resampled[0].y;
  const controls=resampled.map((p,i)=>{
    let y=0;
    for(let k=-2;k<=2;k++) y+=resampled[closed?(i+k+count)%count:Math.max(0,Math.min(count-1,i+k))].y;
    return {...p,y:y/5-base};
  });
  let clamped=false;
  for(let pass=0;pass<4;pass++) for(const direction of [1,-1]) for(let j=0;j<count;j++){
    const i=direction===1?j:count-1-j,neighbor=i-direction;
    if(!closed && (neighbor<0 || neighbor>=count))continue;
    const a=controls[(neighbor+count)%count],b=controls[i],limit=.2*Math.hypot(b.x-a.x,b.z-a.z);
    const dy=b.y-a.y;if(Math.abs(dy)>limit){b.y=a.y+Math.sign(dy)*limit;clamped=true;}
  }
  if(clamped)warnings.push("Elevation spikes were smoothed and steep sample-to-sample grades limited to 20%.");
  // One height wherever the ride meets itself: repeated streets, crossings and junctions.
  {const unified=unifyRepeatedPasses(controls,controls.map(p=>p.y),closed);controls.forEach((p,i)=>p.y=unified[i]);}
  if(!closed)warnings.push("Point-to-point route: finish at the original endpoint, without an invented return road.");
  // Without its hooks (a few metres into a side street and back), as the server rides it: the
  // preview's numbers are the ride's (they read 10.21 km for a road ridden at 10.02).
  const map=withoutHooks({closed,length:createRouteCurve(controls,closed).getLength(),controlPoints:controls,meta:{name:name.trim().slice(0,80)||"Imported route",description:"",seed:42,biome:"alpine",weather:"sunny",world:"alpine",geoReference:{latitude:lat0,longitude:lon0,projectionLatitude,elevationOrigin:base},imported:{format,sourcePoints:points.length,warnings,...(recordedAt?{recordedAt}:{}),...(ride?{ride}:{})}}},{keepTurns:true});
  map.meta.description=`${(map.length/1000).toFixed(2)} km · ${closed?"circuit":"point-to-point"}`;
  if(map.length<100)throw new Error(`Rideable route distance must be between ${height(100)} and ${dist(MAX_ROUTE_M,0)}: this one is ${height(map.length)} once its GPS glitches are taken out.`);
  // The road's own length (its climbs, its curves) is what the server holds to the limit: one
  // 300.2 km long was previewed here and refused there.
  if(map.length>MAX_ROUTE_M)throw new Error(`This route is ${dist(map.length)}: a route can be up to ${dist(MAX_ROUTE_M,0)}. Choose a part of it.`);
  return {warnings,map};
}

/** Zwift's own islands (Watopia, the Makuri Islands) lie on made-up coordinates in the Pacific. */
const ZWIFT_ISLANDS={latMin:-12,latMax:-10.5,lonMin:165.5,lonMax:167.5};
/** FIT's manufacturer ids for virtual worlds (Garmin's FIT profile): Zwift, MyWhoosh. */
export const ZWIFT_FIT_MANUFACTURER=260,MYWHOOSH_FIT_MANUFACTURER=331;
/** The virtual world a ride was recorded in (by its FIT's maker, or on Zwift's islands), or null.
 *  Its roads are the world's own: Zwift's on no map, MyWhoosh's only loosely on the real places it
 *  draws (a MyWhoosh Zurich ride matched under half of Zurich's streets, and the real ground under
 *  its line climbed 1,300 m where the ride climbed 500). */
export function virtualWorld(points:readonly GpxPoint[],manufacturer:number|null):"Zwift"|"MyWhoosh"|null{
  if(manufacturer===ZWIFT_FIT_MANUFACTURER)return "Zwift";
  if(manufacturer===MYWHOOSH_FIT_MANUFACTURER)return "MyWhoosh";
  const on=points.filter(p=>p.lat>=ZWIFT_ISLANDS.latMin&&p.lat<=ZWIFT_ISLANDS.latMax&&p.lon>=ZWIFT_ISLANDS.lonMin&&p.lon<=ZWIFT_ISLANDS.lonMax).length;
  return on>points.length/2?"Zwift":null;
}
/** A route that can't be put on the map (a virtual world's): ridden Stylized, its distance and
 *  climbs as recorded. */
function offTheMap(route:RouteImport,world:"Zwift"|"MyWhoosh"):RouteImport{
  const {geoReference:_,...meta}=route.map.meta,why=`Recorded in ${world}: its roads are ${world}'s own, not the map's. It rides Stylized: its distance and climbs as you rode them, with scenery of your choice.`;
  return {...route,warnings:[why,...route.warnings],map:{...route.map,meta}};
}

export async function importRouteFile(file:File):Promise<RouteImport> {
  if(file.size>MAX_ROUTE_FILE_BYTES)throw new Error("Choose a GPX or FIT file smaller than 25 MB (the same ride as a FIT file is a tenth the size).");
  const format=file.name.toLowerCase().endsWith(".fit")?"fit":file.name.toLowerCase().endsWith(".gpx")?"gpx":null;
  if(!format)throw new Error("Choose a .gpx or .fit route file.");
  const fit=format==="fit"?readFit(await file.arrayBuffer()):null;
  // A FIT's gaps (not ridden through) make parts to choose from, as a GPX's do.
  const parsed:{points:GpxPoint[];warnings:string[];parts?:{label:string;points:GpxPoint[]}[];name?:string}=fit?joinGpxSegments([fit.points]):parseGpxRoute(await file.text());
  // A name a person gave it (the track's, the file's), never a device's id: else the day ridden.
  const name=importedRouteName(file.name,parsed.name,parsed.points[0]?.time);
  const route=routeFromPoints(name,parsed.points,format,parsed.warnings);
  const world=virtualWorld(parsed.points,fit?.manufacturer??null);
  return {...(world?offTheMap(route,world):route),parts:parsed.parts,parserWarnings:parsed.warnings,sourceName:name};
}
