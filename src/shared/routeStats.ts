// A route's headline numbers (distance, climb, steepest 100 m, steepest sustained climb and descent),
// shown before it is ridden and used to match routes to modes (a workout needs a training road).
import type { MapData } from "@shared/mapFormat";

/** Headline numbers. The climb is the road's own: every metre up its heights take the rider (smoothed
 *  over ±25 m it left out the small rises the road keeps: a route listed at 3,150 m rode 3,400).
 *  Grades come from heights smoothed over ±25 m, so a single spike is never the max grade.
 *  `maxGrade`: the steepest 100 m either way (a kick); `climbGrade` / `descentGrade`: the steepest
 *  500 m up / down (what an effort has to ride through: about a minute at 30 km/h), in %. A loop's
 *  climb and grades run on across its line. */
export function routeStats(map: Pick<MapData, "controlPoints" | "length" | "closed">) {
  const pts=map.controlPoints,n=pts.length,dist=new Float64Array(n),closed=map.closed!==false;
  for(let i=1;i<n;i++)dist[i]=dist[i-1]+Math.hypot(pts[i].x-pts[i-1].x,pts[i].z-pts[i-1].z);
  const smooth=new Float64Array(n);
  for(let i=0,a=0,b=0,sum=0;i<n;i++){
    while(b<n&&dist[b]<=dist[i]+25){sum+=pts[b].y;b++;}
    while(dist[a]<dist[i]-25){sum-=pts[a].y;a++;}
    smooth[i]=sum/(b-a);
  }
  let climb=0;
  for(let i=1;i<n;i++)if(pts[i].y>pts[i-1].y)climb+=pts[i].y-pts[i-1].y;
  // A loop climbs on across its line too.
  if(closed&&n>1&&pts[0].y>pts[n-1].y)climb+=pts[0].y-pts[n-1].y;
  // A loop read twice round, so a stretch across the line counts whole.
  const lap=n?dist[n-1]+(closed?Math.hypot(pts[0].x-pts[n-1].x,pts[0].z-pts[n-1].z):0):0;
  const at=(k:number)=>k<n?dist[k]:dist[k-n]+lap,last=closed?2*n-1:n-1;
  const steepest=(window:number)=>{
    let up=0,down=0;
    for(let i=0,j=0;i<n;i++){
      if(j<i)j=i;
      while(j<last&&at(j)-at(i)<window)j++;
      const run=at(j)-at(i);if(run<window)break;
      const grade=(smooth[j%n]-smooth[i])/run*100;
      up=Math.max(up,grade);down=Math.max(down,-grade);
    }
    return {up,down};
  };
  const kick=steepest(100),sustained=steepest(500);
  // maxGrade: the steepest 100 m either way (what a workout's road must not have); kickUp: uphill
  // only (the route's MAX GRADE as a rider reads it: a climb, not a descent).
  return {distanceKm:map.length/1000,climb:Math.round(climb),maxGrade:Math.max(kick.up,kick.down),kickUp:kick.up,climbGrade:sustained.up,descentGrade:sustained.down,loop:closed};
}
/** A route's grades as the lists show them and every mode check reads them (to a tenth of a
 *  percent), so a route listed as flat is the same route the ride takes as flat. */
export function listedGrades(map: Pick<MapData, "controlPoints" | "length" | "closed">) {
  const s=routeStats(map),tenth=(x:number)=>Math.round(x*10)/10;
  return {climb:s.climb,maxGrade:tenth(s.maxGrade),kickUp:tenth(s.kickUp),climbGrade:tenth(s.climbGrade),descentGrade:tenth(s.descentGrade)};
}
