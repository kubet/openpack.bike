import type {MapData} from "@shared/mapFormat";
import {decodeElevationBytes,fromBytePlanes,TILE_PLANES,MAX_TERRAIN_TILES,MAX_HORIZON_TILES,type ElevationTile,type RealTerrainData,type TerrainProgress} from "@shared/realTerrain";
import {validateRouteWorld,ROUTE_WORLD_VERSIONS,type RouteWorld} from "@shared/routeWorld";

/** The page is going away (a reload, another address): its requests are cut off, not failing,
 *  and say nothing. */
let leaving=false;
if(typeof addEventListener==="function"){addEventListener("pagehide",()=>{leaving=true;});addEventListener("pageshow",()=>{leaving=false;});}

export class TerrainLoadError extends Error {constructor(message:string,readonly fallback:MapData){super(message);}}

export async function prepareTerrainRoute(map:MapData,signal:AbortSignal,onProgress:(progress:TerrainProgress)=>void):Promise<MapData>{
  const response=await fetch("/api/routes/terrain",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(map),signal});
  if(!response.ok){const body=await response.json().catch(()=>null);throw new Error(body?.error??"Real-terrain preparation is unavailable.");}
  const reader=response.body?.getReader();if(!reader)throw new Error("Terrain preparation did not return a response.");
  const decoder=new TextDecoder();let buffer="",ready:MapData|undefined;
  const consume=(line:string)=>{
    if(!line.trim())return;const event=JSON.parse(line);
    if(event.stage==="error")throw new Error(event.error||"Terrain preparation failed.");
    if(event.stage==="ready"){if(!event.map?.meta?.routeId || !event.map.meta.terrain)throw new Error("Terrain response is incomplete.");ready=event.map;}
    else if(["map","match","tiles","road","world"].includes(event.stage))onProgress(event);
  };
  try{
    for(;;){const {done,value}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});if(buffer.length>3*1024*1024)throw new Error("Terrain response exceeded its limit.");let end;while((end=buffer.indexOf("\n"))>=0){consume(buffer.slice(0,end));buffer=buffer.slice(end+1);}}
    buffer+=decoder.decode();consume(buffer);
  }finally{await reader.cancel().catch(()=>{});}
  if(!ready)throw new Error("Terrain preparation ended before the route was saved. Retry or use generated scenery.");
  return ready;
}

/** Load all prepared tiles before mounting a scene: no mixed real/procedural chunks. */
export async function loadRealTerrain(map:MapData,signal:AbortSignal,onProgress?:(message:string)=>void):Promise<RealTerrainData|null>{
  const manifest=map.meta.terrain;if(!manifest)return null;
  const reference=map.meta.geoReference;
  if(!reference || !map.meta.routeId || manifest.version!==1 || manifest.provider!=="mapzen-terrarium" || !Array.isArray(manifest.tiles) || !manifest.tiles.length || manifest.tiles.length>MAX_TERRAIN_TILES || !Number.isInteger(manifest.zoom) || manifest.zoom<6 || manifest.zoom>13 || !Number.isFinite(manifest.datum))throw new TerrainLoadError("This route's real-terrain data is invalid. Use generated scenery or prepare it again.",map);
  const stop=new AbortController(),combined=AbortSignal.any([signal,stop.signal]),tiles:RealTerrainData["tiles"]=[],buffers=new Map<string,Promise<Float32Array>>();let next=0,completed=0;
  const workers=Array.from({length:Math.min(4,manifest.tiles.length)},async()=>{
    for(;;){if(combined.aborted)throw new DOMException("Route replaced","AbortError");const i=next++;if(i>=manifest.tiles.length)return;const tile=manifest.tiles[i];
      if(!/^[a-f0-9]{64}$/.test(tile.hash)||![tile.x,tile.y].every(v=>Number.isInteger(v)&&v>=0&&v<2**manifest.zoom))throw new Error("Invalid terrain tile manifest.");
      let pending=buffers.get(tile.hash);if(!pending){pending=fetchTile(map.meta.routeId!,tile.hash,combined);buffers.set(tile.hash,pending);}
      tiles[i]={x:tile.x,y:tile.y,heights:await pending};onProgress?.(`Loading real terrain · ${++completed}/${manifest.tiles.length} tiles`);
    }
  });
  try{await Promise.all(workers);}catch(error){stop.abort();await Promise.allSettled(workers);if(signal.aborted)throw error;throw new TerrainLoadError("Real terrain could not be loaded completely. Retry, or keep this route with generated scenery.",map);}
  const horizon=await loadHorizon(map,signal,onProgress);
  return {manifest,reference,tiles,...(horizon?{horizon}:{})};
}

/** A response's body, given up on only when nothing arrives for `stallMs` (a slow link still loads:
 *  a fixed 12 s failed every tile under about 0.33 Mbit/s, the world under about 2). */
class TooLarge extends Error {}
async function body(url:string,signal:AbortSignal,stallMs:number,limit:number):Promise<Uint8Array>{
  const stall=new AbortController(),stalled=()=>stall.abort(new DOMException("No bytes arrived for a while.","TimeoutError"));
  let timer=setTimeout(stalled,stallMs);
  const moved=()=>{clearTimeout(timer);timer=setTimeout(stalled,stallMs);};
  try{
    const response=await fetch(url,{signal:AbortSignal.any([signal,stall.signal])});
    if(!response.ok)throw new Error(`${url.split("/")[2]} returned ${response.status}.`);
    const reader=response.body?.getReader();if(!reader)return new Uint8Array(await response.arrayBuffer());
    const parts:Uint8Array[]=[];let length=0;
    for(;;){const {done,value}=await reader.read();if(done)break;moved();length+=value.length;if(length>limit)throw new TooLarge("The response exceeded its limit.");parts.push(value);}
    const out=new Uint8Array(length);let at=0;for(const part of parts){out.set(part,at);at+=part.length;}
    return out;
  }finally{clearTimeout(timer);stall.abort();}
}
/** Asked again after a failure (a moment's 503, a cut connection, a damaged copy): one tile's
 *  hiccup failed the whole real terrain. */
async function retried<T>(signal:AbortSignal,attempts:number,work:()=>Promise<T>):Promise<T>{
  for(let attempt=1;;attempt++){
    try{return await work();}
    catch(error){
      // Too large stays too large: not fetched again.
      if(signal.aborted||attempt>=attempts||error instanceof TooLarge)throw error;
      await new Promise<void>((resolve,reject)=>{
        const stop=()=>{clearTimeout(t);reject(signal.reason);},t=setTimeout(()=>{signal.removeEventListener("abort",stop);resolve();},500*attempt);
        signal.addEventListener("abort",stop,{once:true});
      });
    }
  }
}

/** One saved elevation tile, sent as byte planes (smaller on the wire), checked against its hash. */
async function fetchTile(routeId:string,hash:string,signal:AbortSignal,attempts=3):Promise<Float32Array>{
  return retried(signal,attempts,async()=>{
    const bytes=fromBytePlanes(await body(`/api/terrain/${routeId}/${hash}?f=${TILE_PLANES}`,signal,12000,4*1024*1024)).buffer;
    if(globalThis.crypto?.subtle){const digest=await crypto.subtle.digest("SHA-256",bytes),actual=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");if(actual!==hash)throw new Error("Terrain tile integrity check failed.");}
    return decodeElevationBytes(bytes);
  });
}

/** The distant landscape is cosmetic: any failure leaves the horizon to the sky and haze. */
async function loadHorizon(map:MapData,signal:AbortSignal,onProgress?:(message:string)=>void):Promise<ElevationTile[]|null>{
  const plan=map.meta.terrain?.horizon;
  if(!plan||!map.meta.routeId||!Number.isInteger(plan.zoom)||plan.zoom<6||plan.zoom>13||!Array.isArray(plan.tiles)||!plan.tiles.length||plan.tiles.length>MAX_HORIZON_TILES)return null;
  if(!plan.tiles.every(t=>/^[a-f0-9]{64}$/.test(t.hash)&&[t.x,t.y].every(v=>Number.isInteger(v)&&v>=0&&v<2**plan.zoom)))return null;
  try{
    onProgress?.("Loading the distant landscape");
    // Asked once: cosmetic, and the loading screen waits for it.
    return await Promise.all(plan.tiles.map(async t=>({x:t.x,y:t.y,heights:await fetchTile(map.meta.routeId!,t.hash,signal,1)})));
  }catch(error){
    if(signal.aborted)throw error;
    if(!leaving)console.warn("[terrain] distant landscape unavailable:",(error as Error).message);
    return null;
  }
}

/** Mapped surroundings are best effort: a failure keeps the ride on real elevation only. */
export async function loadRouteWorld(map:MapData,signal:AbortSignal,onProgress?:(message:string)=>void):Promise<RouteWorld|null>{
  const manifest=map.meta.realWorld;
  if(!manifest||!ROUTE_WORLD_VERSIONS.includes(manifest.version)||!map.meta.routeId||!/^[a-f0-9]{64}$/.test(manifest.hash))return null;
  try{
    onProgress?.("Loading streets, buildings and water");
    // Twice at most: the ride waits for it (a world that never answers held it 30 s, now 60).
    const text=await retried(signal,2,async()=>{
      const text=new TextDecoder().decode(await body(`/api/world/${map.meta.routeId}/${manifest.hash}`,signal,30000,256*1024*1024));
      if(globalThis.crypto?.subtle){const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text)),hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");if(hash!==manifest.hash)throw new Error("World data integrity check failed.");}
      return text;
    });
    return validateRouteWorld(JSON.parse(text));
  }catch(error){
    if(signal.aborted)throw error;
    if(!leaving)console.warn("[world] mapped surroundings unavailable:",(error as Error).message);
    return null;
  }
}
