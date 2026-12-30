import { createHash,randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile,rename,rm,readdir,stat } from "node:fs/promises";
import { join } from "node:path";
import type { MapData } from "@shared/mapFormat";
import {detectClimbs} from "@shared/climbs";
import {riddenRoute} from "@shared/routeHooks";
import {STREETS_VERSION} from "./rideWidths";
import {withPiers} from "./piers";
import {tunnelsDue} from "./tunnels";
import {withStreetLayout} from "./streetLayout";
import {withLandmarks} from "./landmarks";
import {withForts} from "./fortifications";
import {withSkyline} from "./skyline";
import {LANDMARKS_VERSION,PIERS_VERSION} from "@shared/routeWorld";
import { validateImportedRoute } from "@shared/importedRoute";
import {prepareRealTerrainOffThread as prepareRealTerrain,withTunnelsOffThread} from "./terrainJobs";
import {boundGrades} from "./roadProfileFit";
import type {TerrainProgress} from "@shared/realTerrain";

const directory=join(process.cwd(),"maps","imported");
export const IMPORTED_ROUTE_ID=/^route_[a-f0-9]{32}$/;
const cache=new Map<string,MapData>();
/** The most the imported routes (their files, upgraded copies and worlds) may take on disk, in
 *  bytes: anyone may import one, so past it new routes are refused before any work (those kept stay
 *  rideable) and upgrades are derived on load instead of kept. OPENPACK_IMPORTED_MAX_MB sets it
 *  (2 GB). Read from disk again every 10 minutes: the worlds are written on the terrain worker. */
const importedMax=()=>(Number(process.env.OPENPACK_IMPORTED_MAX_MB)||2048)*2**20;
let importedBytes=-1,importedAt=0;
/** The least a route's file takes (a few points' JSON). */
const ROUTE_MIN_BYTES=1024;
async function importedUsed():Promise<number>{
  if(importedBytes>=0&&Date.now()-importedAt<600_000)return importedBytes;
  let n=0;
  for(const dir of [directory,join(directory,"upgraded"),join(directory,"world")]){
    try{for(const name of await readdir(dir)){const s=await stat(join(dir,name));if(s.isFile())n+=s.size;}}catch{/* none yet */}
  }
  importedAt=Date.now();
  return importedBytes=n;
}
/** Worlds no route points to any more (the one before an upgrade, a preparation cancelled or
 *  refused) go once a day old: they are content-addressed, and nothing but a route reads them.
 *  (A world younger than that may be a preparation's, its route not saved yet.) Bytes freed. */
export async function sweepWorlds(dir=directory,now=Date.now()):Promise<number>{
  // (Routes held in memory: a world derived on load, kept nowhere else when storage is full.)
  const referenced=new Set<string>([...cache.values()].flatMap(m=>m.meta.realWorld?.hash?[m.meta.realWorld.hash]:[]));
  for(const routes of [dir,join(dir,"upgraded")]){
    // (A folder that can't be read, not just missing: nothing can be said of its routes' worlds.)
    let names:string[];
    try{names=await readdir(routes);}catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")continue;return 0;}
    for(const name of names){
      if(!name.endsWith(".json"))continue;
      const text=await readFile(join(routes,name),"utf8").catch(()=>null);
      // (A route unreadable now keeps every world: nothing can be said of its own.)
      if(text===null)return 0;
      for(const m of text.matchAll(/"hash":"([a-f0-9]{64})"/g))referenced.add(m[1]);
    }
  }
  let freed=0;
  const worlds=join(dir,"world");
  for(const name of await readdir(worlds).catch(()=>[] as string[])){
    const hash=/^([a-f0-9]{64})\.json\.gz$/.exec(name)?.[1];
    if(!hash||referenced.has(hash))continue;
    const s=await stat(join(worlds,name)).catch(()=>null);
    if(!s||now-s.mtimeMs<86_400_000)continue;
    await rm(join(worlds,name),{force:true});freed+=s.size;
  }
  if(freed)importedBytes=-1;
  return freed;
}
export const ROUTE_STORAGE_FULL="Route storage is full right now: ride one of your saved routes, or try again later.";
/** Served routes lose GPS hooks (see routeHooks); the stored file stays as imported, so a
 *  re-import of the same ride keeps its identity. */
/** Loads of each imported route: each may be a newer copy (prepared again for new street data, its
 *  layout arrived), and work kept from a route is made again after one (server.ts, mapVersion). */
const loads=new Map<string,number>();
/** What an imported route says of itself (meta.description): its length, a loop or not, real terrain. */
const describe=(map:MapData)=>`${(map.length/1000).toFixed(2)} km · ${map.closed?"circuit":"point-to-point"}${map.meta.terrain?" · real terrain":""}`;
/** The route as served: its hooks cut, and its description the length ridden when it said the
 *  stored one (10.36 km for a road ridden at 10.02). */
export function servedRoute(stored:MapData):MapData{
  const map=riddenRoute(stored);
  return map!==stored&&stored.meta.description===describe(stored)?{...map,meta:{...map.meta,description:describe(map)}}:map;
}
function remember(id:string,stored:MapData){const map=servedRoute(stored);if(cache.size>=64)cache.delete(cache.keys().next().value!);cache.set(id,map);loads.set(id,(loads.get(id)??0)+1);return map;}
/** The load this map is of an imported route, while it is the one kept; undefined otherwise. */
export function importedLoad(id:string,map:MapData):number|undefined{return cache.get(id)===map?loads.get(id):undefined;}
/** The latest load of an imported route (undefined: none since the server started). */
export function latestImportedLoad(id:string):number|undefined{return loads.get(id);}
/** Whether this server has the imported route (kept, or its file), without loading it. */
export function importedRouteExists(id:string):boolean{return IMPORTED_ROUTE_ID.test(id)&&(cache.has(id)||existsSync(join(directory,`${id}.json`)));}
/** `real`: prepared on real streets (`prepare`: by the terrain worker unless given, as a test does). */
export async function registerImportedRoute(value:unknown,real?:{signal:AbortSignal;onProgress:(event:TerrainProgress)=>void;prepare?:typeof prepareRealTerrain}):Promise<MapData> {
  let map=validateImportedRoute(value,!!real);
  // Storage full (no room left for even the smallest route): said before any work (a refused route
  // used to be prepared whole first).
  if(await importedUsed()+ROUTE_MIN_BYTES>importedMax())throw new Error(ROUTE_STORAGE_FULL);
  if(real)map=await (real.prepare??prepareRealTerrain)(map,real.onProgress,real.signal);
  if(real?.signal.aborted)throw new DOMException("Terrain preparation cancelled","AbortError");
  return saveRoute(finished(map),real?.signal);
}
/** A stored route's profile within the road's grade bound (routes prepared before the bound came
 *  last in the profile could carry a wall where two passes share a height). */
function boundedProfile(map:MapData):MapData{
  const closed=map.closed!==false,heights=map.controlPoints.map(p=>p.y);
  if(!boundGrades(map.controlPoints,heights,closed))return map;
  return {...map,controlPoints:map.controlPoints.map((p,i)=>({...p,y:Math.round(heights[i]*1000)/1000}))};
}
/** Description and climbs (timed KOM segments) of the final road. */
function finished(map:MapData):MapData{
  const climbs=detectClimbs(map.controlPoints,map.closed!==false,map.length),{segments:_,...meta}=map.meta;
  return {...map,meta:{...meta,description:describe(map),...(climbs.length?{segments:climbs}:{})}};
}
/**
 * Routes prepared before the one road network (street data version 5) are prepared again: the
 * stored route is matched anew (its points are the recording, already on the streets) with the
 * current matcher, and its world rebuilt with the ridden ways in it, from the cached map, terrain
 * and layout data. Its profile follows the stored one. On any failure it stays as it was (logged).
 */
async function withRideNetwork(map:MapData,prepare:typeof prepareRealTerrain):Promise<MapData>{
  const r=map.meta.realWorld;
  if(!r||!map.meta.geoReference||r.streets===STREETS_VERSION)return map;
  try{
    const rebuilt=await prepare(map,()=>{},AbortSignal.timeout(180000));
    // (Without its map data, offline, it comes back without a world.)
    if(rebuilt.meta.realWorld?.streets!==STREETS_VERSION){console.warn(`[route] ${map.meta.routeId} not rebuilt: ${rebuilt.meta.imported?.warnings.find(w=>w.startsWith("Map data unavailable"))??"no world made"}`);return map;}
    console.log(`[route] ${map.meta.routeId} rebuilt on the one road network: ${(map.length/1000).toFixed(2)} → ${(rebuilt.length/1000).toFixed(2)} km, ${rebuilt.meta.realWorld.counts.roads} roads`);
    return finished(rebuilt);
  }catch(error){console.warn(`[route] ${map.meta.routeId} not rebuilt: ${(error as Error).message}`);return map;}
}
/** Called with a server-validated import or a server-generated custom route. */
export async function saveRoute(map:MapData,signal?:AbortSignal):Promise<MapData>{
  const hash=createHash("sha256").update(JSON.stringify(map)).digest("hex");
  const id=`route_${hash.slice(0,32)}`;
  map.meta.routeId=id;map.meta.seed=parseInt(hash.slice(0,8),16);
  await mkdir(directory,{recursive:true});
  const path=join(directory,`${id}.json`),payload=JSON.stringify(map);
  let previous:MapData|undefined;
  try{previous=JSON.parse(await readFile(path,"utf8")) as MapData;}catch{/* New or incomplete prior save: atomically publish a complete record. */}
  if(previous && JSON.stringify(previous)!==payload)throw new Error("A saved route with this identity has different content. Import under a new name.");
  if(!previous){
    if(await importedUsed()+payload.length>importedMax()){console.warn(`[route] refused ${id}: imported routes at their ${importedMax()>>20} MB budget`);throw new Error(ROUTE_STORAGE_FULL);}
    const temp=join(directory,`${id}-${randomUUID()}.tmp`);
    try{await writeFile(temp,payload);if(signal?.aborted)throw new DOMException("Terrain preparation cancelled","AbortError");await rename(temp,path);importedBytes+=payload.length;}
    finally{await rm(temp,{force:true});}
  }
  return remember(id,map);
}
/** The upgraded form of an imported route (street data, layout, piers, places of worship), kept
 *  beside it: deriving it reads the cached tiles four times, tens of seconds on a busy machine, and
 *  would repeat after every server start. Used while its upgrades are current. */
const upgradedPath=(id:string)=>join(directory,"upgraded",`${id}.json`);
/** A route's upgrades (street data, piers, places of worship) and this build's version of each. */
const UPGRADES=[["streets",STREETS_VERSION],["piers",PIERS_VERSION],["landmarks",LANDMARKS_VERSION]] as const;
/** Whether a route's upgrades are each at least another's. */
const atLeast=(map:MapData,other:MapData|undefined)=>UPGRADES.every(([k])=>(map.meta.realWorld?.[k]??0)>=(other?.meta.realWorld?.[k]??0));
/** The upgraded copy kept of a route: undefined for none (missing, not a route, or a newer build's,
 *  rolled back to this one), null when it can't be read now (said). */
async function keptCopy(id:string):Promise<MapData|null|undefined>{
  try{
    const read=JSON.parse(await readFile(upgradedPath(id),"utf8"));
    return Array.isArray(read?.controlPoints)&&read.meta?.realWorld&&UPGRADES.every(([k,v])=>(read.meta.realWorld[k]??0)<=v)?read as MapData:undefined;
  }catch(error){
    if((error as NodeJS.ErrnoException).code==="ENOENT"||error instanceof SyntaxError)return undefined;
    console.warn(`[route] ${id} upgraded copy unreadable: ${(error as Error).message}`);return null;
  }
}
async function keepUpgraded(id:string,map:MapData){
  // Never over a copy with newer upgrades, or one that can't be read: the one kept now, not the
  // one there when the load began.
  const now=await keptCopy(id);
  if(now===null||!atLeast(map,now))return;
  const path=upgradedPath(id),temp=`${path}.${randomUUID()}.tmp`,payload=JSON.stringify(map),before=await stat(path).then(s=>s.size,()=>0);
  if(await importedUsed()-before+payload.length>importedMax())return;
  try{await mkdir(join(directory,"upgraded"),{recursive:true});await writeFile(temp,payload);await rename(temp,path);importedBytes+=payload.length-before;}
  catch{/* derived again next time */}finally{await rm(temp,{force:true});}
}
/** One load of a route at a time: a second, begun before the first's copy was kept, was served (and
 *  kept) from the older copy it had read. */
const loading=new Map<string,Promise<MapData>>();
/** `prepare`: the terrain worker unless given (a test). */
export async function loadImportedRoute(id:string,prepare=prepareRealTerrain):Promise<MapData> {
  if(!IMPORTED_ROUTE_ID.test(id))throw new Error("Invalid imported route ID.");
  const cached=cache.get(id);if(cached)return cached;
  let pending=loading.get(id);
  if(!pending){pending=loadOnce(id,prepare).finally(()=>loading.delete(id));loading.set(id,pending);}
  return pending;
}
/** A route's layout, fortifications or skyline came in (background queries; the next load has them):
 *  its copy kept goes, and a load under way then keeps none (it was made without them). */
const answered=new Set<string>();
const arrived=(id:string)=>()=>{cache.delete(id);answered.add(id);};
async function loadOnce(id:string,prepare:typeof prepareRealTerrain):Promise<MapData> {
  answered.delete(id);
  try{
    const kept=await keptCopy(id);
    let map:MapData|undefined;
    try{
      const r=kept?.meta.realWorld;
      // The street layout and fortifications may arrive later (background queries): they alone are checked again.
      if(kept&&r&&r.streets===STREETS_VERSION&&r.piers===PIERS_VERSION&&r.landmarks===LANDMARKS_VERSION)map=await withSkyline(await withForts(await withStreetLayout(kept,arrived(id)),arrived(id)),arrived(id));
    }catch{/* derived again below */}
    // Routes prepared before a street-data rule get it on load (the stored file stays as imported):
    // the one road network, then mapped layout widths, then piers, places of worship and fortifications on the layout's world.
    // Not prepared again (offline, busy), it goes on from the copy kept, not the older stored file.
    if(!map){
      const stored=JSON.parse(await readFile(join(directory,`${id}.json`),"utf8")) as MapData,rebuilt=await withRideNetwork(stored,prepare);
      map=await withSkyline(await withForts(await withLandmarks(await withPiers(await withStreetLayout(rebuilt===stored&&kept&&atLeast(kept,stored)?kept:rebuilt,arrived(id)))),arrived(id)),arrived(id));
    }
    map=boundedProfile(tunnelsDue(map)?await withTunnelsOffThread(map):map);
    if(map.meta.realWorld&&map!==kept&&kept!==null)void keepUpgraded(id,map);
    return answered.delete(id)?servedRoute(map):remember(id,map);
  }
  catch{throw new Error("This imported route is unavailable on this server. Upload its GPX or FIT file again.");}
}
