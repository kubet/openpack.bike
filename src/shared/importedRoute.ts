import type { MapData, TrackControlPoint } from "./mapFormat";
import { createRouteCurve } from "./routeCurve";
import {validateGeoReference} from "./geography";
import {validRecordedRide} from "./recordedRide";
import {hookFreeIndices,turnsBackWide} from "./routeHooks";

/** Rebuild trusted metadata/length; discard unexpected fields from uploaded JSON. `prepared`: it is
 *  to be prepared on real streets. */
export function validateImportedRoute(value:unknown,prepared=false):MapData {
  if(!value || typeof value!=="object")throw new Error("Missing route data.");
  const input=value as Partial<MapData>,meta=input.meta;
  if(!meta || typeof meta.name!=="string" || !Array.isArray(input.controlPoints) || input.controlPoints.length<4 || input.controlPoints.length>20000 || typeof input.closed!=="boolean")throw new Error("Invalid route metadata or control points.");
  const controlPoints:TrackControlPoint[]=input.controlPoints.map(p=>{
    if(!p || ![p.x,p.y,p.z].every(v=>typeof v==="number" && Number.isFinite(v)) || Math.abs(p.x)>300000 || Math.abs(p.z)>300000 || Math.abs(p.y)>12000)throw new Error("Route coordinate is outside supported bounds.");
    return {x:p.x,y:p.y,z:p.z};
  });
  for(let i=1;i<controlPoints.length;i++)if(Math.hypot(controlPoints[i].x-controlPoints[i-1].x,controlPoints[i].z-controlPoints[i-1].z)<.01)throw new Error("Route contains duplicate consecutive positions.");
  const format=meta.imported?.format;
  if(format!=="gpx" && format!=="fit")throw new Error("Unknown imported route format.");
  const length=createRouteCurve(controlPoints,input.closed).getLength();
  // Turns back the way it came, which a route saved before had cut as hooks (routeHooks.ts): marked
  // only then, so any other route keeps its id. To be prepared on real streets, a wider one too:
  // both its legs are matched onto one street there, and it is a hook.
  const turns=hookFreeIndices(controlPoints,{closed:input.closed}).length<controlPoints.length||prepared&&turnsBackWide(controlPoints,input.closed);
  if(!Number.isFinite(length) || length<100 || length>300000)throw new Error("Route distance must be 100 m–300 km.");
  const geoReference=validateGeoReference(meta.geoReference);
  const recordedTime=typeof meta.imported?.recordedAt==="string"?Date.parse(meta.imported.recordedAt):NaN;
  const recordedAt=Number.isFinite(recordedTime)&&recordedTime>Date.UTC(1990,0,1)&&recordedTime<Date.UTC(2100,0,1)?new Date(recordedTime).toISOString():undefined;
  const world=["alpine","fjord","desert","sunset_dunes","volcanic"].includes(meta.world??"")?meta.world!:"alpine",ride=validRecordedRide(meta.imported?.ride);
  return {closed:input.closed,length,controlPoints,meta:{name:meta.name.trim().slice(0,80)||"Imported route",description:`${(length/1000).toFixed(2)} km · ${input.closed?"circuit":"point-to-point"}`,seed:42,biome:world==="desert"||world==="sunset_dunes"?"desert":world==="fjord"?"coastal":"alpine",weather:world==="sunset_dunes"?"sunset":"sunny",world,
    ...(geoReference?{geoReference}:{}),imported:{format,sourcePoints:Math.min(200000,Math.max(4,Number(meta.imported?.sourcePoints)||controlPoints.length)),warnings:Array.isArray(meta.imported?.warnings)?meta.imported.warnings.filter((s):s is string=>typeof s==="string").slice(0,8).map(s=>s.slice(0,240)):[],...(recordedAt?{recordedAt}:{}),...(ride?{ride}:{}),...(turns?{turns:true as const}:{})}}};
}
