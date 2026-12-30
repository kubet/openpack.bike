import {listedGrades} from "@shared/routeStats";
import {create} from "zustand";
import type {MapData} from "@shared/mapFormat";
/** `source`: a recorded ride ("real" world or "stylized") or a built "loop". */
export interface SavedRoute {name:string;title:string;description?:string;biome:string;weather:string;world?:string;length:number;cps:number;segmentCount:number;saved:true;source?:"real"|"stylized"|"loop";climb?:number;maxGrade?:number;kickUp?:number;climbGrade?:number;descentGrade?:number;/** Where it starts ([latitude, longitude]), on routes placed on the map. */start?:[number,number];closed?:boolean}
const KEY="op:savedRoutes";
function load():SavedRoute[]{try{const items=JSON.parse(localStorage.getItem(KEY)??"[]");return Array.isArray(items)?items.filter(r=>/^route_[a-f0-9]{32}$/.test(r?.name)&&typeof r.title==="string"&&Number.isFinite(r.length)).slice(0,24):[];}catch{return [];}}
export const useSavedRoutes=create<{routes:SavedRoute[]}>(()=>({routes:load()}));
export function rememberRoute(map:MapData){
  if(!map.meta.routeId)return;
  const source=map.meta.realWorld?"real":map.meta.imported?"stylized":"loop";
  const item:SavedRoute={name:map.meta.routeId,title:map.meta.name,description:map.meta.description,biome:map.meta.biome,weather:map.meta.weather,world:map.meta.world,length:map.length,cps:map.controlPoints.length,segmentCount:map.meta.segments?.length??0,saved:true,source,...listedGrades(map),closed:map.closed!==false,...(map.meta.geoReference?{start:[+map.meta.geoReference.latitude.toFixed(5),+map.meta.geoReference.longitude.toFixed(5)] as [number,number]}:{})};
  // The same ride imported again (same name, same kind, length within 2%, the same start when both
  // know theirs) replaces the old copy; two routes drawn under one default title don't.
  const near=(a?:[number,number],b?:[number,number])=>!a||!b||Math.abs(a[0]-b[0])<5e-4&&Math.abs(a[1]-b[1])<5e-4;
  const same=(r:SavedRoute)=>r.name===item.name||(source!=="loop"&&r.source===source&&r.title===item.title&&Math.abs(r.length-item.length)<=item.length*.02&&near(r.start,item.start));
  store([item,...useSavedRoutes.getState().routes.filter(r=>!same(r))].slice(0,24));
}
const LISTED=["length","climb","maxGrade","kickUp","climbGrade","descentGrade"] as const;
/** Kept routes' numbers as the server's copies have them now, asked once a visit, all at once: a
 *  route kept at import went on saying what it was then, after the server prepared it again for new
 *  street data (a list said 73.4 km ↑1,402 m for a road ridden at 73.7 km ↑3,394) or counted its
 *  climb anew. The modes read them too: a workout only offers a road it knows is flat. A route the
 *  server leaves out (busy, or gone) keeps its own until the next visit. */
let measured=false;
export async function measureKeptRoutes(){
  const names=useSavedRoutes.getState().routes.map(r=>r.name);
  if(measured||!names.length)return;measured=true;
  const j=await fetch(`/api/routes/listed?names=${names.join(",")}`).then(res=>res.ok?res.json():null).catch(()=>null) as {routes?:Record<string,Record<string,unknown>>}|null;
  if(!j?.routes){measured=false;return;}
  const now=(r:SavedRoute)=>{const n=j.routes![r.name];return n&&LISTED.every(k=>Number.isFinite(n[k]))?Object.fromEntries(LISTED.map(k=>[k,n[k] as number])):null;};
  const routes=useSavedRoutes.getState().routes,next=routes.map(r=>{const n=now(r);return n?{...r,...n}:r;});
  if(next.some((r,i)=>LISTED.some(k=>r[k]!==routes[i][k])))store(next);
}
export function forgetRoute(name:string){store(useSavedRoutes.getState().routes.filter(r=>r.name!==name));}
/** A name of the rider's choosing (blank: the one it had). */
export function renameRoute(name:string,title:string){const t=title.trim().slice(0,80);if(t)store(useSavedRoutes.getState().routes.map(r=>r.name===name?{...r,title:t}:r));}
function store(routes:SavedRoute[]){useSavedRoutes.setState({routes});try{localStorage.setItem(KEY,JSON.stringify(routes));}catch{/* list lives for this session */}}
/** Label for a route row: what kind of route it is. */
export function routeKindLabel(route:{world?:string;biome:string;saved?:true;source?:SavedRoute["source"]}):string{
  const scenery=(route.world??route.biome).replace("_"," ");
  if(!route.saved)return scenery;
  // Routes saved before the kind was recorded read as plain "Your route".
  return route.source==="real"?"Your ride · Real world":route.source==="stylized"?`Your ride · ${scenery}`:route.source==="loop"?`Your loop · ${scenery}`:`Your route · ${scenery}`;
}
if(typeof window!=="undefined")window.addEventListener("storage",event=>{if(event.key===KEY)useSavedRoutes.setState({routes:load()});});
