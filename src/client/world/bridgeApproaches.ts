import {RoadKind,type WorldRoad} from "@shared/routeWorld";
import {SURFACE_JOIN_OVERLAP} from "./surfaceJoins";

/** Separately mapped paths continue onto a deck at its own level. Their last
 * terrain cell cannot drape down to the crossing underneath the abutment. Split
 * just that approach into the existing deck renderer, keeping its mapped width. */
export type ApproachRoad=WorldRoad&{approach?:[boolean,boolean]};
export function bridgeApproaches(roads:readonly WorldRoad[],ground:(x:number,z:number)=>number,deck?:(x:number,z:number)=>{y:number;d:number}|null):ApproachRoad[]{
  const ends=new Map<string,WorldRoad[]>(),key=(x:number,z:number)=>`${Math.round(x)},${Math.round(z)}`;
  for(const r of roads)if(r.bridge&&r.kind>=RoadKind.Path)for(const i of [0,r.pts.length-2]){
    const k=key(r.pts[i],r.pts[i+1]),list=ends.get(k);if(list)list.push(r);else ends.set(k,[r]);
  }
  return roads.flatMap(road=>{
    if(road.bridge||road.ride||road.dup||road.unpaved||road.kind<RoadKind.Path||road.kind===RoadKind.Steps)return [road];
    const p=road.pts,n=p.length/2,st=[0];for(let i=1;i<n;i++)st.push(st[i-1]+Math.hypot(p[i*2]-p[i*2-2],p[i*2+1]-p[i*2-1]));
    const raised=(i:number)=>{
      const x=p[i],z=p[i+1];
      if(!ends.get(key(x,z))?.some(r=>[0,r.pts.length-2].some(j=>Math.hypot(x-r.pts[j],z-r.pts[j+1])<.2)))return false;
      const upper=deck?.(x,z);return !!upper&&upper.d<12&&upper.y-ground(x,z)>2;
    };
    const total=st[n-1],start=raised(0)?Math.min(total,SURFACE_JOIN_OVERLAP):0,end=raised(p.length-2)?Math.max(0,total-SURFACE_JOIN_OVERLAP):total;
    if(!start&&end===total)return [road];
    const part=(from:number,to:number,bridge:boolean)=>{
      const pts:number[]=[];
      const at=(s:number)=>{let i=1;while(i<n-1&&st[i]<s)i++;const t=(s-st[i-1])/Math.max(1e-9,st[i]-st[i-1]);pts.push(p[i*2-2]+(p[i*2]-p[i*2-2])*t,p[i*2-1]+(p[i*2+1]-p[i*2-1])*t);};
      at(from);for(let i=1;i<n-1;i++)if(st[i]>from&&st[i]<to)pts.push(p[i*2],p[i*2+1]);at(to);
      return {...road,pts,sec:undefined,...(bridge?{bridge:1 as const,approach:[from===0&&start>0,to===total&&end<total] as [boolean,boolean]}:{})};
    };
    if(start>=end)return [part(0,total,true)];
    return [...(start?[part(0,start,true)]:[]),part(start,end,false),...(end<total?[part(end,total,true)]:[])];
  });
}
