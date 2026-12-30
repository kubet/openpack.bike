import { CatmullRomCurve3, Vector3 } from "three";
import type { TrackControlPoint, MapData } from "./mapFormat";
import {windForWeather,headwindForHeading,CRR_GRAVEL,CRR_PAVING,ROLLING_RESISTANCE} from "./ridePhysics";
import {RideSurface,surfaceOf} from "./rideSection";
import {RoadKind} from "./routeWorld";

/** Renderer, importer and authority use the same spline and arc-length table. */
export function createRouteCurve(points: TrackControlPoint[], closed=true): CatmullRomCurve3 {
  let estimate=0;
  for(let i=1;i<points.length+(closed?1:0);i++) {
    const a=points[i-1],b=points[i%points.length];
    estimate+=Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
  }
  const curve=new CatmullRomCurve3(points.map(p=>new Vector3(p.x,p.y,p.z)),closed,"centripetal",.5);
  curve.arcLengthDivisions=Math.min(200000,Math.max(1024,Math.ceil(estimate/4),points.length*12));
  return curve;
}

/** The arc-length station (m along the curve) of each of its `count` control points: the station
 *  a route point really lies at (the control polyline's own length differs from the curve's by
 *  metres over kilometres, so proportional stations drift). */
export function curveStations(curve:CatmullRomCurve3,count:number,closed:boolean):Float64Array{
  const lengths=curve.getLengths(),divisions=lengths.length-1,out=new Float64Array(count),segments=closed?count:count-1;
  for(let i=0;i<count;i++){
    const f=Math.min(divisions,i/Math.max(1,segments)*divisions),k=Math.floor(f),t=f-k;
    out[i]=k>=divisions?lengths[divisions]:lengths[k]+(lengths[k+1]-lengths[k])*t;
  }
  return out;
}

export function routeStation(s:number,length:number,closed=true):number {
  if(!Number.isFinite(s) || !(length>0)) return 0;
  return closed?((s%length)+length)%length:Math.max(0,Math.min(length,s));
}
export function routeDelta(b:number,a:number,length:number,closed=true):number {
  let d=b-a;
  if(closed) { if(d>length/2)d-=length;if(d< -length/2)d+=length; }
  return d;
}
export function routeGradeSamples(map:MapData):number[] {
  return routeEnvironmentSamples(map).grades;
}
/** How many samples a route's environment takes (one each 8 m, 256 to 40 000). */
export const environmentSamples=(length:number)=>Math.max(256,Math.min(40000,Math.ceil(length/8)));

/** Rolling resistance along a route in `count` samples (as its grades are sampled): each from the
 *  street of the nearest control point (a real-world route carries it: unpaved ways and tracks are
 *  gravel, paths and pedestrian streets paving); tarmac where none is known. Null when it is tarmac
 *  all the way (every route made here, most real ones). */
export function routeRollings(map:MapData,count:number):number[]|null{
  const pts=map.controlPoints,n=pts.length,closed=map.closed!==false;
  if(!n||!pts.some(p=>p.h!==undefined))return null;
  const st=new Float64Array(n+1);
  for(let i=1;i<n;i++)st[i]=st[i-1]+Math.hypot(pts[i].x-pts[i-1].x,pts[i].z-pts[i-1].z);
  st[n]=st[n-1]+(closed?Math.hypot(pts[0].x-pts[n-1].x,pts[0].z-pts[n-1].z):0);
  const total=closed?st[n]:st[n-1],out:number[]=[];let i=0,uneven=false;
  for(let k=0;k<count;k++){
    const s=k/(closed?count:Math.max(1,count-1))*total;
    while(i<n-1&&st[i+1]<s)i++;
    const j=i+1<n&&s-st[i]>st[i+1]-s?i+1:closed&&i+1===n&&s-st[i]>st[n]-s?0:i,c=pts[j];
    const surface=c.h===undefined?RideSurface.Asphalt:surfaceOf(c.k??(c.c?RoadKind.Cycleway:RoadKind.Tertiary),!!c.u);
    const crr=surface===RideSurface.Gravel?CRR_GRAVEL:surface===RideSurface.Paving||surface===RideSurface.Footpath?CRR_PAVING:ROLLING_RESISTANCE;
    if(crr!==ROLLING_RESISTANCE)uneven=true;
    out.push(crr);
  }
  return uneven?out:null;
}

/** The road a room rides (its physics): grade and headwind along the route, and the surface's
 *  rolling resistance where it isn't tarmac. */
export function routeEnvironmentSamples(map:MapData):{grades:number[];headwinds:number[];rollings?:number[]} {
  const curve=createRouteCurve(map.controlPoints,map.closed!==false),tan=new Vector3();
  const count=environmentSamples(map.length);
  const wind=windForWeather(map.meta.weather),grades:number[]=[],headwinds:number[]=[];
  for(let i=0;i<count;i++){
    curve.getTangentAt(i/(map.closed===false?count-1:count),tan);
    grades.push(tan.y/Math.max(.0001,Math.hypot(tan.x,tan.z)));
    headwinds.push(headwindForHeading(wind,tan.x,tan.z));
  }
  const rollings=routeRollings(map,count);
  return rollings?{grades,headwinds,rollings}:{grades,headwinds};
}
