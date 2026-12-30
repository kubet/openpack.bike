// Client-side map fetcher + cache. Single source of truth for the loaded
// map data — Game, Minimap, GradeProfile all read from here so we never
// rebuild the curve from different inputs.

import {networkHalf,networkSurface,rideCycleLanes,ridingLines,rideSections,sampleControlStreets} from "@shared/rideSection";
import type { MapData } from "@shared/mapFormat";
import * as THREE from "three";
import { TrackPath } from "./track";
import { climbNamesIn } from "./climbNames";
import { useUnits } from "./units";
import {loadRealTerrain,loadRouteWorld} from "./world/realTerrainClient";
import {applyRideSun} from "./scene/rideSun";
import {calibratedWorld,rideTownFlags} from "./world/rideContext";
import {deckSpans,rideDecks} from "./scene/rideDecks";
import type {RealTerrainData} from "@shared/realTerrain";
import {ROUTE_WORLD_VERSION,type RouteWorld} from "@shared/routeWorld";
import {prepareGround} from "./world/groundGrade";
import {LAKE_BASIN_REACH,TERRAIN_CELL,drawnHeight,worldConformedHeight} from "./terrainPipeline";
import {ROAD_PROFILE} from "@shared/roadProfile";
import {PolylineIndex,makeNearestRoadPoint} from "@shared/PolylineIndex";
import {OWN_ROAD_VERGE} from "./track";
import {bridgeStations,lakeCrossings,planBridgeSpans,stationsNear,type BridgeSpan} from "./scene/bridgeSpans";

export interface Lake {
  /** World-space lake centre. */
  x: number;
  z: number;
  /** Lake radius (m). */
  radius: number;
  /** Y coordinate of the water surface (m). */
  waterY: number;
  /** How far below waterY the lake bed reaches (m). */
  bedDepth: number;
}

export interface Ravine {
  x: number;
  y: number;
  z: number;
  nx: number;
  nz: number;
  halfWidth: number;
  depth: number;
}

let cachedMap: MapData | null = null;
let cachedName: string | null = null;  // which map was loaded into cache
let cachedTrack: TrackPath | null = null;
let cachedLakes: Lake[] = [];
let cachedRavines: Ravine[] = [];
let inflight: Promise<MapData> | null = null;
let controller: AbortController | null = null;
let cachedTerrain:RealTerrainData|null=null;
let cachedWorld:RouteWorld|null=null;
export function getRealTerrain():RealTerrainData|null{return cachedTerrain;}
/** Mapped surroundings of a real-world route, when prepared and loaded. */
export function getRouteWorld():RouteWorld|null{return cachedWorld;}
export function cancelMapLoad(){controller?.abort();controller=null;inflight=null;}

/** Read ?map=NAME from the URL. Whitelisted to [a-z0-9_-] for safety. */
export function getRequestedMap(): string | null {
  if (typeof window === "undefined") return null;
  const p = new URLSearchParams(window.location.search);
  const name = p.get("map");
  if (!name) return null;
  if (!/^[a-z0-9_-]+$/i.test(name)) return null;
  return name;
}

/** The route as the room knows it (the name the ride joined it by): the boards' key. */
export function routeKey(): string {
  const map = getMap();
  return getRequestedMap() ?? map.meta.routeId ?? map.meta.name;
}

export function loadMapOnce(onProgress?:(message:string)=>void): Promise<MapData> {
  const requested = getRequestedMap();   // "alpine_loop" | null
  const wantKey = requested ?? "__default__";
  // Cached only counts if the URL still asks for the same map. If the
  // user navigated to ?map=fjord_coast after caching alpine_loop, we
  // throw the cache out and fetch fresh.
  if (cachedMap && cachedName === wantKey) {
    // (In the rider's units now: they may have changed since it loaded.)
    if (cachedMap.meta.segments) cachedMap.meta.segments = climbNamesIn(cachedMap.meta.segments, useUnits.getState().units);
    return Promise.resolve(cachedMap);
  }
  if (cachedName !== wantKey) {
    controller?.abort();
    cachedMap = null;
    cachedTrack = null;
    cachedLakes = [];
    cachedRavines = [];
    cachedTerrain=null;
    cachedWorld=null;
    inflight = null;
    cachedName = wantKey;
  }
  if (!inflight) {
    controller=new AbortController();
    const owner=controller,signal=owner.signal;
    const endpoint = requested ? `/api/maps/${encodeURIComponent(requested)}` : "/api/track";
    inflight = fetch(endpoint,{signal})
      .then((r) => r.json())
      .then(async (j: { ok: boolean; map: MapData; error?: string }) => {
        if (!j.ok || !j.map) {
          throw new Error(j.error || "This route could not be loaded from the server.");
        }
        if(signal.aborted || cachedName!==wantKey)throw new DOMException("Route replaced","AbortError");
        const [real,world]=await Promise.all([loadRealTerrain(j.map,signal,onProgress),loadRouteWorld(j.map,signal,onProgress)]);
        if(signal.aborted || cachedName!==wantKey)throw new DOMException("Route replaced","AbortError");
        const track=new TrackPath(j.map.controlPoints,j.map.length,j.map.closed!==false);
        // Real-world routes: the ride lies on roads of the one road network (`w`), drawn by the
        // network like every other road; the ride's cross-section (its width for the ground, its
        // own road where the network has none: decks, tunnels, older data) and the riding line
        // come from the street data of each point.
        const routeWorld=real&&world?calibratedWorld(world):null;
        const closed=j.map.closed!==false,streets=sampleControlStreets(j.map.controlPoints,track.samples,closed,track.controlStations,track.length,routeWorld?.version===ROUTE_WORLD_VERSION?routeWorld.roads:undefined);
        if(streets){
          if(routeWorld?.version===ROUTE_WORLD_VERSION&&streets.road.some(r=>r>=0)&&streets.road.every(r=>r<routeWorld.roads.length))track.roads=streets.road;
          // (The place of each point only shapes the ride's own road's edges: not wanted on the one network.)
          track.sections=rideSections(streets,track.length/track.samples,closed,routeWorld&&!track.roads?rideTownFlags(track.points,track.length/track.samples,closed,routeWorld):null);
          track.halfWidths=track.sections.half;
          // (Without the network's roads the ride keeps the standard line on its own road.)
          if(track.roads&&routeWorld)streets.lane=rideCycleLanes(track.points,streets.road,routeWorld,closed);
          const lines=ridingLines(track.roads?streets:{...streets,road:new Int32Array(streets.road.length).fill(-1)},closed);
          track.ridingLine=lines.line;track.lateralLimit=lines.limit;
          if(track.roads&&routeWorld){
            // The ride's decks exactly where the mapped decks are; the stored bridge stations were
            // measured along the control polyline, metres off the curve (routes prepared before).
            // Each deck drawn as the network draws its road (width, surface).
            track.decks=rideDecks(track,routeWorld,j.map.controlPoints).map(d=>{const r=routeWorld.roads[d.road];return {...d,half:networkHalf(r.kind,r.width/2,!!r.unpaved),surface:networkSurface(r.kind,!!r.unpaved)};});
            const structures=j.map.meta.realWorld?.structures;
            if(structures)j.map.meta.realWorld!.structures={...structures,bridges:deckSpans(track.decks)};
          }
        }
        if(real){const s=j.map.meta.realWorld?.structures,g=prepareGround(real,routeWorld);track.gradeVisually([...(s?.bridges??[]),...(s?.tunnels??[])],routeWorld?rideTownFlags(track.points,track.length/track.samples,closed,routeWorld):undefined,(x,z)=>g.grade.level(x,z));}
        applyRideSun(j.map);
        if(j.map.meta.segments)j.map.meta.segments=climbNamesIn(j.map.meta.segments,useUnits.getState().units);
        cachedMap = j.map;
        cachedTrack = track;
        cachedTerrain=real;
        cachedWorld=routeWorld;
        cachedRavines = j.map.meta.imported?[]:computeRavines(track);
        cachedLakes = j.map.meta.imported?[]:computeLakes(j.map,track,cachedRavines);
        return j.map;
      }).catch(error=>{
        if(cachedName===wantKey && controller===owner)inflight=null;
        throw error;
      });
  }
  return inflight;
}

export function getMap(): MapData {
  if (!cachedMap) throw new Error("map not loaded — call loadMapOnce() first");
  return cachedMap;
}

export function getTrack(): TrackPath {
  if (!cachedTrack) throw new Error("track not built — call loadMapOnce() first");
  return cachedTrack;
}

export function getLakes(): Lake[] {
  return cachedLakes;
}

export function getRavines(): Ravine[] {
  return cachedRavines;
}

/**
 * Cheap helper for placement code: returns true if (x, z) sits inside any
 * lake's footprint. `slack` shrinks the lake radius so callers can choose
 * whether they want to allow placements right at the shoreline.
 */
export function isInLake(x: number, z: number, slack = 0): boolean {
  for (let i = 0; i < cachedLakes.length; i++) {
    const lake = cachedLakes[i];
    const dx = x - lake.x;
    const dz = z - lake.z;
    const r = lake.radius - slack;
    if (r > 0 && dx * dx + dz * dz < r * r) return true;
  }
  return false;
}

// Procedurally place ONE lake centred ON the road at a low-elevation track
// section. The road's ribbon stays at its curve Y, the terrain sampler dips
// the surrounding ground into a basin, and the water plane fills the basin
// just below the road — net effect: the road becomes a bridge crossing the
// lake, with water visible on both sides.
function computeLakes(map: MapData, track: TrackPath, ravines: readonly Ravine[]): Lake[] {
  if (track.length === 0) return [];
  // Arid dunes and ash fields should not inherit the alpine lake/pond layout.
  if(map.meta.biome==="desert" || ["desert","sunset_dunes","volcanic"].includes(map.meta.world??""))return [];

  const rand = mulberry32(((map.meta.seed | 0) || 1) ^ 0xa3f17b2);

  // Pick a lake location across the WHOLE track. We sample N points and pick
  // the LOWEST Y (so the basin doesn't perch on a slope or up at the peak).
  // Spawn-distance and start/finish proximity are soft penalties, not hard
  // filters — that way an aggressive map (climb begins before the 10% mark,
  // peak at +95m) still gets a lake at *its* lowest accessible point instead
  // of falling through to a default S that might sit on top of the climb.
  const tmp = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const perp = new THREE.Vector3();
  let bestS = 0;
  let bestScore = Infinity;
  const N = 128;
  for (let i = 0; i < N; i++) {
    const sFrac = i / N;
    const s = sFrac * track.length;
    track.positionAt(tmp, s);
    const distFromSpawn = Math.hypot(tmp.x, tmp.z);
    // Soft penalties (added to Y, lower-is-better):
    //  • near spawn — riders shouldn't spawn inside the basin (heavy penalty
    //    inside 200m, scaled penalty out to 350m).
    //  • near start/finish — avoid plopping it across the line.
    let penalty = 0;
    if (distFromSpawn < 200) penalty += 80;
    else if (distFromSpawn < 350) penalty += (350 - distFromSpawn) * 0.1;
    if (sFrac < 0.08 || sFrac > 0.92) penalty += 30;
    const score = tmp.y + penalty;
    if (score < bestScore) {
      bestScore = score;
      bestS = s;
    }
  }
  const lakeS = (bestS + rand() * 60 - 30 + track.length) % track.length;

  track.positionAt(tmp, lakeS);
  const roadY = tmp.y;
  const lakeX = tmp.x;
  const lakeZ = tmp.z;
  const distFromSpawn = Math.hypot(lakeX, lakeZ);
  // Big lake - 200-350m radius
  const desiredRadius = 200 + rand() * 150;
  const safeRadius = Math.max(150, distFromSpawn - 60);
  const radius = Math.min(desiredRadius, safeRadius);

  const lakes: Lake[] = [
    {
      x: lakeX,
      z: lakeZ,
      radius,
      // Water surface 3m below the road so the deck has visible clearance.
      waterY: roadY - 3,
      bedDepth: 8,
    },
  ];

  // Add 4-7 smaller ponds scattered around
  const pondCount = 4 + Math.floor(rand() * 4);
  for (let p = 0; p < pondCount; p++) {
    const pondS = rand() * track.length;
    track.positionAt(tmp, pondS);
    const px = tmp.x + (rand() - 0.5) * 600;
    const pz = tmp.z + (rand() - 0.5) * 600;
    const pondDistFromSpawn = Math.hypot(px, pz);
    if (pondDistFromSpawn < 200) continue;
    // Don't place too close to main lake
    const dToLake = Math.hypot(px - lakeX, pz - lakeZ);
    if (dToLake < radius * 1.2) continue;
    
    lakes.push({
      x: px,
      z: pz,
      radius: 50 + rand() * 80,
      waterY: tmp.y - 3 - rand() * 2,
      bedDepth: 5 + rand() * 3,
    });
  }

  // Add 1-2 elongated "river" lakes that follow terrain valleys
  const riverCount = 1 + Math.floor(rand() * 2);
  for (let r = 0; r < riverCount; r++) {
    const riverS = rand() * track.length;
    track.positionAt(tmp, riverS);
    track.tangentAt(tan, riverS);
    // Perpendicular to road
    perp.set(-tan.z, 0, tan.x).normalize();
    
    const rx = tmp.x + perp.x * (100 + rand() * 200);
    const rz = tmp.z + perp.z * (100 + rand() * 200);
    const riverDistFromSpawn = Math.hypot(rx, rz);
    if (riverDistFromSpawn < 300) continue;
    
    lakes.push({
      x: rx,
      z: rz,
      // Elongated shape via smaller radius but we treat it specially in terrain gen
      radius: 120 + rand() * 100,
      waterY: tmp.y - 2 - rand() * 2,
      bedDepth: 4 + rand() * 2,
    });
  }

  const accepted:Lake[]=[];
  for(const lake of lakes){
    if(accepted.some(other=>Math.hypot(other.x-lake.x,other.z-lake.z)<(other.radius+lake.radius)*LAKE_BASIN_REACH))continue;
    // Keep every crossing above the water, including a second low road arm
    // passing through a pond originally placed beside a higher section.
    for(const point of track.points)if(Math.hypot(point.x-lake.x,point.z-lake.z)<lake.radius+16)lake.waterY=Math.min(lake.waterY,point.y-2);
    accepted.push(lake);
  }
  return lakesTheRoadKeeps(track,accepted,ravines);
}

/** A crossing whose lowest point stands higher than this above the lake's water bridges a pit (m):
 *  Summit Road's switchback arms 44-105 m, Tour of the Peaks 194 m; the rest of the catalog's and
 *  260 custom loops' crossings 19 m and less. */
const LAKE_CROSSING_RISE=20;
/** How far a lake may lower the ground under the road and its verges off every bridge (m): the
 *  lakes kept on the catalog and 260 custom loops lower it .4 m at most. */
const LAKE_ROAD_SAG=.5;

// The road meets a lake on its bridge (planBridgeSpans: over the water and on until the verges
// leave the basin). Two kinds of lake can't be met that way and are left out: one the road crosses
// high above the water (a pond's water comes from the road point it was dropped beside: under a
// switchback's upper arm the bridge stands over a pit), and one whose basin it grazes without
// entering the water (no bridge there, and off every other bridge the ground under its asphalt and
// verges, as the chunks draw it, falls away to the shore). The others keep their places, so no lake
// the overlap check held back takes one.
function lakesTheRoadKeeps(track:TrackPath,lakes:Lake[],ravines:readonly Ravine[]):Lake[]{
  const {step}=bridgeStations(track),L=track.length,point=new THREE.Vector3(),tan=new THREE.Vector3();
  const overPit=(lake:Lake)=>lakeCrossings(track,lake).some(run=>{
    let lowest=Infinity;
    for(let s=run.start;s<=run.end;s+=2){track.positionAt(point,s%L);lowest=Math.min(lowest,point.y);}
    return lowest-lake.waterY>LAKE_CROSSING_RISE;
  });
  // The ground as the chunks draw it (worldConformedHeight on the TERRAIN_CELL grid), with given lakes.
  let index:PolylineIndex|null=null;const probe=makeNearestRoadPoint();
  const drawn=(with_:readonly Lake[])=>{
    const heights=new Map<number,number>();
    return (x:number,z:number)=>drawnHeight(x,z,(i,j)=>{
      const key=i*1e6+j;let y=heights.get(key);
      if(y===undefined){(index??=new PolylineIndex(track.terrainSupportPoints())).nearest(i*TERRAIN_CELL,j*TERRAIN_CELL,probe,ROAD_PROFILE.featherEnd);y=worldConformedHeight(i*TERRAIN_CELL,j*TERRAIN_CELL,probe.y,probe.y,Math.sqrt(probe.distanceSq),with_,ravines);heights.set(key,y);}
      return y;
    });
  };
  const without=drawn([]);
  const hangsRoad=(lake:Lake,spans:readonly BridgeSpan[])=>{
    const ground=drawn([lake]),onBridge=(s:number)=>spans.some(p=>(s>=p.start&&s<=p.end)||(track.closed&&s+L>=p.start&&s+L<=p.end));
    // (The road's triangles reach no further than its safe corridor.)
    return stationsNear(track,lake.x,lake.z,lake.radius*LAKE_BASIN_REACH+ROAD_PROFILE.safeCorridor).some(i=>{
      const s=i*step;if(onBridge(s))return false;
      track.positionAt(point,s);track.tangentAt(tan,s);const h=Math.hypot(tan.x,tan.z)||1,half=track.halfWidthAt(s);
      return [0,half,half+OWN_ROAD_VERGE].some(off=>[-1,1].some(side=>{const x=point.x+tan.z/h*off*side,z=point.z-tan.x/h*off*side;return without(x,z)-ground(x,z)>LAKE_ROAD_SAG;}));
    });
  };
  let kept=lakes.filter(lake=>!overPit(lake));
  // (A lake left out takes its bridge with it: what it carried is looked at again.)
  for(;;){
    const spans=planBridgeSpans(track,kept,ravines,[]),next=kept.filter(lake=>!hangsRoad(lake,spans));
    if(next.length===kept.length)return kept;
    kept=next;
  }
}

// Detect deep ravine crossings perpendicular to the road.
function computeRavines(track: TrackPath): Ravine[] {
  if (track.length === 0) return [];
  const rand = mulberry32(0xdeadbeef);
  const out: Ravine[] = [];
  const tmp = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const perp = new THREE.Vector3();

  // Sample every ~250m, force at least 1 ravine
  const step = 250;
  for (let s = step; s < track.length - step; s += step) {
    track.positionAt(tmp, s);
    track.tangentAt(tan, s);
    // Perpendicular to road in XZ
    perp.set(-tan.z, 0, tan.x).normalize();

    const roadY = tmp.y;

    // Deep ravine - terrain drops 40-70m below road
    out.push({
      x: tmp.x,
      y: roadY,
      z: tmp.z,
      nx: perp.x,
      nz: perp.z,
      halfWidth: 50 + rand() * 40,
      depth: 40 + rand() * 30,
    });

    if (out.length >= 3) break;
  }
  return out;
}

function mulberry32(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
