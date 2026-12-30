// Worker-safe terrain post-processing.
//
// Moved out of ChunkedTerrain.tsx so it can be imported by the terrain
// Web Worker without dragging in three.js / React / DOM dependencies.
// These functions take plain typed-array data and JS objects only.
//
// Both functions mutate `data` in place — that's by design: the chunk
// owner allocates the buffer once and the pipeline rewrites Y values and
// normals to match the in-world (track-conformed) shape.

import { erodedIqFbmD } from "../terrain/noise/fbmD";
import type { ChunkData } from "../terrain/types";
import { PolylineIndex, makeNearestRoadPoint } from "@shared/PolylineIndex";
import { ROAD_PROFILE, roadConformedHeight } from "@shared/roadProfile";

export interface PipelineRoadPoint {
  x: number;
  y: number;
  z: number;
}

export interface PipelineLake {
  x: number;
  z: number;
  radius: number;
  waterY: number;
  bedDepth: number;
}

export interface PipelineRavine {
  x: number;
  z: number;
  nx: number;
  nz: number;
  halfWidth: number;
  y: number;
  depth: number;
}

/** A deck's end between two terrain support points, carried by the support point past it: its
 *  bridge weight is this tiny negative number, `f` the end's place from the last point on the
 *  deck toward it (0..1). Its magnitude stays far below any deck weight, so everything that
 *  weighs the ground by it reads it as none. */
export const deckEndWeight = (f: number) => -DECK_END * (1 + Math.max(0, Math.min(1, f)));
/** Where on a support segment a deck ends (from its point on the deck), from `deckEndWeight`;
 *  NaN when the weight marks no end. */
export const deckEndAt = (w: number) => w < 0 ? -w / DECK_END - 1 : NaN;
const DECK_END = 1e-4;

/** Exact mapped openings, shared by the live client and offline chunk checks.
 * Approach slabs overlap the terrain seam by a full grid cell. */
export function bridgeTerrainWeights(stations:readonly number[],spans:readonly {start:number;end:number}[]):Float32Array|null{
  if(!spans.length)return null;
  const weights=Float32Array.from(stations,s=>spans.some(d=>s>=d.start&&s<=d.end)?1:0);
  for(const d of spans)for(const [end,dir]of [[d.start,-1],[d.end,1]] as const){
    let k=stations.findIndex(s=>s>end);if(dir<0)k=k<0?stations.length-1:k-1;
    const inside=k-dir;
    if(k<0||k>=stations.length||inside<0||inside>=stations.length||weights[k]>0||weights[inside]<=0)continue;
    weights[k]=deckEndWeight(Math.abs(end-stations[inside])/(Math.abs(stations[k]-stations[inside])||1));
  }
  return weights;
}

export function smoothstep01(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

/** A lake's basin reaches this many radii from its centre. */
export const LAKE_BASIN_REACH=1.18;
/** The streamed terrain's grid (m): ChunkedTerrain's 512 m chunks of 64 cells. */
export const TERRAIN_CELL=8;
/** The ground the chunk mesh draws at (x, z) from its vertex heights `at(i, j)` (at i, j cells):
 *  each cell is two triangles split from (i+1, j) to (i, j+1), as TerrainGen indexes them. */
export function drawnHeight(x:number,z:number,at:(i:number,j:number)=>number):number{
  const gx=x/TERRAIN_CELL,gz=z/TERRAIN_CELL,i=Math.floor(gx),j=Math.floor(gz),u=gx-i,w=gz-j;
  return u+w<=1?at(i,j)+(at(i+1,j)-at(i,j))*u+(at(i,j+1)-at(i,j))*w:at(i+1,j+1)+(at(i,j+1)-at(i+1,j+1))*(1-u)+(at(i+1,j)-at(i+1,j+1))*(1-w);
}

export function worldConformedHeight(px:number,pz:number,naturalY:number,roadY:number,dist:number,lakes:readonly PipelineLake[],ravines:readonly PipelineRavine[]):number {
  let y=roadConformedHeight(naturalY,roadY,dist);
  for(const lake of lakes){
    const d=Math.hypot(px-lake.x,pz-lake.z),end=lake.radius*LAKE_BASIN_REACH;
    if(d>=end)continue;
    const shore=smoothstep01((d-lake.radius*.78)/(end-lake.radius*.78));
    const noise=erodedIqFbmD(px+17.1,pz-33.4,52177,{frequency:.01,octaves:3,persistence:.45,lacunarity:2}).value;
    const bed=lake.waterY-lake.bedDepth+noise*1.2,basin=bed+(y-bed)*shore;
    // A graded road embankment supports the approach on the dry side of the shore.
    const support=smoothstep01((d-lake.radius+8)/16)*(1-smoothstep01((dist-7)/(ROAD_PROFILE.safeCorridor-7)));
    y=Math.min(y,basin+(y-basin)*support);
  }
  for(const r of ravines){
    const dx=px-r.x,dz=pz-r.z,across=Math.abs(dx*r.nx+dz*r.nz),along=Math.abs(-dx*r.nz+dz*r.nx);
    if(across>=r.halfWidth || along>=80)continue;
    const carve=(1-smoothstep01(across/r.halfWidth))*(1-smoothstep01((along-40)/40));
    y+=(Math.min(y,r.y-r.depth)-y)*carve;
  }
  return y;
}

/**
 * Lower & shape the chunk's heightfield so the road runs through a flat
 * bed, lakes carve a basin, and ravines cut a perpendicular gash.
 */
export function blendChunkToWorld(
  data: ChunkData,
  trackPoints: PipelineRoadPoint[],
  // heightOffset is currently unused inside the body but kept for parity
  // with the original signature — callers pass it through.
  _heightOffset: number,
  lakes: PipelineLake[],
  ravines: PipelineRavine[],
  roadIndex = new PolylineIndex(trackPoints)
): void {
  const positions = data.positions;
  const heights = data.heights;
  const n = positions.length / 3;
  const points = trackPoints;
  const np = points.length;
  if (np === 0) return;

  const nearest = makeNearestRoadPoint();

  let mn = Infinity;
  let mx = -Infinity;
  for (let i = 0; i < n; i++) {
    const px = positions[i * 3];
    const pz = positions[i * 3 + 2];

    roadIndex.nearest(px, pz, nearest, ROAD_PROFILE.featherEnd);
    const roadY = nearest.y;
    const dist = Math.sqrt(nearest.distanceSq);

    const y=worldConformedHeight(px,pz,heights[i],roadY,dist,lakes,ravines);

    positions[i * 3 + 1] = y;
    heights[i] = y;
    if (y < mn) mn = y;
    if (y > mx) mx = y;
  }

  data.stats.minHeight = mn;
  data.stats.maxHeight = mx;
}

/**
 * Recompute vertex normals after positions have been mutated.
 */
export function recomputeChunkNormals(data: ChunkData, heightAt?:(x:number,z:number)=>number): void {
  if(heightAt){
    const n=data.resolution+1,step=data.size/data.resolution;
    const sample=(x:number,z:number)=>x>=0&&x<n&&z>=0&&z<n?data.heights[z*n+x]:Math.fround(heightAt(data.cx*data.size+x*step,data.cz*data.size+z*step));
    for(let z=0;z<n;z++)for(let x=0;x<n;x++){
      const dx=(sample(x+1,z)-sample(x-1,z))/(2*step),dz=(sample(x,z+1)-sample(x,z-1))/(2*step),inverse=1/Math.hypot(dx,1,dz),i=(z*n+x)*3;
      data.normals[i]=-dx*inverse;data.normals[i+1]=inverse;data.normals[i+2]=-dz*inverse;
    }return;
  }
  const positions = data.positions;
  const normals = data.normals;
  const indices = data.indices;

  normals.fill(0);

  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i];
    const i1 = indices[i + 1];
    const i2 = indices[i + 2];

    const x0 = positions[i0 * 3];
    const y0 = positions[i0 * 3 + 1];
    const z0 = positions[i0 * 3 + 2];

    const x1 = positions[i1 * 3];
    const y1 = positions[i1 * 3 + 1];
    const z1 = positions[i1 * 3 + 2];

    const x2 = positions[i2 * 3];
    const y2 = positions[i2 * 3 + 1];
    const z2 = positions[i2 * 3 + 2];

    const ax = x1 - x0;
    const ay = y1 - y0;
    const az = z1 - z0;

    const bx = x2 - x0;
    const by = y2 - y0;
    const bz = z2 - z0;

    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;

    normals[i0 * 3] += nx;
    normals[i0 * 3 + 1] += ny;
    normals[i0 * 3 + 2] += nz;

    normals[i1 * 3] += nx;
    normals[i1 * 3 + 1] += ny;
    normals[i1 * 3 + 2] += nz;

    normals[i2 * 3] += nx;
    normals[i2 * 3 + 1] += ny;
    normals[i2 * 3 + 2] += nz;
  }

  const n = positions.length / 3;
  for (let i = 0; i < n; i++) {
    const nx = normals[i * 3];
    const ny = normals[i * 3 + 1];
    const nz = normals[i * 3 + 2];
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (len > 0) {
      const inv = 1 / len;
      normals[i * 3] *= inv;
      normals[i * 3 + 1] *= inv;
      normals[i * 3 + 2] *= inv;
    }
  }
}
