import {generateRoad,ROAD_PROFILES} from "./roadGen";
import {createRouteCurve} from "./routeCurve";
import type {MapData} from "./mapFormat";
export interface CustomRouteOptions {name:string;world:string;distanceKm:number;hilliness:number;twistiness:number;seed:number}
export const DEFAULT_CUSTOM_ROUTE:CustomRouteOptions={name:"My route",world:"alpine",distanceKm:20,hilliness:.45,twistiness:.35,seed:42};
export function customRouteOptions(value:unknown):CustomRouteOptions {
  const input=value as Partial<CustomRouteOptions>;
  if(!input || typeof input!=="object" || typeof input.name!=="string" || !Object.hasOwn(ROAD_PROFILES,input.world??""))throw new Error("Choose a route name and scenery.");
  if(![input.distanceKm,input.hilliness,input.twistiness,input.seed].every(v=>typeof v==="number"&&Number.isFinite(v)) || input.distanceKm!<1 || input.distanceKm!>200 || input.hilliness!<0 || input.hilliness!>1 || input.twistiness!<0 || input.twistiness!>1 || !Number.isInteger(input.seed)||input.seed!<0||input.seed!>2147483647)throw new Error("Route settings must use 1–200 km, valid terrain sliders and a whole-number seed.");
  return {name:input.name.trim().slice(0,80)||"My route",world:input.world!,distanceKm:input.distanceKm!,hilliness:input.hilliness!,twistiness:input.twistiness!,seed:input.seed!};
}
export function buildCustomRoute(value:unknown):MapData {
  const options=customRouteOptions(value);
  const road=generateRoad({seed:options.seed,world:options.world,profile:{targetLengthM:options.distanceKm*1000,hilliness:options.hilliness,twistiness:options.twistiness*.65,topology:"loop",cps:Math.max(48,Math.min(600,Math.round(options.distanceKm*10)))}});
  const length=createRouteCurve(road.controlPoints,true).getLength(),scale=options.distanceKm*1000/length,start=road.controlPoints[0];
  const controlPoints=road.controlPoints.map(p=>({x:(p.x-start.x)*scale,y:start.y+(p.y-start.y)*scale,z:(p.z-start.z)*scale}));
  const actualLength=createRouteCurve(controlPoints,true).getLength();
  return {closed:true,length:actualLength,controlPoints,meta:{name:options.name,description:`${(actualLength/1000).toFixed(1)} km custom loop`,seed:options.seed,world:options.world,
    biome:options.world==="desert"||options.world==="sunset_dunes"?"desert":options.world==="fjord"?"coastal":"alpine",weather:options.world==="sunset_dunes"?"sunset":"sunny",custom:options}};
}
