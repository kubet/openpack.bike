import {createHash,randomUUID} from "node:crypto";
import {mkdir,readFile,readdir,stat,writeFile,rename,rm,utimes} from "node:fs/promises";
import {join} from "node:path";
import type {MapData} from "@shared/mapFormat";
import {createRouteCurve,curveStations} from "@shared/routeCurve";
import {ElevationSampler,planTerrain,planHorizon,decodeElevationBytes,type ElevationTile,type TerrainProgress,type TerrainTileId} from "@shared/realTerrain";
import {decodeTerrariumPng} from "./elevationPng";
import {osmTileService,type OsmTileService} from "./osmTiles";
import {worldStore,type WorldStore} from "./worldStore";
import {planWorldTiles,collectFeatures,assembleWorld,pointInArea,seaWater,type CollectedFeatures} from "./routeWorldBuilder";
import {matchRoute,filletCorners,resamplePath,type PathPoint} from "./mapMatcher";
import {matchedStreets,streetFields,STREETS_VERSION} from "./rideWidths";
import {streetLayoutService,layoutQuery,parseLayout,attachLayout,layoutManifest,type StreetLayoutService,type StreetLayout} from "./streetLayout";
import {fortQuery,parseForts,attachForts,FORT_WAIT,type ParsedForts} from "./fortifications";
import {skylineQuery,parseSkyline,attachSkyline} from "./skyline";
import {unmappedWays,withRoadFields,type SyntheticWay} from "./rideNetwork";
import {fitCarriageways} from "./carriageway";
import {boundGrades,fitRoadProfile,structureSpans,transferRecorded,recordedElevationQuality} from "./roadProfileFit";
import {unifyRepeatedPasses,straightSeam} from "@shared/routeRepeat";
import {FORTS_VERSION,LANDMARKS_VERSION,PIERS_VERSION,ROUTE_WORLD_VERSION,SKYLINE_VERSION,type RouteWorld,type RouteWorldManifest} from "@shared/routeWorld";

const HASH=/^[a-f0-9]{64}$/;
const abort=(signal?:AbortSignal)=>{if(signal?.aborted)throw new DOMException("Terrain preparation cancelled","AbortError");};
interface Tile {hash:string;heights:Float32Array;bytes:Uint8Array<ArrayBuffer>}
export type TerrainFetcher=(url:string,options:RequestInit)=>Promise<Response>;
export interface ElevationServiceOptions {directory?:string;fetch?:TerrainFetcher;maxBytes?:number;timeoutMs?:number}

export class ElevationService {
  private readonly directory:string;
  private readonly request:TerrainFetcher;
  private readonly maxBytes:number;
  private readonly timeoutMs:number;
  private initialization:Promise<void>|undefined;
  private usedBytes=0;
  private writeTail:Promise<unknown>=Promise.resolve();
  private active=0;
  private waiters:(()=>void)[]=[];
  private readonly inFlight=new Map<string,Promise<Tile>>();
  private readonly memory=new Map<string,Tile>();
  constructor(options:ElevationServiceOptions={}){
    this.directory=options.directory??join(process.cwd(),"maps","imported","terrain");
    this.request=options.fetch??fetch;this.maxBytes=options.maxBytes??512*1024*1024;this.timeoutMs=options.timeoutMs??10000;
  }
  private initialize(){return this.initialization??= (async()=>{
    await mkdir(this.directory,{recursive:true});
    for(const name of await readdir(this.directory))if(/^[a-f0-9]{64}\.elev$/.test(name))this.usedBytes+=(await stat(join(this.directory,name))).size;
  })();}
  /** When each tile was last read in this process: one read from memory touches no file, and the
   *  busiest tiles kept their first read's time, the first to go when room is made (evict). */
  private readonly lastRead=new Map<string,number>();
  private remember(tile:Tile){this.lastRead.set(tile.hash,Date.now());this.memory.delete(tile.hash);this.memory.set(tile.hash,tile);while(this.memory.size>32)this.memory.delete(this.memory.keys().next().value!);return tile;}
  async read(hash:string):Promise<Tile>{
    if(!HASH.test(hash))throw new Error("Invalid elevation tile identity.");
    const cached=this.memory.get(hash);if(cached)return this.remember(cached);
    const path=join(this.directory,`${hash}.elev`),buffer=await readFile(path);
    if(createHash("sha256").update(buffer).digest("hex")!==hash)throw new Error("A saved terrain tile is damaged. Retry preparation or use generated scenery.");
    // (Read now: the last to go when room is made, evict.)
    void utimes(path,new Date(),new Date()).catch(()=>{});
    const bytes=new Uint8Array(buffer),heights=decodeElevationBytes(bytes.buffer);
    return this.remember({hash,bytes,heights});
  }
  private async persist(tile:Tile){
    const operation=this.writeTail.then(async()=>{
      await this.initialize();const path=join(this.directory,`${tile.hash}.elev`);
      const oldSize=await stat(path).then(s=>s.size,()=>0);
      if(oldSize && createHash("sha256").update(await readFile(path)).digest("hex")===tile.hash)return;
      const over=()=>this.usedBytes+tile.bytes.length-oldSize-this.maxBytes;
      if(over()>0)await this.evict(over(),tile.hash);
      if(over()>0)throw new Error("The saved terrain budget is full. Generated scenery is still available.");
      const temp=join(this.directory,`${randomUUID()}.tmp`);
      try{await writeFile(temp,tile.bytes);await rename(temp,path);this.usedBytes+=tile.bytes.length-oldSize;}finally{await rm(temp,{force:true});}
    });
    this.writeTail=operation.catch(()=>{});await operation;
  }
  /** Room for `bytes` more: the tiles read longest ago go (a tenth of the budget at once, so it is
   *  rare). They are the source's, fetched again when a route asks (routeTile): a full budget used to
   *  refuse every new real-world route for good. */
  private async evict(bytes:number,keep:string){
    const tiles:{path:string;size:number;at:number}[]=[];
    for(const name of await readdir(this.directory)){
      if(!/^[a-f0-9]{64}\.elev$/.test(name)||name===`${keep}.elev`)continue;
      const s=await stat(join(this.directory,name)).catch(()=>null);if(s)tiles.push({path:join(this.directory,name),size:s.size,at:Math.max(s.mtimeMs,this.lastRead.get(name.slice(0,64))??0)});
    }
    tiles.sort((a,b)=>a.at-b.at);
    let freed=0;const goal=bytes+this.maxBytes/10;
    for(const t of tiles){if(freed>=goal)break;await rm(t.path,{force:true});freed+=t.size;this.usedBytes-=t.size;this.lastRead.delete(t.path.slice(-69,-5));}
  }
  /** A saved route's tile by its hash: kept, or (made room for since) fetched again by its place and
   *  checked to be the same. */
  async routeTile(hash:string,zoom:number,x:number,y:number):Promise<Tile>{
    try{return await this.read(hash);}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
    const tile=await this.tile(zoom,x,y);
    if(tile.hash!==hash)throw new Error("The terrain source changed since this route was prepared. Prepare it again.");
    return tile;
  }
  async tile(zoom:number,x:number,y:number):Promise<Tile>{
    if(!Number.isInteger(zoom)||zoom<6||zoom>13||![x,y].every(v=>Number.isInteger(v)&&v>=0&&v<2**zoom))throw new Error("Invalid elevation tile coordinate.");
    await this.initialize();const key=`${zoom}-${x}-${y}`;
    const existing=this.inFlight.get(key);if(existing)return existing;
    const pending=(async()=>{
      try{const pointer=JSON.parse(await readFile(join(this.directory,`${key}.json`),"utf8"));return await this.read(pointer.hash);}catch{/* Missing source cache: fetch one bounded tile. */}
      if(this.active>=4)await new Promise<void>(resolve=>this.waiters.push(resolve));else this.active++;
      try{
        const response=await this.request(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${zoom}/${x}/${y}.png`,{signal:AbortSignal.timeout(this.timeoutMs)});
        if(!response.ok)throw new Error(`Elevation provider returned ${response.status}. Retry or use generated scenery.`);
        const reader=response.body?.getReader();if(!reader)throw new Error("Elevation response was empty.");
        const parts:Uint8Array[]=[];let length=0;
        try{for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>2*1024*1024)throw new Error("Elevation response exceeded the size limit.");parts.push(value);}}finally{await reader.cancel().catch(()=>{});}
        const heights=decodeTerrariumPng(Buffer.concat(parts)),bytes=new Uint8Array(heights.length*4),view=new DataView(bytes.buffer);
        for(let i=0;i<heights.length;i++)view.setFloat32(i*4,heights[i],true);
        const tile={hash:createHash("sha256").update(bytes).digest("hex"),bytes,heights};await this.persist(tile);
        const temporary=join(this.directory,`${key}-${randomUUID()}.tmp`);
        try{await writeFile(temporary,JSON.stringify({hash:tile.hash}));await rename(temporary,join(this.directory,`${key}.json`));}finally{await rm(temporary,{force:true});}
        return this.remember(tile);
      }finally{const next=this.waiters.shift();if(next)next();else this.active--;}
    })();
    this.inFlight.set(key,pending);
    try{return await pending;}finally{this.inFlight.delete(key);}
  }
}

export const elevationService=new ElevationService();
let preparing=0;
export interface WorldServices {osm:OsmTileService;store:WorldStore;layouts?:StreetLayoutService}
const DEFAULT_WORLD:WorldServices={osm:osmTileService,store:worldStore,layouts:streetLayoutService};

/** Prepare a real-world route: map data, street matching, elevation and the road profile.
 *  Map data is best effort; without it the route keeps its GPS geometry on real elevation. */
/** A new route's recorded heights set aside for the terrain data: a phone's GPS altitude (the import
 *  marked it noisy: a flat 30 km ride climbed 97 m on it), on mapped streets (`matched`, the share of
 *  the ride on them: their bridges and decks are flagged; off them the recording is the only deck
 *  there is, and a viaduct without it was a 20 % wall). One prepared again keeps its road. */
export function gpsAltitudeAside(map:MapData,matched:number|null):boolean{
  return !map.meta.terrain&&matched!==null&&matched>=.9&&!!map.meta.imported?.warnings.some(w=>w.startsWith("Noisy elevation"));
}
export async function prepareRealTerrain(map:MapData,onProgress:(event:TerrainProgress)=>void,signal?:AbortSignal,service=elevationService,world:WorldServices|null=DEFAULT_WORLD):Promise<MapData>{
  if(!map.meta.geoReference)throw new Error("Re-import the original GPX/FIT file to retain its geographic coordinates.");
  if(preparing>=2)throw new Error("Terrain preparation is busy. Try again shortly or choose generated scenery.");
  preparing++;
  const stop=new AbortController(),combined=signal?AbortSignal.any([signal,stop.signal]):stop.signal;
  try{
    const reference={...map.meta.geoReference},closed=map.closed!==false,warnings:string[]=[];
    const plan=planTerrain(map.controlPoints,reference);
    // 1. Street data and matching.
    let path:PathPoint[]=map.controlPoints.map(p=>({x:p.x,z:p.z,bridge:false,tunnel:false}));
    let features:CollectedFeatures|null=null,matched=0,synthetic:SyntheticWay[]=[],walked=false;
    // Street cross-sections (Overpass, one query for the corridor): fetched beside everything
    // else and best effort; without them the streets keep their class rules.
    const layoutPending:Promise<StreetLayout|null>=world?.layouts?world.layouts.load(layoutQuery(map.controlPoints,reference),combined).then(data=>parseLayout(data,reference)).catch(error=>{if(!combined.aborted)warnings.push(`Street layout unavailable (${(error as Error).message.replace(/\.$/,"")}); streets use typical widths.`);return null;}):Promise.resolve(null);
    // Fortifications near the route (Overpass, one query, `fortifications.ts`): best effort and
    // silent; a route prepared without them gets them on a later load once the answer is cached.
    const fortsPending:Promise<ParsedForts|null>=world?.layouts?world.layouts.load(fortQuery(map.controlPoints,reference),combined).then(data=>parseForts(data,reference)).catch(()=>null):Promise.resolve(null);
    // Skyline landmarks within 6 km (`skyline.ts`): the same, best effort and silent.
    const skylinePending=world?.layouts?world.layouts.load(skylineQuery(map.controlPoints,reference),combined).then(data=>parseSkyline(data,reference,map.controlPoints)).catch(()=>null):Promise.resolve(null);
    if(world){
      const mapStop=new AbortController(),mapSignal=AbortSignal.any([combined,mapStop.signal]);
      try{
        const ids=planWorldTiles(map.controlPoints,reference);let done=0;
        onProgress({stage:"map",completed:0,total:ids.length});
        const tiles=await Promise.all(ids.map(async id=>{const tile=await world.osm.tile(id.x,id.y,mapSignal);abort(mapSignal);onProgress({stage:"map",completed:++done,total:ids.length});return tile;}));
        onProgress({stage:"match"});
        features=collectFeatures(tiles,reference,plan.bounds);
        const match=matchRoute(features.graph,map.controlPoints,closed,map.meta.imported?.turns===true);
        matched=match.matchedFraction;
        // The ride is a walk on the road network: stretches off the mapped ways get ways of their own.
        const made=unmappedWays(features.graph,match.points,closed);path=made.points;synthetic=made.ways;walked=true;
        if(matched<.35)warnings.push("Most of this recording is away from mapped streets; unmapped stretches follow the recording.");
      }catch(error){
        mapStop.abort();
        if(combined.aborted)throw error;
        warnings.push(`Map data unavailable (${(error as Error).message.replace(/\.$/,"")}); elevation only.`);
        features=null;
      }
    }
    abort(combined);
    // Route geometry at street precision: rounded junction corners, uniform spacing.
    const resampledShape=resamplePath(features?filletCorners(path,closed):path,Math.max(4.5,pathLength(path,closed)/19000),closed);
    // Loops start on the nearest straight (never on a corner, U-turn or bridge).
    const seam=closed?straightSeam(resampledShape):0;
    const shape=seam>0?[...resampledShape.slice(seam),...resampledShape.slice(0,seam)]:resampledShape;
    // 2. Elevation.
    const tiles:ElevationTile[]=[],ids:{x:number;y:number;hash:string}[]=[];
    const dem=new AbortController(),demSignal=AbortSignal.any([combined,dem.signal]);
    let next=0,completed=0;onProgress({stage:"tiles",completed,total:plan.tiles.length});
    const workers=Array.from({length:Math.min(4,plan.tiles.length)},async()=>{
      for(;;){abort(demSignal);const i=next++;if(i>=plan.tiles.length)return;const id=plan.tiles[i],tile=await service.tile(plan.zoom,id.x,id.y);abort(demSignal);
        tiles[i]={...id,heights:tile.heights};ids[i]={...id,hash:tile.hash};onProgress({stage:"tiles",completed:++completed,total:plan.tiles.length});}
    });
    try{await Promise.all(workers);}catch(error){dem.abort();await Promise.allSettled(workers);throw error;}
    // Distant landscape: coarse tiles well beyond the ride. Cosmetic, so any failure skips it.
    let horizon:{zoom:number;tiles:TerrainTileId[]}|undefined;
    const horizonPlan=planHorizon(shape.map(p=>({x:p.x,y:0,z:p.z})),reference);
    if(horizonPlan)try{
      const found=await Promise.all(horizonPlan.tiles.map(async id=>({...id,hash:(await service.tile(horizonPlan.zoom,id.x,id.y)).hash})));
      abort(combined);horizon={zoom:horizonPlan.zoom,tiles:found};
    }catch(error){if(combined.aborted)throw error;}
    abort(signal);onProgress({stage:"road",completed:0,total:shape.length});
    // Surface models include buildings, trees and decks; the road and scenery sit on bare ground. A
    // route prepared again keeps its model (its stored road was fitted to it); "dtm2" is "dtm1" at 13.
    const model=plan.zoom<13&&(!map.meta.terrain||map.meta.terrain.ground==="dtm2")?"dtm2":"dtm1";
    // The open sea at sea level: new routes, and routes prepared again that were made so.
    const seaRules=!map.meta.terrain||map.meta.terrain.sea===1;
    const sampler=new ElevationSampler(reference,plan.zoom,tiles).ground(model),datum=sampler.heightAt(shape[0].x,shape[0].z);
    const ground=(x:number,z:number)=>{try{return sampler.heightAt(x,z)-datum;}catch{return undefined;}};
    // 3. Surroundings, then the road profile with river clearance under bridges.
    let assembled:RouteWorld|null=null,layout:StreetLayout|null=null,layoutInfo:RouteWorldManifest["layout"],forts:ParsedForts|null=null,sky:ReturnType<typeof parseSkyline>|null=null;
    if(features){
      onProgress({stage:"world"});assembled=assembleWorld(features,{route:shape,area:plan.bounds,height:ground,...(seaRules?{seaLevel:-datum}:{}),...(walked?{walk:{points:path,closed,synthetic}}:{})});
      layout=await layoutPending;abort(combined);
      if(layout){const attached=attachLayout(assembled,layout,shape);assembled=attached.world;layoutInfo=layoutManifest(attached.coverage);}
      // Never held up for long: past FORT_WAIT the answers are cached for the next load (`withForts`, `withSkyline`).
      const late=new Promise<null>(resolve=>setTimeout(resolve,FORT_WAIT,null));
      forts=await Promise.race([fortsPending,late]);abort(combined);
      if(forts)assembled=attachForts(assembled,forts);
      sky=await Promise.race([skylinePending,late]);abort(combined);
      if(sky)assembled=attachSkyline(assembled,sky);
      // Street widths yield to the ways mapped beside them (sidewalks, the other carriageway).
      assembled=fitCarriageways(assembled);
    }
    const waters=(assembled?.water??[]).map(w=>({w,box:ringBounds(w.rings[0])}));
    const water=(x:number,z:number)=>{for(const {w,box} of waters)if(w.level!==undefined&&x>=box.minX&&x<=box.maxX&&z>=box.minZ&&z<=box.maxZ&&pointInArea(x,z,w.rings))return w.level;return undefined;};
    // At sea (a ferry's crossing) the road is on the water, not on the seabed the elevation data has
    // there: a 10 km crossing rode 110 m down and up. Tunnels keep their own line (the fit spans them).
    // A route prepared again keeps its road, sea and all: the sea's rule only if it was made with it.
    const seas=waters.filter(({w})=>seaWater.has(w)&&w.level!==undefined);
    const roadGround=(x:number,z:number)=>{const h=ground(x,z);if(h===undefined)return h;for(const {w,box} of seas)if(x>=box.minX&&x<=box.maxX&&z>=box.minZ&&z<=box.maxZ&&pointInArea(x,z,w.rings))return Math.max(h,w.level!+.3);return h;};
    // Recorded (barometric) elevation keeps real grades, decks and underpasses; the ground model anchors it.
    const gpsAltitude=gpsAltitudeAside(map,features?matched:null);
    const recordedSource=gpsAltitude||map.meta.imported?.warnings.some(w=>w.startsWith("No elevation"))?null:map.controlPoints;
    const recorded=recordedSource?transferRecorded(recordedSource,shape):undefined;
    const quality=recorded?recordedElevationQuality(recorded,Math.max(1,pathLength(shape,closed)/shape.length),shape.map(p=>p.bridge||p.tunnel?NaN:roadGround(p.x,p.z)??NaN),closed):{usable:false,noise:Infinity};
    // One street, one surface: repeated passes and self-crossings share their height.
    const heights=unifyRepeatedPasses(shape,fitRoadProfile(shape,{closed,ground:(x,z)=>roadGround(x,z)??0,water,...(quality.usable?{recorded}:{})}),closed);
    // Sharing heights between passes can open a step the fit had bounded (a 7 m hump over 20 m was
    // a 33 % wall on a path): the bound comes last.
    boundGrades(shape,heights,closed);
    warnings.push(quality.usable?"Road elevation follows your recording, aligned to public terrain data.":`Road elevation fitted to public terrain data (~${Math.round(plan.metresPerPixel)} m sampling).`);
    // Street data along the route: each point names the road it lies on (`w`) and takes that road's
    // width (its mapped carriageway where the layout gives one) and class; points on no ridden
    // road keep the graph's street under them.
    const streets=features?matchedStreets(features.graph,shape):null;
    const plain=shape.map((p,i)=>({x:Math.round(p.x*1000)/1000,y:Math.round(heights[i]*1000)/1000,z:Math.round(p.z*1000)/1000,...(streets?streetFields(streets[i]):{})}));
    const controlPoints=assembled&&walked?withRoadFields(assembled,plain,closed):plain;
    abort(signal);onProgress({stage:"road",completed:controlPoints.length,total:controlPoints.length});
    reference.elevationOrigin=datum;
    const curve=createRouteCurve(controlPoints,closed),length=curve.getLength(),stations=curveStations(curve,controlPoints.length,closed);
    let realWorld:RouteWorldManifest|undefined;
    if(assembled&&world){
      const saved=await world.store.save(assembled,combined);
      realWorld={version:ROUTE_WORLD_VERSION,source:"openfreemap",hash:saved.hash,bytes:saved.bytes,matched:Math.round(matched*1000)/1000,streets:STREETS_VERSION,piers:PIERS_VERSION,landmarks:LANDMARKS_VERSION,...(forts?{forts:FORTS_VERSION}:{}),...(sky?{skyline:SKYLINE_VERSION}:{}),...(layoutInfo?{layout:layoutInfo}:{}),
        counts:{roads:assembled.roads.length,buildings:assembled.buildings.length,water:assembled.water.length,areas:assembled.areas.length,waterways:assembled.waterways.length,rails:assembled.rails.length},
        structures:{bridges:structureSpans(shape,closed,length,"bridge",stations),tunnels:structureSpans(shape,closed,length,"tunnel",stations)}};
      warnings.push(`Matched ${Math.round(matched*100)}% of the ride to mapped streets.`);
    }
    return {...map,closed,controlPoints,length,meta:{...map.meta,geoReference:reference,
      imported:map.meta.imported?{...map.meta.imported,warnings:[...map.meta.imported.warnings.filter(w=>!/^(No elevation|Missing elevation|Elevation spikes|Road elevation|Matched |Map data unavailable|Most of this recording|Street layout unavailable)/.test(w)&&!(gpsAltitude&&w.startsWith("Noisy elevation"))),...warnings].slice(0,8)}:undefined,
      terrain:{version:1,provider:"mapzen-terrarium",zoom:plan.zoom,datum,metresPerPixel:plan.metresPerPixel,tiles:ids,bounds:plan.bounds,ground:model,...(horizon?{horizon}:{}),...(seaRules&&assembled?{sea:1 as const}:{})},
      ...(realWorld?{realWorld}:{})}};
  }finally{preparing--;}
}
function pathLength(points:readonly {x:number;z:number}[],closed:boolean){let d=0;for(let i=1;i<points.length+(closed?1:0);i++){const a=points[i-1],b=points[i%points.length];d+=Math.hypot(b.x-a.x,b.z-a.z);}return d;}
function ringBounds(ring:readonly number[]){const b={minX:Infinity,minZ:Infinity,maxX:-Infinity,maxZ:-Infinity};for(let i=0;i<ring.length;i+=2){b.minX=Math.min(b.minX,ring[i]);b.maxX=Math.max(b.maxX,ring[i]);b.minZ=Math.min(b.minZ,ring[i+1]);b.maxZ=Math.max(b.maxZ,ring[i+1]);}return b;}
