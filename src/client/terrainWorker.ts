// Terrain worker: runs the expensive `gen.generateChunk` + blend + normals
// pipeline off the render thread. Main thread posts {kx, kz}, worker
// responds with the ChunkData and we transfer its typed-array buffers
// back so the main thread sees zero-copy.
//
// Without this worker the chunk pipeline blocks the render thread for
// ~100 ms per new chunk — a 6-frame stall at 60 fps. With it the main
// thread only pays the ~10 ms geometry/biome finalisation step.
//
// Real-world routes add mapped surroundings: river beds and road beds shape
// the ground, a land-cover texture colours it, and roads, rails, water and
// buildings are meshed here as plain arrays.

/// <reference lib="webworker" />

import { TerrainGen } from "../terrain/TerrainGen";
import type { ChunkData, TerrainGenOptions } from "../terrain/types";
import { PolylineIndex,makeNearestRoadPoint } from "@shared/PolylineIndex";
import { ZONE_REACH, zoneAtStation } from "@shared/sceneryZones";
import type { ZoneMark } from "@shared/mapFormat";
import {ROAD_PROFILE} from "@shared/roadProfile";
import {ROAD_HALF} from "@shared/track";
import {RIDE_HALF_MAX} from "@shared/rideWidth";
import { generateWorldScatter, generateRealWorldScatter, scatterSurface, SCATTER_STRIDE, variantTint, type WorldAssetKind, type WorldScatterPlan } from "../terrain/scatter/worldScatter";
import {ElevationSampler,type RealTerrainData} from "@shared/realTerrain";
import type {RouteWorld} from "@shared/routeWorld";
import {WorldField,SegmentGrid,urbanWeight,LAMP_SPACING,MASK,MASK_SCALE,type ChunkWorldLayers,type MeshArrays,type StreetContext} from "./world/worldField";
import type {TunnelProfile} from "./scene/tunnelGeometry";
import {furnitureBatch,junctionAreas,lampStyle,oldTownWeight,streetFurniture,type FurnitureContext,type FurnitureKind} from "./world/streetFurniture";
import {cityTest,streetLights} from "./world/streetLights";
import {roadSigns} from "./world/roadSigns";
import {guardrails,joinMeshes} from "./world/guardrails";
import {clearRoadScatter,plantChunk,slimStreetTree} from "./world/vegetation";
import {plotChunk} from "./world/plots";
import {drapeMesh} from "./world/drapeMesh";
import {SLIM_STREET} from "../terrain/scatter/species";
import {buildHorizon} from "./world/horizon";
import {buildSkyline,skylineClearing} from "./world/skyline";
import {churchStreets} from "./world/landmarks";
import {parkFurniture,type ParkKind,type RideRun} from "./world/parks";
import {RoadLevelField} from "./world/roadLevel";
import {prepareGround} from "./world/groundGrade";
import {SurfaceJoins,type SurfaceJoin} from "./world/surfaceJoins";
import {TunnelGround} from "./world/tunnelGround";
import {BED_DROP,EMBANKMENTS,fillGround,SIDE_SLOPE} from "./world/embankment";
import {
  blendChunkToWorld,
  recomputeChunkNormals,
  deckEndAt,
  smoothstep01,
  worldConformedHeight,
  type PipelineLake,
  type PipelineRavine,
  type PipelineRoadPoint,
} from "./terrainPipeline";

export interface TerrainWorkerInit {
  type: "init";
  terrainOptions: TerrainGenOptions;
  trackPoints: PipelineRoadPoint[];
  lakes: PipelineLake[];
  ravines: PipelineRavine[];
  heightOffset: number;
  worldName?: string;
  scatterSeed?: number;
  realTerrain?:RealTerrainData|null;
  /** Mapped surroundings for real-world routes. */
  routeWorld?:RouteWorld|null;
  /** Per track point: 1 where the ridden road is a bridge deck (terrain keeps its own shape). */
  trackBridge?:Float32Array|null;
  /** Tunnel portals continue the surface street; its kerb must not close across the bore. */
  tunnels?:TunnelProfile[];
  surfaceJoins?:SurfaceJoin[];
  /** Per track point: half width of the ridden asphalt (real-world routes); absent = ROAD_HALF. */
  trackHalf?:Float32Array|null;
  /** The rider's own line (the riding line off the route line), x,z pairs every metre or two
   *  (`TrackPath.riderLine`). */
  riderLine?:Float32Array|null;
  /** Per track point: the class (RoadKind) of the ridden street where it has a kerb and
   *  sidewalk, else -1; set when the ride draws its own kerbs and sidewalks (Road.tsx). */
  trackKerb?:Int8Array|null;
  /** Per track point: 0–1 where the ride follows a red cycle track (street furniture). */
  trackCycle?:Float32Array|null;
  /** sRGB bytes of unmapped meadow for the land-cover texture. */
  groundColor?:[number,number,number];
  /** Generated scenery around a road with its own heights (GPS or custom loop): the
   *  terrain level follows the road instead of cutting a canyon to it. */
  fitTerrainToRoad?:boolean;
  /** A route's scenery zones (`shared/sceneryZones.ts` zoneMarks), in order of station. */
  zones?:ZoneMark[];
}

export interface TerrainWorkerGen {
  type: "gen";
  id: number;
  kx: number;
  kz: number;
}

/** Distant landscape centred on (x, z); answered with a HorizonMesh. */
export interface TerrainWorkerHorizon {
  type: "horizon";
  id: number;
  x: number;
  z: number;
}

/** The route's far landmarks (`world/skyline.ts`), once per route; answered with a SkylineMesh. */
export interface TerrainWorkerSkyline {
  type: "skyline";
  id: number;
}
/** The skyline mesh (null: nothing to draw), its landmarks and triangles, and the worker time (ms). */
export interface SkylineMesh { mesh: MeshArrays | null; landmarks: number; triangles: number; ms: number }

export type TerrainWorkerRequest = TerrainWorkerInit | TerrainWorkerGen | TerrainWorkerHorizon | TerrainWorkerSkyline;

export interface TerrainWorkerResponse {
  id: number;
  data: TerrainStreamChunk;
  /** Worker time spent on the chunk (ms). */
  ms?: number;
}
/** `colorHeight`: per-vertex height to pick ground colour by, when the terrain was fitted to the road. */
export type TerrainStreamChunk = ChunkData & { worldScatter: WorldScatterPlan; world?: ChunkWorldLayers; colorHeight?: Float32Array };

let gen: TerrainGen | null = null;
let trackPoints: PipelineRoadPoint[] = [];
let lakes: PipelineLake[] = [];
let ravines: PipelineRavine[] = [];
let heightOffset = 0;
let roadIndex = new PolylineIndex([]);
let worldName = "mixed", scatterSeed = 1;
/** The route's scenery zones; the scatter asks for the zone of the nearest road's station. */
let zones: ZoneMark[] = [];
const zoneProbe = makeNearestRoadPoint();
const zoneAt = (x: number, z: number, pick: number) => { const p = roadIndex.nearest(x, z, zoneProbe, ZONE_REACH); return Number.isFinite(p.distanceSq) ? zoneAtStation(zones, p.s, pick) : null; };
let elevationDatum:number|undefined;
let field:WorldField|null=null;
let urban:((x:number,z:number)=>number)|null=null;
/** City-block weight: paved ground between buildings. */
let blocks:((x:number,z:number)=>number)|null=null;
/** Old-town weight: where pedestrian streets cluster (historic lanterns). */
let oldTown:((x:number,z:number)=>number)|null=null;
/** A city street (blocks near), not a village's or a suburb of houses (`streetLights.cityTest`). */
let city:((x:number,z:number)=>boolean)|null=null;
let trackBridge:Float32Array|null=null;
let trackHalf:Float32Array|null=null;
/** The rider's own line, densely sampled: measured from the support points instead (8 m apart),
 *  a tight junction turn put it a metre off. */
let riderIndex:PolylineIndex|null=null;
/** A kerb this near the rider's own line would be under the bike (half its width and a margin, m). */
const RIDER_CLEAR=.5;
const riderPoint=makeNearestRoadPoint();
const onRiderLine=(x:number,z:number)=>!!riderIndex&&riderIndex.nearest(x,z,riderPoint,RIDER_CLEAR).segment>=0&&riderPoint.distanceSq<RIDER_CLEAR*RIDER_CLEAR;
let trackCycle:Float32Array|null=null;
/** The ends of the ride's bridge decks (guardrails run onto them, `guardrails.ts`). */
let rideDeckEnds:{x:number;z:number}[]=[];
let tunnelClearance=new SegmentGrid(40);
const tunnelProbe={edge:0,d:0,y:0,half:0,tag:0,t:0};
/** The ridden road is one of the mapped roads (`WorldRoad.ride`, route world version 3): the network
 *  draws it, with its kerbs, sidewalks, lamps and street trees, as every street. */
let rideInNetwork=false;
/** How far the ride's bed runs past its asphalt (`nearRide`): the ridden ribbon's verge where it is
 *  drawn; none where the network draws the ridden road, its kerb at the asphalt's edge (m). */
let rideBed=.5;
/** Half width of the ridden asphalt between support points i and i+1 (t along). */
const halfAtPoint=(i:number,t:number)=>trackHalf?(trackHalf[i]??ROAD_HALF)+((trackHalf[i+1]??trackHalf[i]??ROAD_HALF)-(trackHalf[i]??ROAD_HALF))*t:ROAD_HALF;
/** Half width of the ridden asphalt at a nearest-point result. */
const rideHalf=(p:{segment:number;t:number})=>{if(!trackHalf||p.segment<0)return ROAD_HALF;const a=trackHalf[p.segment]??ROAD_HALF,b=trackHalf[p.segment+1]??a;return a+(b-a)*p.t;};
let groundColor:[number,number,number]=[118,158,74];
const normalRoad=makeNearestRoadPoint();
/** Ground height for the distant landscape (route datum), or undefined beyond all elevation data. */
let horizonHeight:((x:number,z:number)=>number|undefined)|null=null;
let horizonClearing:((x:number,z:number)=>boolean)|null=null;
let horizonDatum=0;
let roadLevel:RoadLevelField|null=null;
/** Natural ground height, after fitting the terrain level to the road where asked. */
const naturalAt=(x:number,z:number)=>{const h=gen!.heightAt(x,z);return roadLevel?roadLevel.height(x,z,h):h;};

/** Another pass of the route counts from this far along it (m). */
const OTHER_PASS_GAP=150;
const otherPass=makeNearestRoadPoint();
const streetRidePoint=makeNearestRoadPoint();
const onRideDeck=(p:{segment:number;t:number})=>{
  if(!trackBridge||p.segment<0)return false;
  const a=trackBridge[p.segment]??0,b=trackBridge[p.segment+1]??0;
  return a>0&&b<0?p.t<deckEndAt(b):a<0&&b>0?p.t>1-deckEndAt(a):a+(b-a)*p.t>0;
};
/** Where the route passes twice at different heights (a boulevard above a quay, the legs of
 *  a hairpin), the ground between them ramps from one shoulder to the other instead of
 *  stepping where the nearer pass changes. `fitted` is the ground fitted to the nearest pass. */
function betweenPasses(x:number,z:number,natural:number,distance:number,fitted:number):number{
  roadIndex.nearest(x,z,otherPass,ROAD_PROFILE.featherEnd,normalRoad.s,OTHER_PASS_GAP);
  if(otherPass.segment<0)return fitted;
  // A flyover is not a second ground-level road. Pulling the ground toward its
  // deck creates a wall beside the lower road, outside the deck clearance mask.
  if(onRideDeck(otherPass))return fitted;
  const other=Math.sqrt(otherPass.distanceSq),p=ROAD_PROFILE;
  // Only between the two roads: they lie on opposite sides of (x, z).
  const ax=normalRoad.x-x,az=normalRoad.z-z,bx=otherPass.x-x,bz=otherPass.z-z;
  const cos=(ax*bx+az*bz)/Math.max(1e-6,distance*other),between=smoothstep01((.3-cos)/.6);
  if(between<=0)return fitted;
  // Each road keeps a flat shoulder, as wide as the gap allows, up to the full safe corridor;
  // a road's pull ends where its feather ends. Symmetric in the two roads, so the ground is
  // continuous where the nearer one changes.
  const flat=Math.max(p.shoulderEnd,Math.min(p.safeCorridor,(distance+other)/2-6));
  const reach=(d:number)=>Math.max(1e-4,1-smoothstep01((d-p.safeCorridor)/(p.featherEnd-p.safeCorridor)));
  const a=Math.max(0,distance-flat)/reach(distance),b=Math.max(0,other-flat)/reach(other);
  if(a+b<=0)return fitted;
  const otherFitted=rideGround(x,z,natural,otherPass.y,other);
  return fitted+(otherFitted-fitted)*a/(a+b)*between;
}
/** Width over which a river bank falls to the mapped bed, from the shore and from the ride's shoulder (m). */
const BANK_DROP=10;
/** Under a ridden bridge deck the ground stays this far below the road, rising no steeper than
 *  1:1 from 1.5 m outside the deck edge (m). */
const DECK_GROUND_CLEAR=1.6,DECK_EDGE=1.05+1.5;
/** Under any ridden deck (its approaches too: the deck's footprint, the asphalt's half width plus
 *  DECK_FOOT) the ground stays at least DECK_MIN_CLEAR below it, even where another pass of the
 *  ride (not on the deck) is the nearest; the terrain's vertices a cell beyond the footprint too,
 *  so no triangle rises through the deck between them (m). */
const DECK_MIN_CLEAR=.15,DECK_FOOT=1.35;
/** Terrain grid spacing (m). */
let terrainCell=8;
let surfaceJoins=new SurfaceJoins([],terrainCell);
let tunnelGround=new TunnelGround([],terrainCell);
/** The ride's deck spans (support points where it is on a bridge, and one either side), each with
 *  its own index: the ground under a deck is kept below it whichever pass of the ride is nearest. */
let deckSpans:{index:PolylineIndex;from:number;minX:number;minZ:number;maxX:number;maxZ:number}[]=[];
const deckProbe=makeNearestRoadPoint();
function deckSpansOf(points:readonly PipelineRoadPoint[],bridge:Float32Array|null){
  const spans:typeof deckSpans=[];
  if(!bridge)return spans;
  for(let i=0;i<points.length;){
    if((bridge[i]??0)<=0){i++;continue;}
    let j=i;while(j+1<points.length&&(bridge[j+1]??0)>0)j++;
    const from=Math.max(0,i-1),to=Math.min(points.length-1,j+1),pts=points.slice(from,to+1);
    if(pts.length>=2){let minX=Infinity,minZ=Infinity,maxX=-Infinity,maxZ=-Infinity;for(const p of pts){minX=Math.min(minX,p.x);maxX=Math.max(maxX,p.x);minZ=Math.min(minZ,p.z);maxZ=Math.max(maxZ,p.z);}spans.push({index:new PolylineIndex(pts),from,minX,minZ,maxX,maxZ});}
    i=j+1;
  }
  return spans;
}
/** The highest the ground may stand at (x, z) under the ride's decks (Infinity off them). */
function underDecks(x:number,z:number):number{
  let top=Infinity;
  const reach=RIDE_HALF_MAX+Math.max(DECK_EDGE,DECK_FOOT+terrainCell);
  for(const span of deckSpans){
    if(x<span.minX-reach||x>span.maxX+reach||z<span.minZ-reach||z>span.maxZ+reach)continue;
    span.index.nearest(x,z,deckProbe,reach);
    if(deckProbe.segment<0)continue;
    const g=span.from+deckProbe.segment,a=trackBridge![g]??0,b=trackBridge![g+1]??a,w=a+(b-a)*deckProbe.t,d=Math.sqrt(deckProbe.distanceSq),half=halfAtPoint(g,deckProbe.t);
    // (Along the deck: the nearest support point is on it; or, where a support point past the
    // deck carries its exact end (one-network routes: the ground meets the deck's end), short of it.)
    const onDeck=a>0&&b<0?deckProbe.t<deckEndAt(b):a<0&&b>0?deckProbe.t>1-deckEndAt(a):(deckProbe.t<.5?a:b)>0;
    if(w<=0||!onDeck||d>half+Math.max(DECK_EDGE,DECK_FOOT+terrainCell))continue;
    const clear=Math.max(d<=half+DECK_FOOT+terrainCell?DECK_MIN_CLEAR:0,d<=half+DECK_EDGE?DECK_GROUND_CLEAR*w:0);
    if(clear>0)top=Math.min(top,deckProbe.y-clear);
  }
  return top;
}
/** Fill under the ride (ramps, bridge approaches) blends from the feather to an embankment's side
 *  slope between these heights above the ground (m): the 82 m feather raised a mound round a ramp
 *  that buried the streets beside it; a street's small rise over the elevation data keeps it. */
const FILL_SLOPE_FROM=1.5,FILL_SLOPE_FULL=3;
/** Beside the ridden asphalt the ride's bed runs this much further before other beds or fill may
 *  take the ground (m). */
const RIDE_KEEP=1.5;
/** A bed on the ground this far below the ride (and more) keeps its level beside the ride's fill (m). */
const BED_GAP_FROM=1,BED_GAP_FULL=2.5;
/** The ride's ground at `d` from its centre line where the road stands at roadY: its flat corridor,
 *  then back to the ground, feathered where the road is cut in, down a 1:SIDE_SLOPE bank on fill. */
function rideGround(x:number,z:number,natural:number,roadY:number,d:number):number{
  const feather=worldConformedHeight(x,z,natural,roadY,d,lakes,ravines),fill=roadY-natural;
  if(!EMBANKMENTS||fill<=FILL_SLOPE_FROM)return feather;
  const bank=fillGround(natural,roadY-.02,d,ROAD_PROFILE.safeCorridor);
  return bank>=feather?feather:feather+(bank-feather)*smoothstep01((fill-FILL_SLOPE_FROM)/(FILL_SLOPE_FULL-FILL_SLOPE_FROM));
}
/** Ground raised above `natural` beside the ride (out of its bed) keeps off the beds of mapped
 *  roads on the ground that lie well below the ride: they keep their level, the fill drops at
 *  their edge (a quay street under a bridge's end, beside its ramp). */
function besideBeds(x:number,z:number,natural:number,fitted:number,roadY:number,distance:number,half:number):number{
  // (Only where the ride stands well above the ground here: a bed so far below it lies lower still.)
  if(!EMBANKMENTS||!field||fitted<=natural+.05||distance<=half||roadY-natural<BED_GAP_FROM)return fitted;
  const cap=field.bedCap(x,z,bedLevel);
  if(!(cap<fitted))return fitted;
  const k=smoothstep01((roadY-bedLevel.y-BED_GAP_FROM)/(BED_GAP_FULL-BED_GAP_FROM));
  return k>0?fitted+(Math.max(natural,cap)-fitted)*k:fitted;
}
const bedLevel={y:0};
/** The ride's deck ends (abutments), per deck span: where the fill stops, its height and the
 *  direction into the deck. Past an abutment the fill falls away under the deck (spill-through). */
let abutments:{x:number;z:number;y:number;dx:number;dz:number}[][]=[];
function abutmentsOf(points:readonly PipelineRoadPoint[],bridge:Float32Array|null){
  const out:typeof abutments=[];
  for(const span of deckSpans){
    const ends:typeof abutments[number]=[];
    for(const [outer,inner] of [[span.from,span.from+1],[span.from+span.index.points.length-1,span.from+span.index.points.length-2]]){
      const a=points[outer],b=points[inner];if(!a||!b)continue;
      const dx=b.x-a.x,dz=b.z-a.z,l=Math.hypot(dx,dz)||1,w=bridge?.[inner]??1;
      // The core starts where the deck's weight begins to rise, up to 4 m before `inner`.
      const back=Math.min(l,4*Math.sqrt(Math.min(1,w))),t=(bridge?.[outer]??0)<0?1-deckEndAt(bridge![outer]):1-back/l;
      ends.push({x:a.x+dx*t,z:a.z+dz*t,y:a.y+(b.y-a.y)*t,dx:dx/l,dz:dz/l});
    }
    out.push(ends);
  }
  return out;
}
/** Fill past the abutments of the deck span holding support point `segment`: the approach's flat
 *  top ends square at each, the ground falling SIDE_SLOPE per metre from there (-Infinity off it).
 *  `spill.past`: whether (x, z) lies past an abutment, on the deck's side of it. */
const spill={past:false};
function spillThrough(x:number,z:number,segment:number):number{
  let best=-Infinity;spill.past=false;
  deckSpans.forEach((span,k)=>{
    if(segment<span.from||segment>span.from+span.index.points.length-1)return;
    let inside=true;
    for(const a of abutments[k]??[]){
      const px=x-a.x,pz=z-a.z,along=px*a.dx+pz*a.dz,lateral=Math.abs(px*a.dz-pz*a.dx);
      inside&&=along>0;
      best=Math.max(best,a.y-.02-Math.hypot(Math.max(0,along),Math.max(0,lateral-ROAD_PROFILE.safeCorridor))/SIDE_SLOPE);
    }
    spill.past||=inside;
  });
  return best;
}
/** Fit the ridden road into (already mapped) ground; bridge decks leave the ground alone, but
 *  it stays below them (the elevation data can read a short span's embankment as ground over
 *  the stream, which buried the deck and the rider). `fill`: mapped fill under raised roads
 *  (`WorldField.fillAt`), kept beside the ride but never over its bed. */
function rideFitted(x:number,z:number,natural:number,fill=-Infinity):number{
  roadIndex.nearest(x,z,normalRoad,ROAD_PROFILE.featherEnd);
  // A nearer deck must not replace the ground-level pass's road bed below it.
  // The independent deck mask still limits terrain beneath the structure.
  if(onRideDeck(normalRoad)){
    roadIndex.nearest(x,z,otherPass,ROAD_PROFILE.featherEnd,normalRoad.s,OTHER_PASS_GAP);
    if(otherPass.segment>=0&&!onRideDeck(otherPass)&&otherPass.y<normalRoad.y-DECK_GROUND_CLEAR)Object.assign(normalRoad,otherPass);
  }
  const distance=Math.sqrt(normalRoad.distanceSq);
  let fitted=rideGround(x,z,natural,normalRoad.y,distance);
  if(normalRoad.segment>=0){fitted=betweenPasses(x,z,natural,distance,fitted);fitted=besideBeds(x,z,natural,fitted,normalRoad.y,distance,rideHalf(normalRoad));}
  fitted=withFill(fitted,fill,distance);
  // Beside a river the feather would lift the bed toward the road and bury the water: the
  // bank drops to the bed within BANK_DROP, both of the shoreline and of the ride's shoulder.
  const shore=fitted>natural?field?.shoreDistance(x,z,BANK_DROP):undefined;
  if(shore!==undefined)fitted+=(natural-fitted)*Math.min(smoothstep01(shore/BANK_DROP),smoothstep01((distance-ROAD_PROFILE.shoulderEnd)/BANK_DROP));
  if(!trackBridge)return fitted;
  // Under any deck of the ride, whichever pass is nearest.
  const top=deckSpans.length?underDecks(x,z):Infinity;
  if(normalRoad.segment<0)return Math.min(fitted,top);
  const a=trackBridge[normalRoad.segment]??0,b=trackBridge[normalRoad.segment+1]??a,t=normalRoad.t;
  // (Past a deck's exact end, `deckEndWeight`, the ground is the road's: none of the deck's weight.)
  const w=a>0&&b<0&&t>=deckEndAt(b)||a<0&&b>0&&t<=1-deckEndAt(a)?0:a+(b-a)*t;
  if(w<=0)return Math.min(fitted,top);
  const below=normalRoad.y-DECK_GROUND_CLEAR+Math.max(0,distance-rideHalf(normalRoad)-DECK_EDGE);
  // Under the deck the ground is left alone, but the approach's fill runs on past the abutment as
  // a spill-through slope (it stopped as a cliff the width of the corridor where the deck began).
  const fall=spillThrough(x,z,normalRoad.segment);
  const under=withFill(Math.min(below,fall>natural?besideBeds(x,z,natural,fall,normalRoad.y,distance,-Infinity):natural),fill,distance);
  // Past the abutment the approach's corridor is gone (the deck's weight still rises there).
  return Math.min(top,fitted+(under-fitted)*(spill.past?1:w));
}
/** Mapped fill (a bridge approach, a street climbing to the ride) where it stands above the
 *  ride's ground: kept beside the ride, never over the ride's own bed (it drops at its edge). */
function withFill(fitted:number,fill:number,distance:number):number{
  if(!(fill>fitted))return fitted;
  const keep=normalRoad.segment<0?Infinity:normalRoad.y+Math.max(0,distance-rideHalf(normalRoad)-RIDE_KEEP)*BED_DROP;
  return Math.max(fitted,Math.min(fill,keep));
}
/** The complete ground height function; every chunk and every border sample uses it. */
const surfaceHeight=(x:number,z:number)=>{
  const natural=naturalAt(x,z);
  if(!field)return rideFitted(x,z,natural);
  const base=field.shapeBase(x,z,natural);
  return fittedGround(x,z,base,field.fillAt(x,z,base));
};
function fittedGround(x:number,z:number,base:number,fill:number):number{
  let y=fittedRoadGround(x,z,base,fill);
  // The street network owns every full cross-section, including the ridden
  // path. A separate radial route corridor bowed adjacent lanes and verges
  // back toward the source spline. Riders now contact these actual triangles.
  if(field)y=field.streetGround(x,z,y);
  return surfaceJoins.height(x,z,tunnelGround.height(x,z,field?.tunnels?.height(x,z,y)??y));
}
function fittedRoadGround(x:number,z:number,base:number,fill:number):number{
  const fitted=ringed(x,z,rideFitted(x,z,base,fill));
  const cap=field?.underpassCap(x,z,fitted)??Infinity,capped=Math.min(fitted,Math.max(base,cap));
  if(capped===fitted)return fitted;
  // Keep a ground-level ride's own bed. Under its decks the lower street owns
  // the terrain instead: an abutment's spill-through fill cannot bury it.
  // The approach slab also carries the last terrain cell before a mapped opening.
  // Let the lower street keep that cell, including its sidewalk; otherwise the
  // sidewalk climbs the bank even though the carriageway beneath the bridge is clear.
  const apron=abutments.some(ends=>ends.some(a=>{
    const dx=normalRoad.x-a.x,dz=normalRoad.z-a.z,along=dx*a.dx+dz*a.dz;
    return along<0&&along>=-terrainCell&&Math.abs(dx*a.dz-dz*a.dx)<2&&Math.abs(normalRoad.y-a.y)<2;
  }));
  const groundRide=normalRoad.segment>=0&&!onRideDeck(normalRoad)&&!apron,distance=Math.sqrt(normalRoad.distanceSq);
  // Only a genuinely higher approach yields its shoulder to the lower street.
  // Ease this decision too: a hard height threshold left triangular steps in the bank.
  const separate=Math.max(smoothstep01((normalRoad.y-cap-5.5)/2),smoothstep01((distance-ROAD_PROFILE.safeCorridor)/terrainCell));
  return groundRide?fitted+(capped-fitted)*smoothstep01((distance-rideHalf(normalRoad)-RIDE_KEEP)/terrainCell)*separate:capped;
}
function underRideDeck(x:number,z:number,y=-Infinity):boolean{
  const reach=RIDE_HALF_MAX+1;
  for(const span of deckSpans){
    if(x<span.minX-reach||x>span.maxX+reach||z<span.minZ-reach||z>span.maxZ+reach)continue;
    span.index.nearest(x,z,deckProbe,reach);
    if(deckProbe.segment<0||deckProbe.y-y<4.5)continue;
    const g=span.from+deckProbe.segment,a=trackBridge![g]??0,b=trackBridge![g+1]??0;
    const on=a>0&&b<0?deckProbe.t<deckEndAt(b):a<0&&b>0?deckProbe.t>1-deckEndAt(a):(deckProbe.t<.5?a:b)>0;
    if(on&&Math.sqrt(deckProbe.distanceSq)<=halfAtPoint(g,deckProbe.t)+1)return true;
  }
  return false;
}
/** Standing water's bank ring on the fitted ground (`WorldField.bankRing`), off the ride's own bed
 *  (after `rideFitted`, whose nearest ride point it reads). */
let ringsOn=false;
function ringed(x:number,z:number,y:number):number{
  if(!ringsOn||!field)return y;
  if(normalRoad.segment>=0&&Math.sqrt(normalRoad.distanceSq)<=rideHalf(normalRoad)+RIDE_KEEP)return y;
  return field.bankRing(x,z,y);
}

/** Street lamps for a real-world chunk: along the mapped streets of towns and villages
 *  (`streetLights.ts`; the ridden ones among them where the network draws the ride; else along the
 *  ridden ribbon where it runs through town too), packed as scatter records on the chunk's own
 *  triangles, clear of the trees already standing. */
function streetLamps(data:ChunkData,world:WorldField,urbanAt:(x:number,z:number)=>number,street:StreetContext,plan:WorldScatterPlan):Float32Array{
  const x0=data.cx*data.size,z0=data.cz*data.size,x1=x0+data.size,z1=z0+data.size,probe=makeNearestRoadPoint();
  const bedHalf=ROAD_PROFILE.bedHalf;
  // Out of the ride's lane: its asphalt (and a kerb's width) where the network draws it, else the ribbon's bed.
  const clearOfRide=rideInNetwork?(x:number,z:number)=>{roadIndex.nearest(x,z,probe,RIDE_HALF_MAX+.3);return probe.segment<0||Math.sqrt(probe.distanceSq)>=rideHalf(probe)+.3;}:(x:number,z:number)=>roadIndex.nearest(x,z,probe,bedHalf+.8).distanceSq>(bedHalf+.8)**2;
  const taken:number[]=[];
  for(const [kind,r] of STANDING){const rec=kind==="lamp"?undefined:plan.batches[kind];if(rec)for(let i=0;i<rec.length;i+=SCATTER_STRIDE)taken.push(rec[i],rec[i+2],r*rec[i+4]);}
  const spots=streetLights(world,{x0,z0,x1,z1,street,urban:urbanAt,city:city??(()=>true),clear:clearOfRide,taken,areas:junctionAreas(world,{x0,z0,x1,z1,street})});
  // The ridden ribbon: alternating sides every LAMP_SPACING, on the pavement beside it.
  if(!rideInNetwork)for(let i=1,d=0,next=LAMP_SPACING/2,k=0;i<trackPoints.length;i++){
    const a=trackPoints[i-1],b=trackPoints[i],dx=b.x-a.x,dz=b.z-a.z,len=Math.hypot(dx,dz);
    if(len<1e-6)continue;
    while(next<=d+len){
      const t=(next-d)/len,px=a.x+dx*t,pz=a.z+dz*t,side=k%2?-1:1,nx=-dz/len*side,nz=dx/len*side,off=halfAtPoint(i-1,t)+1.5,x=px+nx*off,z=pz+nz*off;
      next+=LAMP_SPACING;k++;
      if(x<x0||x>=x1||z<z0||z>=z1||urbanAt(x,z)<.35)continue;
      if((trackBridge?.[i]??0)>.5||world.roadEdge(x,z,3)<.6||!clearOfRide(x,z)||world.inBuilding(x,z))continue;
      spots.push(x,z,Math.atan2(nz,-nx));
    }
    d+=len;
  }
  const out=new Float32Array(spots.length/3*SCATTER_STRIDE);
  for(let i=0,n=0;i<spots.length;i+=3,n+=SCATTER_STRIDE){
    // On the ground: the 0.5 m base passes through a sidewalk where there is one, and nothing floats where there is not.
    out[n]=spots[i];out[n+1]=scatterSurface(data,spots[i],spots[i+1]).y-.02;out[n+2]=spots[i+1];out[n+3]=spots[i+2];
    out[n+4]=1;out[n+5]=1;out[n+6]=1;out[n+7]=1;
  }
  return out;
}

/** Country avenues: out of town, stretches of the ride are lined with a row of poplars or
 *  broadleaf trees on one side (sometimes both), as farm roads often are. Stretches are
 *  AVENUE_BLOCK metres of road, chosen by hash along the route, so they are stable. */
const AVENUE_BLOCK=450,AVENUE_SPACING=9,AVENUE_OFFSET=3.2;
function countryAvenues(data:ChunkData,world:WorldField,classes:Uint8Array):{poplar:Float32Array;broadleaf:Float32Array}{
  const x0=data.cx*data.size,z0=data.cz*data.size,x1=x0+data.size,z1=z0+data.size,N=Math.round(Math.sqrt(classes.length)),cell=data.size/N;
  const cover=(x:number,z:number)=>classes[Math.min(N-1,Math.max(0,Math.floor((z-z0)/cell)))*N+Math.min(N-1,Math.max(0,Math.floor((x-x0)/cell)))];
  const open=new Set<number>([0,1,2,5]);// none, farmland, grass, scrub
  const probe=makeNearestRoadPoint(),out={poplar:[] as number[],broadleaf:[] as number[]};
  const h=(a:number,b:number)=>{let v=Math.imul(a|0,0x27d4eb2d)^Math.imul(b|0,0x165667b1);v=Math.imul(v^(v>>>15),0x85ebca6b);return((v^(v>>>13))>>>0)/4294967296;};
  for(let i=1,d=0,next=AVENUE_SPACING/2;i<trackPoints.length;i++){
    const a=trackPoints[i-1],b=trackPoints[i],dx=b.x-a.x,dz=b.z-a.z,len=Math.hypot(dx,dz);
    if(len<1e-6)continue;
    while(next<=d+len){
      const s=next,t=(s-d)/len,px=a.x+dx*t,pz=a.z+dz*t;next+=AVENUE_SPACING;
      const block=Math.floor(s/AVENUE_BLOCK),pick=h(block,77);
      if(pick>.38)continue;
      const both=pick<.1,poplar=h(block,91)<.6,sides=both?[1,-1]:[h(block,83)<.5?1:-1];
      for(const side of sides){
        const jitter=(h(Math.round(s),side*7)-.5)*1.2,off=halfAtPoint(i-1,t)+AVENUE_OFFSET+(h(Math.round(s),side*13)-.5)*.6;
        const nx=-dz/len*side,nz=dx/len*side,x=px+nx*off+dx/len*jitter,z=pz+nz*off+dz/len*jitter;
        if(x<x0||x>=x1||z<z0||z>=z1||!open.has(cover(x,z)))continue;
        if((trackBridge?.[i]??0)>.3||world.roadEdge(x,z,4)<2.5||world.streamEdge(x,z,4)<1.5||world.inBuilding(x,z)||world.waterLevelAt(x,z)!==undefined)continue;
        // Keep the ridden road itself (and other passes of it) clear.
        if(roadIndex.nearest(x,z,probe,RIDE_HALF_MAX+2.5).segment>=0&&Math.sqrt(probe.distanceSq)<rideHalf(probe)+2.5)continue;
        const y=scatterSurface(data,x,z),scale=poplar?.9+h(Math.round(s),side*17)*.3:1+h(Math.round(s),side*19)*.35;
        if(y.ny<.8)continue;
        (poplar?out.poplar:out.broadleaf).push(x,y.y-.05,z,h(Math.round(s),side*23)*Math.PI*2,scale,scale*(.92+h(Math.round(s),side*29)*.16),scale,.9+h(Math.round(s),side*31)*.2);
      }
    }
    d+=len;
  }
  return {poplar:Float32Array.from(out.poplar),broadleaf:Float32Array.from(out.broadleaf)};
}

/** How far street trees sit into the ground (m), so no triangle edge leaves them floating. */
const STREET_TREE_SEAT=.04;
/** Street trees for a real-world chunk, clear of lamps, packed as scatter records on the sidewalk top. */
function streetTrees(data:ChunkData,world:WorldField,street:StreetContext,nearRide:(x:number,z:number,margin:number)=>boolean,lamps:Float32Array):Float32Array{
  const spots=world.streetTrees(data.cx,data.cz,data.size,street,nearRide),kept:number[]=[];
  for(let i=0;i<spots.length;i+=4){
    let clash=false;
    for(let n=0;n<lamps.length&&!clash;n+=SCATTER_STRIDE)clash=Math.hypot(lamps[n]-spots[i],lamps[n+2]-spots[i+1])<2.5;
    if(!clash)kept.push(spots[i],spots[i+1],spots[i+2],spots[i+3]);
  }
  const out=new Float32Array(kept.length/4*SCATTER_STRIDE);
  for(let i=0,n=0;i<kept.length;i+=4,n+=SCATTER_STRIDE){
    // Seated 8 cm into the sidewalk slab (which can dip a little between its vertices); the soil
    // pit is modelled that much higher, so it still shows at the slab's surface.
    // On a raised sidewalk (streetNetwork.ts) its top is the surface.
    const s=kept[i+3];out[n]=kept[i];out[n+1]=scatterSurface(data,kept[i],kept[i+1]).y+world.sidewalkLift(kept[i],kept[i+1],street)-STREET_TREE_SEAT;out[n+2]=kept[i+1];out[n+3]=kept[i+2];
    let tint=.92+(s-.9)*.5;out[n+4]=s;out[n+5]=s;out[n+6]=s;
    // One species per street: some side streets plant a slimmer, deeper-green tree (`vegetation.ts`).
    if(slimStreetTree(world,kept[i],kept[i+1],nearRide)){out[n+4]*=SLIM_STREET.w;out[n+5]*=SLIM_STREET.h;out[n+6]*=SLIM_STREET.w;tint*=SLIM_STREET.tone;}
    // In the paving it shows its soil pit; on a grass verge not (`ASSET_VARIANTS.streetTree`).
    const paved=world.pavedEdge(kept[i],kept[i+1],2,street.town)<0||world.sidewalkLift(kept[i],kept[i+1],street)>0;
    out[n+7]=variantTint(paved?0:1,tint);
  }
  return out;
}

/** The ridden road over a chunk (with a margin) for the parks (`parks.ts`): first passes only,
 *  off bridges, with its half width and the route's distance at each point. */
function rideStretches(data:ChunkData):RideRun[]{
  const pad=30,x0=data.cx*data.size-pad,z0=data.cz*data.size-pad,x1=x0+data.size+2*pad,z1=z0+data.size+2*pad,runs:RideRun[]=[];
  const here=makeNearestRoadPoint(),other=makeNearestRoadPoint();let run:RideRun|null=null;
  for(let i=0;i<trackPoints.length;i++){
    const p=trackPoints[i];let keep=p.x>=x0&&p.x<=x1&&p.z>=z0&&p.z<=z1&&(trackBridge?.[i]??0)<.5;
    if(keep){
      // A repeated pass of the same street is the earlier pass's.
      roadIndex.nearest(p.x,p.z,here,.5);roadIndex.nearest(p.x,p.z,other,1.5,here.s,OTHER_PASS_GAP);
      if(other.segment>=0&&other.s<here.s)keep=false;
    }
    if(keep){(run??=(runs.push({x:[],z:[],h:[],s:[]}),runs[runs.length-1])).x.push(p.x);run.z.push(p.z);run.h!.push(trackHalf?.[i]??ROAD_HALF);run.s!.push(here.s);}else run=null;
  }
  return runs.filter(r=>r.x.length>=2);
}

/** Street furniture sits this far into the chunk's surface, so a slab dipping between vertices
 *  never leaves a gap under it; poles go in a little less (m). */
const FURNITURE_SEAT=.05,POLE_SEAT=.02;
/** Furniture on a post or pole: stands on any slope, set in a little less. */
const POLES=new Set<FurnitureKind>(["lamp","lampCurved","lantern","bandera","signal","crossingSign","directionSign","stopSign","yieldSign","prioritySign","cycleSign","speed50Sign","speed80Sign","placeSign","bollard","post","railing"]);
/** Scatter kinds that already stand in town, and the room each takes (m, times its scale). */
const STANDING:[keyof WorldScatterPlan["batches"],number][]=[["lamp",.35],["streetTree",.9],["broadleaf",1.3],["autumnTree",1.1],["blossomTree",1.2],["pine",1.2],["poplar",.8],["bush",.7]];
/** Street furniture for a real-world town chunk (`world/streetFurniture.ts`): the lamps restyled
 *  by where they stand, then signals, signs, benches, bins, bollards, bike racks and planters,
 *  packed as scatter records on the chunk's own triangles. */
function furnishStreets(data:ChunkData,world:WorldField,street:StreetContext,nearRide:(x:number,z:number,margin:number)=>boolean,classes:Uint8Array,plan:WorldScatterPlan,ground:(x:number,z:number)=>number){
  const x0=data.cx*data.size,z0=data.cz*data.size,N=Math.round(Math.sqrt(classes.length)),cell=data.size/N,probe=makeNearestRoadPoint();
  const taken:number[]=[],lamps=plan.batches.lamp,lampSpots:number[]=[];
  for(const [kind,r] of STANDING){const rec=plan.batches[kind];if(rec)for(let i=0;i<rec.length;i+=SCATTER_STRIDE)taken.push(rec[i],rec[i+2],r*rec[i+4]);}
  if(lamps)for(let i=0;i<lamps.length;i+=SCATTER_STRIDE)lampSpots.push(lamps[i],lamps[i+2]);
  const ctx:FurnitureContext={x0,z0,x1:x0+data.size,z1:z0+data.size,street,urban:urban!,oldTown:oldTown??(()=>0),nearRide,taken,lamps:lampSpots,height:ground,city:city??undefined,
    cover:(x,z)=>classes[Math.min(N-1,Math.max(0,Math.floor((z-z0)/cell)))*N+Math.min(N-1,Math.max(0,Math.floor((x-x0)/cell)))],
    ride:(x,z,reach)=>{
      roadIndex.nearest(x,z,probe,reach);if(probe.segment<0)return null;
      const a=trackPoints[probe.segment],b=trackPoints[probe.segment+1]??a,l=Math.hypot(b.x-a.x,b.z-a.z)||1;
      const c0=trackCycle?.[probe.segment]??0,c1=trackCycle?.[probe.segment+1]??c0;
      return {x:probe.x,z:probe.z,dx:(b.x-a.x)/l,dz:(b.z-a.z)/l,half:rideHalf(probe),d:Math.sqrt(probe.distanceSq),cycle:c0+(c1-c0)*probe.t};
    }};
  const spots=streetFurniture(world,ctx),records:Partial<Record<keyof WorldScatterPlan["batches"],number[]>>={};
  // Traffic signs (`roadSigns.ts`), clear of the furniture just placed; quiet at signalled junctions.
  const placed=[...taken];for(const list of Object.values(spots))for(let i=0;i<list.length;i+=4)placed.push(list[i],list[i+1],.5);
  const signal=spots.signal??[],signals:number[]=[];for(let i=0;i<signal.length;i+=4)signals.push(signal[i],signal[i+1]);
  Object.assign(spots,roadSigns(world,{...ctx,taken:placed},signals));
  // Parks and town lawns (`parks.ts`): lamps, benches, allées, beds and lawn trees round what the streets put there.
  const parks=parkFurniture(world,ctx,spots,rideStretches(data));
  for(const [kind,list] of Object.entries(parks))((spots as Record<string,number[]>)[kind]??=[]).push(...list);
  // Lamps keep their seat (the base passes through a sidewalk); each takes its style (the square
  // lamp and the village pole are one batch, in variants).
  if(lamps){
    delete plan.batches.lamp;plan.instances-=lamps.length/SCATTER_STRIDE;
    for(let i=0;i<lamps.length;i+=SCATTER_STRIDE){const [batch,variant]=furnitureBatch(lampStyle(world,ctx,lamps[i],lamps[i+2]));(records[batch]??=[]).push(...lamps.subarray(i,i+7),variantTint(variant,lamps[i+7]));}
  }
  for(const [kind,list] of Object.entries(spots) as [FurnitureKind|ParkKind,number[]][]){
    const pole=POLES.has(kind as FurnitureKind),[batch,variant]=furnitureBatch(kind as FurnitureKind),plant=PLANTS.has(kind);
    for(let i=0;i<list.length;i+=4){
      const x=list[i],z=list[i+1],deck=list[i+3];
      // On a quay's promenade deck: stood on its slabs (flat, so barely set in).
      if(Number.isFinite(deck)){(records[batch]??=[]).push(x,deck-POLE_SEAT,z,list[i+2],1,1,1,variantTint(variant,kind==="planterTree"?.94+furnitureHash(x,z)*.12:1));continue;}
      const y=scatterSurface(data,x,z);
      // Seats and blocks want level ground; poles and plants stand anywhere.
      if(!pole&&!plant&&y.ny<.92)continue;
      const h=furnitureHash(x,z),tone=kind==="stoneCube"||kind==="planter"||kind==="planterTree"?.94+h*.12:plant?.9+h*.2:1,scale=kind==="bush"?.5+h*.2:plant?.85+h*.25:1;
      (records[batch]??=[]).push(x,y.y-(pole?POLE_SEAT:FURNITURE_SEAT),z,list[i+2],scale,scale,scale,variantTint(variant,tone));
    }
  }
  for(const [kind,list] of Object.entries(records) as [keyof WorldScatterPlan["batches"],number[]][]){const old=plan.batches[kind];plan.batches[kind]=old?Float32Array.from([...old,...list]):Float32Array.from(list);plan.instances+=list.length/SCATTER_STRIDE;}
}
/** Trees and shrubs among the furniture spots (`parks.ts`): stood on slopes, sized and toned each. */
const PLANTS=new Set<string>(["broadleaf","poplar","bush"]);
/** Every street's sidewalk band counts as paving for vegetation (in the country: its verge). */
const EVERYWHERE=()=>true;
const furnitureHash=(x:number,z:number)=>{let v=Math.imul(Math.round(x*3)|0,0x27d4eb2d)^Math.imul(Math.round(z*3)|0,0x165667b1);v=Math.imul(v^(v>>>15),0x85ebca6b);return((v^(v>>>13))>>>0)/4294967296;};

const ctx = self as unknown as DedicatedWorkerGlobalScope;

function meshBuffers(mesh:MeshArrays|null):ArrayBuffer[]{
  return mesh?[mesh.positions.buffer,mesh.normals.buffer,mesh.colors.buffer,...(mesh.extra?[mesh.extra.buffer]:[]),...(mesh.indices?[mesh.indices.buffer]:[])] as ArrayBuffer[]:[];
}

ctx.onmessage = (e: MessageEvent<TerrainWorkerRequest>) => {
  const msg = e.data;
  if (msg.type === "init") {
    // Each stage's time goes back to the page's perf trace (PERF panel, profile scripts).
    const stages:[string,number][]=[];let at=performance.now();
    const mark=(stage:string)=>{const now=performance.now();stages.push([stage,now-at]);at=now;};
    const real=msg.realTerrain;
    // Scenery ground uses a lightly smoothed model; the ridden road keeps its own fitted profile.
    const ground=real?prepareGround(real,msg.routeWorld):null,elevation=ground?.elevation,town=ground?.town;
    mark("ground");
    urban=ground&&msg.routeWorld?ground.urban:null;
    blocks=town&&msg.routeWorld?urbanWeight(msg.routeWorld,40,true):null;
    oldTown=msg.routeWorld?oldTownWeight(msg.routeWorld):null;
    city=msg.routeWorld?cityTest(msg.routeWorld):null;
    mark("town");
    elevationDatum=real?.manifest.datum;
    const natural=ground?.height;
    gen = new TerrainGen(msg.terrainOptions,natural);
    trackPoints = msg.trackPoints;
    lakes = msg.lakes;
    ravines = msg.ravines;
    heightOffset = msg.heightOffset;
    roadIndex = new PolylineIndex(trackPoints);
    worldName = msg.worldName ?? "mixed"; scatterSeed = msg.scatterSeed ?? msg.terrainOptions.seed ?? 1; zones = msg.zones ?? [];
    trackBridge=msg.trackBridge??null;
    trackHalf=msg.trackHalf??null;
    const line=msg.riderLine;riderIndex=line&&line.length>=4?new PolylineIndex(Array.from({length:line.length/2},(_,i)=>({x:line[i*2],y:0,z:line[i*2+1]}))):null;
    trackCycle=msg.trackCycle??null;
    deckSpans=deckSpansOf(trackPoints,trackBridge);abutments=abutmentsOf(trackPoints,trackBridge);
    rideDeckEnds=[];if(trackBridge)for(let i=1;i<trackPoints.length;i++)if(((trackBridge[i]??0)>.5)!==((trackBridge[i-1]??0)>.5)){const p=trackPoints[(trackBridge[i]??0)>.5?i:i-1];rideDeckEnds.push({x:p.x,z:p.z});}terrainCell=msg.terrainOptions.chunkSize&&msg.terrainOptions.resolution?msg.terrainOptions.chunkSize/msg.terrainOptions.resolution:8;
    rideInNetwork=!!msg.routeWorld?.roads.some(r=>r.ride);rideBed=rideInNetwork?0:.5;
    groundColor=msg.groundColor??groundColor;
    const deckPoint=makeNearestRoadPoint();
    const riddenDeck=trackBridge?(x:number,z:number)=>{
      roadIndex.nearest(x,z,deckPoint,60);
      if(deckPoint.segment<0)return null;
      const a=trackBridge![deckPoint.segment]??0,b=trackBridge![deckPoint.segment+1]??a;
      return a+(b-a)*deckPoint.t>.5?{y:deckPoint.y,d:Math.sqrt(deckPoint.distanceSq)}:null;
    }:undefined;
    const ridePoint=makeNearestRoadPoint();
    const ride=(x:number,z:number)=>{roadIndex.nearest(x,z,ridePoint,30);return ridePoint.segment>=0?{x:ridePoint.x,z:ridePoint.z,y:ridePoint.y,d:Math.sqrt(ridePoint.distanceSq),half:rideHalf(ridePoint)}:null;};
    mark("track");
    field=msg.routeWorld&&natural?new WorldField(msg.routeWorld,natural,riddenDeck,ride):null;
    mark("field");
    const tunnels=msg.tunnels??[];tunnelClearance=new SegmentGrid(40);
    field?.continueTunnels(tunnels.flatMap(t=>[t.points[0],t.points[t.points.length-1]]));
    for(const t of tunnels)for(let i=1;i<t.points.length;i++){const a=t.points[i-1],b=t.points[i];tunnelClearance.add(a.x,a.z,a.y,b.x,b.z,b.y,t.half+1.5,0);}
    if(deckSpans.length)field?.markUnderpasses(underRideDeck);
    roadLevel=null;
    if(msg.fitTerrainToRoad&&!real&&trackPoints.length>1){
      const probe=makeNearestRoadPoint(),generator=gen;
      roadLevel=new RoadLevelField(trackPoints,(x,z)=>generator.heightAt(x,z),(x,z)=>Math.sqrt(roadIndex.nearest(x,z,probe,700).distanceSq),
        (x,z)=>{const p=roadIndex.nearest(x,z,probe,700);return{distance:Math.sqrt(p.distanceSq),y:p.y};});
    }
    mark("tunnels");
    surfaceJoins=new SurfaceJoins([],terrainCell);
    tunnelGround=new TunnelGround([],terrainCell);
    // Standing water settles on the finished ground, then rings its shore; mapped bridge decks
    // meet their approaches on the finished ground: the same in every chunk.
    mark("level");
    ringsOn=false;field?.settleWater(surfaceHeight,(x,z)=>{roadIndex.nearest(x,z,normalRoad,RIDE_HALF_MAX+RIDE_KEEP);return normalRoad.segment>=0&&Math.sqrt(normalRoad.distanceSq)<=rideHalf(normalRoad)+RIDE_KEEP;});ringsOn=true;
    mark("water");
    // The streets are graded on the ground as it stands now, before their own grade, the surface
    // joins and the mapped tunnels below; their regions grade later (as chunks ask), so the
    // grading keeps these, not whatever replaces them.
    if(field){
      const f=field,joins=surfaceJoins,tunnelBeds=tunnelGround,mapped=f.tunnels;
      f.gradeStreets((x,z)=>{
        const natural=naturalAt(x,z),base=f.shapeBase(x,z,natural),y=fittedRoadGround(x,z,base,f.fillAt(x,z,base));
        return joins.height(x,z,tunnelBeds.height(x,z,mapped?.height(x,z,y)??y));
      },terrainCell);
    }
    mark("streets");
    surfaceJoins=new SurfaceJoins(msg.surfaceJoins??[],terrainCell);
    tunnelGround=new TunnelGround(tunnels,terrainCell);
    field?.seamDecks(surfaceHeight);
    field?.prepareTunnels(surfaceHeight,tunnels);
    mark("decks");
    horizonHeight=null;horizonClearing=null;
    if(real&&elevation){
      // Streamed chunks' ground near the route, blended into the coarse horizon tiles beyond it.
      const far=real.horizon&&real.manifest.horizon?new ElevationSampler(real.reference,real.manifest.horizon.zoom,real.horizon):null,b=real.manifest.bounds,datum=real.manifest.datum;
      horizonHeight=(x,z)=>{
        let near=elevation.heightOrUndefined(x,z);
        if(near!==undefined&&ground)near=ground.height(x,z)+datum;
        const distant=far?.heightOrUndefined(x,z);
        if(near===undefined)return distant===undefined?undefined:distant-datum;
        if(distant===undefined)return near-datum;
        const inside=Math.min(x-b.minX,b.maxX-x,z-b.minZ,b.maxZ-z),w=Math.max(0,Math.min(1,inside/1500));
        return distant+(near-distant)*w*w*(3-2*w)-datum;
      };
      horizonDatum=datum;
    }
    ctx.postMessage({ type: "init-timing", stages });
    return;
  }
  if (msg.type === "horizon") {
    if (!horizonHeight) { ctx.postMessage({ id: msg.id, error: "no real terrain" }); return; }
    try {
      // Landmarks on the skyline stand in clearings of the distant woods (`skyline.ts`).
      if (field && !horizonClearing) { const f = field; horizonClearing = skylineClearing(f.world, b => f.forts.styled(b)); }
      const mesh = buildHorizon(msg.x, msg.z, horizonHeight, (x, z) => field?.farColor(x, z) ?? null, horizonDatum, horizonClearing ?? undefined);
      ctx.postMessage({ id: msg.id, data: mesh }, [mesh.positions.buffer, mesh.colors.buffer]);
    } catch (error) {
      ctx.postMessage({ id: msg.id, error: error instanceof Error ? error.message : String(error) });
    }
    return;
  }
  if (msg.type === "skyline") {
    // Seated on the distant landscape's ground; churches face the streets they do near.
    const started=performance.now(),ground=horizonHeight,f=field;
    if(!ground||!f){ctx.postMessage({id:msg.id,data:{mesh:null,landmarks:0,triangles:0,ms:0}});return;}
    try{
      const nearRide=(x:number,z:number,margin:number)=>{roadIndex.nearest(x,z,normalRoad,margin+RIDE_HALF_MAX+.5);return normalRoad.segment>=0&&Math.sqrt(normalRoad.distanceSq)<margin+rideHalf(normalRoad)+.5;};
      const built=buildSkyline(f.world,(x,z)=>ground(x,z)??0,{street:churchStreets(f,nearRide),commercial:(x,z)=>f.commercialAt(x,z),fortress:b=>f.forts.styled(b)});
      const data:SkylineMesh={...built,ms:performance.now()-started};
      ctx.postMessage({id:msg.id,data},built.mesh?meshBuffers(built.mesh):[]);
    }catch(error){ctx.postMessage({id:msg.id,error:error instanceof Error?error.message:String(error)});}
    return;
  }
  if (msg.type === "gen") {
    if (!gen) {
      // Should not happen — caller must always init before gen.
      ctx.postMessage({ id: msg.id, error: "not initialised" });
      return;
    }
    const started=performance.now();
    try {
    const data = gen.generateChunk(msg.kx, msg.kz,"deferred");
    if(roadLevel){
      for(let i=0;i<data.heights.length;i++){const y=roadLevel.height(data.positions[i*3],data.positions[i*3+2],data.heights[i]);data.heights[i]=y;data.positions[i*3+1]=y;}
    }
    let fills:Float32Array|null=null;
    if(field){
      // Mapped water and road beds shape the ground before the ride is fitted in; fill under
      // raised roads goes in with the ride (it keeps off the ride's bed).
      fills=new Float32Array(data.heights.length);
      for(let i=0;i<data.heights.length;i++){const x=data.positions[i*3],z=data.positions[i*3+2],y=field.shapeBase(x,z,data.heights[i]);fills[i]=field.fillAt(x,z,y);data.heights[i]=y;data.positions[i*3+1]=y;}
    }
    if(field||trackBridge){
      let mn=Infinity,mx=-Infinity;
      for(let i=0;i<data.heights.length;i++){const x=data.positions[i*3],z=data.positions[i*3+2],y=fittedGround(x,z,data.heights[i],fills?fills[i]:-Infinity);data.heights[i]=y;data.positions[i*3+1]=y;mn=Math.min(mn,y);mx=Math.max(mx,y);}
      data.stats.minHeight=mn;data.stats.maxHeight=mx;
    }else blendChunkToWorld(data, trackPoints, heightOffset, lakes, ravines, roadIndex);
    recomputeChunkNormals(data,surfaceHeight);
    let world:ChunkWorldLayers|undefined,worldScatter:WorldScatterPlan;
    if(field){
      const n=data.resolution+1,step=data.size/data.resolution,x0=data.cx*data.size,z0=data.cz*data.size;
      const inside=(x:number,z:number)=>x>=x0&&x<=x0+data.size&&z>=z0&&z<=z0+data.size;
      // The ground normal at (x, z), bilinear between the grid's vertex normals (the four corners
      // summed in a fixed order, without allocating: it runs for every texel of the land cover).
      const normalInto=(x:number,z:number,out:[number,number,number]):[number,number,number]=>{
        if(!inside(x,z)){out[0]=0;out[1]=1;out[2]=0;return out;}
        const gx=Math.min(data.resolution-1e-6,(x-x0)/step),gz=Math.min(data.resolution-1e-6,(z-z0)/step),ix=Math.floor(gx),iz=Math.floor(gz),fx=gx-ix,fz=gz-iz,N=data.normals;
        const w0=(1-fx)*(1-fz),w1=fx*(1-fz),w2=(1-fx)*fz,w3=fx*fz,k0=(iz*n+ix)*3,k1=(iz*n+ix+1)*3,k2=((iz+1)*n+ix)*3,k3=((iz+1)*n+ix+1)*3;
        let a=0,b=0,c=0;
        a+=N[k0]*w0;b+=N[k0+1]*w0;c+=N[k0+2]*w0;a+=N[k1]*w1;b+=N[k1+1]*w1;c+=N[k1+2]*w1;
        a+=N[k2]*w2;b+=N[k2+1]*w2;c+=N[k2+2]*w2;a+=N[k3]*w3;b+=N[k3+1]*w3;c+=N[k3+2]*w3;
        const l=Math.hypot(a,b,c)||1;out[0]=a/l;out[1]=b/l;out[2]=c/l;return out;
      };
      const normalAt=(x:number,z:number):[number,number,number]=>normalInto(x,z,[0,0,0]),scratchNormal:[number,number,number]=[0,0,0];
      // Meshes drape on the triangles actually rendered for this chunk; beyond it, on the same
      // triangles the neighbouring chunk renders (the ground at its grid vertices, interpolated
      // the same way), so work that spans a chunk edge (quay walls, riprap) agrees on both sides.
      const vertexHeights=new Map<number,number>();
      const vertex=(i:number,j:number)=>{const k=(i+32768)*65536+(j+32768);let y=vertexHeights.get(k);if(y===undefined){y=surfaceHeight(i*step,j*step);vertexHeights.set(k,y);}return y;};
      const gridSurface=(x:number,z:number)=>{const gx=x/step,gz=z/step,i=Math.floor(gx),j=Math.floor(gz),fx=gx-i,fz=gz-j;
        return fx+fz<=1?vertex(i,j)+(vertex(i+1,j)-vertex(i,j))*fx+(vertex(i,j+1)-vertex(i,j))*fz:vertex(i+1,j+1)+(vertex(i,j+1)-vertex(i+1,j+1))*(1-fx)+(vertex(i+1,j)-vertex(i+1,j+1))*(1-fz);};
      const ground=(x:number,z:number)=>inside(x,z)?scatterSurface(data,x,z).y:gridSurface(x,z);
      // Within `margin` of the ride's bed (its asphalt, as wide as the street here, plus `rideBed`).
      const nearRide=(x:number,z:number,margin:number)=>{const reach=margin+RIDE_HALF_MAX+rideBed;if(reach<=0)return false;roadIndex.nearest(x,z,normalRoad,reach);return normalRoad.segment>=0&&Math.sqrt(normalRoad.distanceSq)<margin+rideHalf(normalRoad)+rideBed;};
      // Distance beyond the ridden asphalt's edge, within `reach` (planting, `vegetation.ts`).
      const rideEdge=(x:number,z:number,reach:number)=>{roadIndex.nearest(x,z,normalRoad,reach+RIDE_HALF_MAX);return normalRoad.segment>=0?Math.sqrt(normalRoad.distanceSq)-rideHalf(normalRoad):Infinity;};
      // Made ground (fill, abutments): the finished ground well above the natural (only asked on steep texels).
      const made=(x:number,z:number)=>surfaceHeight(x,z)-naturalAt(x,z)>1;
      const painted=field.paint(data.cx,data.cz,data.size,(x,z)=>normalInto(x,z,scratchNormal)[1],groundColor,urban??undefined,blocks??undefined,ground,made);
      // Town streets: raised sidewalks, street trees (the ridden street is one of them); the
      // chunk's meshes and road mask share one town test (and so one street network).
      const townAt=urban?(x:number,z:number)=>field!.townAt(x,z,urban!):(x:number,z:number)=>field!.townAt(x,z,undefined);
      const street:StreetContext|undefined=urban?{town:townAt,ride:(x,z,reach=12)=>Math.sqrt(roadIndex.nearest(x,z,streetRidePoint,reach).distanceSq),rideHalf:(x,z)=>{roadIndex.nearest(x,z,streetRidePoint,12);return rideHalf(streetRidePoint);},rider:onRiderLine,bounds:{minX:data.cx*data.size,minZ:data.cz*data.size,maxX:(data.cx+1)*data.size,maxZ:(data.cz+1)*data.size}}:undefined;
      const lineMask=new Uint8Array(MASK*MASK*4);
      world={...field.meshes(data.cx,data.cz,data.size,ground,normalAt,nearRide,street),texture:painted.texture,textureSize:Math.round(Math.sqrt(painted.classes.length)),roadMask:field.roadMask(data.cx,data.cz,data.size,townAt,lineMask,nearRide),streamMask:field.streamMask(data.cx,data.cz,data.size,townAt,lineMask),lineMask};
      if(world.sidewalks)world.sidewalks=drapeMesh(world.sidewalks,ground,step);
      if(world.markings)world.markings=drapeMesh(world.markings,ground,step);
      // Exact ground roads near the camera (the ground shader, `vectorRoads.ts`).
      const vec=field.vectorRoads(data.cx,data.cz,data.size,townAt);world.vectors={data:vec.data,height:vec.height};
      // Guardrails along country roads, joined into the chunk's structures (no draw of their own).
      if(urban)world.structures=joinMeshes(world.structures,guardrails(field,{x0:data.cx*data.size,z0:data.cz*data.size,x1:(data.cx+1)*data.size,z1:(data.cz+1)*data.size,ground,town:townAt,urban,nearRide,bridgeEnds:rideDeckEnds}));
      // Nothing grows through the promenade built out over a quay's bank or a pier's deck.
      // Nor on a sidewalk or path, nor on a country road's verge band (`pavedEdge` with every
      // street's sidewalk band); town lawns are mown and city blocks paved.
      worldScatter=generateRealWorldScatter(data,painted.classes,data.size,roadIndex,(x,z,reach)=>{const e=Math.min(field!.roadEdge(x,z,reach),field!.streamEdge(x,z,reach),field!.riverside.clearance(x,z,reach));return e<reach?Math.min(e,field!.pavedEdge(x,z,reach,EVERYWHERE)):e;},scatterSeed,elevationDatum,urban&&blocks?{urban,paved:blocks}:undefined);
      // Riverbanks and slopes: riprap at the quay walls' foot; rocks, reeds and grass tufts on natural banks; rock outcrops on steep ground.
      for(const [kind,records] of Object.entries(field.riverside.bankProps(data.cx,data.cz,data.size,ground,nearRide,street)) as [WorldAssetKind,number[]][]){
        const old=worldScatter.batches[kind];worldScatter.batches[kind]=old?Float32Array.from([...old,...records]):Float32Array.from(records);worldScatter.instances+=records.length/SCATTER_STRIDE;
      }
      // Planting by rule (`vegetation.ts`): house fronts, park path beds, tree bases, stream banks, field edges.
      const planting=plantChunk(field,{x0:data.cx*data.size,z0:data.cz*data.size,size:data.size,classes:painted.classes,surface:(x,z)=>scatterSurface(data,x,z),rideEdge,urban:urban??undefined,ride:trackPoints},worldScatter.batches);
      for(const [kind,records] of Object.entries(planting) as [WorldAssetKind,number[]][]){
        const old=worldScatter.batches[kind];worldScatter.batches[kind]=old?Float32Array.from([...old,...records]):Float32Array.from(records);worldScatter.instances+=records.length/SCATTER_STRIDE;
      }
      if(urban&&street){
        const lamps=streetLamps(data,field,urban,street,worldScatter);
        if(lamps.length){worldScatter.batches.lamp=lamps;worldScatter.instances+=lamps.length/SCATTER_STRIDE;}
        const trees=streetTrees(data,field,street,nearRide,lamps);
        if(trees.length){worldScatter.batches.streetTree=trees;worldScatter.instances+=trees.length/SCATTER_STRIDE;}
        furnishStreets(data,field,street,nearRide,painted.classes,worldScatter,ground);
      }
      // Nothing stands in a fortification wall or on its rampart (`fortress.ts`).
      field.forts.clearScatter(worldScatter,SCATTER_STRIDE,data.cx*data.size,data.cz*data.size,data.size);
      const avenue=countryAvenues(data,field,painted.classes);
      // Merged with what stands (the parks' poplars among it).
      if(avenue.poplar.length){const old=worldScatter.batches.poplar;worldScatter.batches.poplar=old?Float32Array.from([...old,...avenue.poplar]):avenue.poplar;worldScatter.instances+=avenue.poplar.length/SCATTER_STRIDE;}
      if(avenue.broadleaf.length){const old=worldScatter.batches.broadleaf;worldScatter.batches.broadleaf=old?Float32Array.from([...old,...avenue.broadleaf]):avenue.broadleaf;worldScatter.instances+=avenue.broadleaf.length/SCATTER_STRIDE;}
      // Residential plots (`world/plots.ts`): fences, gates, drives, sheds, vegetable patches and
      // garden trees near the ride, lawn tones; last, so drives keep clear of what the street placed.
      if(urban)plotChunk(field,{x0:data.cx*data.size,z0:data.cz*data.size,size:data.size,ground,surface:(x,z)=>scatterSurface(data,x,z),rideEdge,town:townAt,paved:blocks??undefined},worldScatter,world,painted.classes);
      clearRoadScatter(worldScatter,vec.data,x0,z0,(x,z)=>{
        const k=(Math.min(MASK-1,Math.max(0,Math.floor((z-z0)/data.size*MASK)))*MASK+Math.min(MASK-1,Math.max(0,Math.floor((x-x0)/data.size*MASK))))*4;
        return Math.min(field!.roadEdge(x,z,2),(Math.min(world!.roadMask[k],world!.streamMask[k+2],Math.max(world!.streamMask[k+1],world!.streamMask[k+3]))-128)/MASK_SCALE);
      },(x,z,y)=>{const p=tunnelClearance.nearest(x,z,1,tunnelProbe);return p.tag>=0&&p.edge<.35&&y<p.y+8||!!field?.tunnels?.clear(x,z,y);},data.size);
    }else worldScatter = generateWorldScatter(data,roadIndex,lakes,worldName,scatterSeed,heightOffset,elevationDatum,
      // Scenery fitted to the road: vegetation zones by height above the road, as the ground colours.
      roadLevel?(x,z,y)=>roadLevel!.colorHeight(x,z,y,heightOffset+20)-heightOffset:undefined,zones.length?zoneAt:undefined);
    let colorHeight:Float32Array|undefined;
    if(roadLevel){
      const floor=heightOffset+20;
      colorHeight=new Float32Array(data.heights.length);
      for(let i=0;i<colorHeight.length;i++)colorHeight[i]=roadLevel.colorHeight(data.positions[i*3],data.positions[i*3+2],data.heights[i],floor);
    }
    const response: TerrainWorkerResponse = { id: msg.id, data: Object.assign(data,{ worldScatter },world?{world}:{},colorHeight?{colorHeight}:{}), ms: performance.now()-started };
    // Transfer the heavy typed-array buffers — zero copy back to main.
    ctx.postMessage(response, [
      data.positions.buffer,
      data.normals.buffer,
      data.uvs.buffer,
      data.indices.buffer,
      data.heights.buffer,
      data.biomes.buffer,
      data.moisture.buffer,
      ...Object.values(worldScatter.batches).map(values => values!.buffer as ArrayBuffer),
      ...(colorHeight?[colorHeight.buffer as ArrayBuffer]:[]),
      ...(world?[world.texture.buffer as ArrayBuffer,world.roadMask.buffer as ArrayBuffer,world.streamMask.buffer as ArrayBuffer,world.lineMask.buffer as ArrayBuffer,...(world.vectors?[world.vectors.data.buffer as ArrayBuffer]:[]),...meshBuffers(world.roads),...meshBuffers(world.markings),...meshBuffers(world.sidewalks),...meshBuffers(world.buildingDetails),...meshBuffers(world.structures),...meshBuffers(world.water),...meshBuffers(world.buildings),...meshBuffers(world.forts),...meshBuffers(world.fortsFar)]:[]),
    ]);
    } catch (error) {
      ctx.postMessage({ id: msg.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
};
