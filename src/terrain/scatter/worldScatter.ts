import type { ChunkData } from "../types";
import { PolylineIndex, makeNearestRoadPoint } from "../../shared/PolylineIndex";
import { ACCENT_REACH, canopySpecies, type Variant } from "./species";
import type { SceneryZone } from "../../shared/mapFormat";

export type WorldAssetKind = "pine" | "broadleaf" | "cactus" | "deadTree" | "granite" | "sandstone" | "basalt" | "bush" | "dryBush" | "grass" | "reeds" | "lamp" | "streetTree" | "poplar" | "boulder" | "slab" | "tuft"
  // Accent trees in parks and gardens (`client/scene/vegetationAssets.ts`, `species.ts`).
  | "autumnTree" | "blossomTree"
  // Town street furniture (`client/world/streetFurniture.ts`), near only.
  | "lampCurved" | "lantern" | "signal" | "sign" | "directionSign" | "bench" | "benchBlock" | "bin" | "bollard" | "post" | "bikeRack" | "planter" | "planterTree" | "stoneCube" | "railing";
/** Kinds drawn in variants: one instanced draw holds several models (the lamp: the square arm lamp
 *  and the village pole; `sign`: the traffic signs), each instance showing the one its tint names
 *  (`variantTint`), so a new sign or lamp style costs no draw call (`client/scene/worldAssets.ts`). */
export const ASSET_VARIANTS = {
  lamp: ["square", "bandera"],
  sign: ["crossing", "stop", "yield", "priority", "cycle", "speed50", "speed80", "place"],
  // A street tree in the paving stands in a square soil pit; on a grass verge it has none.
  streetTree: ["paved", "verge"],
} as const satisfies Partial<Record<WorldAssetKind, readonly string[]>>;
/** A variant's index is the integer part of its tint over VARIANT_STEP; the rest is the tint. */
export const VARIANT_STEP = 4;
export const variantTint = (variant: number, tint = 1) => variant * VARIANT_STEP + tint;
export type WorldRegion = "meadow" | "woodland" | "conifer" | "scree" | "snowline" | "scrub" | "dunes" | "shore" | "basalt";
export interface ScatterWater { x: number; z: number; radius: number; waterY: number }
export interface WorldScatterPlan {
  /** Packed x,y,z,yaw,sx,sy,sz,tint records. Heights use the actual terrain triangles. */
  batches: Partial<Record<WorldAssetKind, Float32Array>>;
  regions: Partial<Record<WorldRegion, number>>;
  instances: number;
}
export const SCATTER_STRIDE = 8;

function hash(x: number, z: number, seed: number): number {
  let h = Math.imul(x|0,374761393)^Math.imul(z|0,668265263)^(seed|0);
  h = Math.imul(h^(h>>>13),1274126177); return ((h^(h>>>16))>>>0)/4294967296;
}
function field(x: number,z: number,seed: number): number {
  const a = Math.floor(x), b = Math.floor(z); let u = x-a, v = z-b;
  u=u*u*(3-2*u);v=v*v*(3-2*v);
  return (hash(a,b,seed)*(1-u)+hash(a+1,b,seed)*u)*(1-v)+(hash(a,b+1,seed)*(1-u)+hash(a+1,b+1,seed)*u)*v;
}

/** Triangle-accurate surface height; bilinear interpolation can float props on warped cells. */
export function scatterSurface(data: ChunkData, x: number, z: number): { y: number; ny: number; moisture: number } {
  const r=data.resolution,n=r+1;
  const gx=Math.max(0,Math.min(r-1e-7,(x-data.cx*data.size)/data.size*r));
  const gz=Math.max(0,Math.min(r-1e-7,(z-data.cz*data.size)/data.size*r));
  const ix=Math.floor(gx),iz=Math.floor(gz),fx=gx-ix,fz=gz-iz;
  const a=iz*n+ix,b=a+1,c=a+n,d=c+1;
  const h=(i:number)=>data.positions[i*3+1];
  const y=fx+fz<=1?h(a)+(h(b)-h(a))*fx+(h(c)-h(a))*fz:h(d)+(h(c)-h(d))*(1-fx)+(h(b)-h(d))*(1-fz);
  const ny=data.normals[a*3+1]*(1-fx)*(1-fz)+data.normals[b*3+1]*fx*(1-fz)+data.normals[c*3+1]*(1-fx)*fz+data.normals[d*3+1]*fx*fz;
  return { y,ny,moisture:data.moisture[a]??.5 };
}

/** `woodlandBias` tips the woods-or-meadow choice (a scenery zone's: forest up, open down). */
export function regionAt(world: string, x: number, z: number, height: number, ny: number, moisture: number, shore: number, seed: number, woodlandBias = 0): WorldRegion {
  if (shore<24) return "shore";
  if (world==="volcanic") return "basalt";
  if (world==="desert" || world==="sunset_dunes") return ny<.7?"scree":world==="sunset_dunes"?"dunes":"scrub";
  if (height>165) return "snowline";
  if (ny<.62 || height>115) return "scree";
  const woodland=field(x/260,z/260,seed^0x732a)*.7+moisture*.3+woodlandBias;
  if (woodland>.57) return world==="fjord" || height>55?"conifer":"woodland";
  return "meadow";
}

/** A scenery zone's lean (`SceneryZone`): woods or meadow, and how much more (or less) of the trees
 *  and boulders. The desert reads forest as cactus scrub and open as dunes. */
const ZONES: Record<SceneryZone, { woodland: number; trees: number; rocks: number }> = {
  forest: { woodland: .3, trees: 1.6, rocks: 1 },
  open: { woodland: -.35, trees: .35, rocks: .8 },
  rocky: { woodland: -.2, trees: .6, rocks: 2.1 },
};

/** `climate` gives the height that picks vegetation zones at a point (defaults to the ground height
 *  above `heightOffset`); scenery fitted to a road passes its height above the road, as its colours do.
 *  `zoneAt` gives a route's scenery zone at a point (`pick`: a random 0-1 for the blend where zones
 *  meet), or null; without it the scatter is as it always was. */
export function generateWorldScatter(data: ChunkData, road: PolylineIndex, lakes: readonly ScatterWater[], world: string, seed: number, heightOffset: number, elevationDatum?:number, climate?:(x:number,z:number,y:number)=>number, zoneAt?:(x:number,z:number,pick:number)=>SceneryZone|null): WorldScatterPlan {
  const buckets: Partial<Record<WorldAssetKind, number[]>> = {}, regions: WorldScatterPlan["regions"] = {};
  const nearest=makeNearestRoadPoint();let instances=0;
  const minX=data.cx*data.size,minZ=data.cz*data.size,maxX=minX+data.size,maxZ=minZ+data.size;
  const push=(kind:WorldAssetKind,x:number,y:number,z:number,yaw:number,sx:number,sy:number,sz:number,tint:number)=>{
    (buckets[kind]??=[]).push(x,y,z,yaw,sx,sy,sz,tint);instances++;
  };
  // Global jittered cells produce stable placements at chunk boundaries and across LODs.
  for (const layer of [{cell:26,salt:0x179,kind:"canopy"},{cell:20,salt:0x883,kind:"ground"},{cell:14,salt:0x481,kind:"grass"}] as const) {
    for(let iz=Math.floor(minZ/layer.cell);iz<=Math.floor(maxZ/layer.cell);iz++) for(let ix=Math.floor(minX/layer.cell);ix<=Math.floor(maxX/layer.cell);ix++) {
      const random=(offset:number)=>hash(ix,iz,seed^layer.salt^Math.imul(offset,0x9e3779b1));
      const x=(ix+.15+random(1)*.7)*layer.cell,z=(iz+.15+random(2)*.7)*layer.cell;
      if(x<minX || x>=maxX || z<minZ || z>=maxZ)continue;
      const sample=scatterSurface(data,x,z);
      let shore=Infinity,underwater=false;
      for(const lake of lakes) {
        const edge=Math.hypot(x-lake.x,z-lake.z)-lake.radius;shore=Math.min(shore,Math.abs(edge));
        if(edge<0 && sample.y<lake.waterY+.15){underwater=true;break;}
      }
      if(underwater)continue;
      const clearance=layer.kind==="canopy"?15:layer.kind==="grass"?8:11;
      if(road.nearest(x,z,nearest,clearance).distanceSq<clearance*clearance)continue;
       const climateHeight=climate?climate(x,z,sample.y):elevationDatum===undefined?sample.y-heightOffset:Math.max(0,(sample.y+elevationDatum-1200)*.1);
       const zone=zoneAt?zoneAt(x,z,random(9)):null,lean=zone?ZONES[zone]:null,dry=world==="desert" || world==="sunset_dunes";
       let region=regionAt(world,x,z,climateHeight,sample.ny,sample.moisture,shore,seed,lean?.woodland??0);
       // A zone's own ground: boulder fields (gentler slopes count as scree), cactus scrub, open dunes.
       if(zone==="rocky" && sample.ny<.8 && region!=="shore" && region!=="snowline")region=dry?"scree":region==="basalt"?region:"scree";
       else if(dry && zone==="forest" && region==="dunes")region="scrub";
       else if(dry && zone==="open" && region==="scrub")region="dunes";
      let kind:WorldAssetKind|null=null,scale=1,chance=0;
      if(layer.kind==="canopy") {
        if(sample.ny<.68)continue;
        if(region==="woodland"){kind=random(3)<.72?"broadleaf":"pine";chance=.40;}
        else if(region==="conifer"){kind="pine";chance=.42;}
        else if(region==="meadow"){kind=random(3)<.6?"broadleaf":"pine";chance=.09;}
        else if(region==="scrub" || region==="dunes"){kind="cactus";chance=region==="scrub"?.12:.035;}
        else if(region==="shore" && world!=="desert" && world!=="sunset_dunes"){kind="broadleaf";chance=.10;}
        else if(region==="basalt"){kind="deadTree";chance=.035;}
        scale=.9+random(4)*.85;
      } else if(layer.kind==="ground") {
        if(sample.ny<.45)continue;
        const rocky=region==="scree" || region==="snowline" || region==="basalt";
        if(region==="basalt"){kind="basalt";chance=.26;scale=.8+random(4)*1.8;}
        else if(region==="scrub" || region==="dunes"){kind=random(3)<.5?"sandstone":"dryBush";chance=.18;scale=.6+random(4)*1.3;}
        else {kind=rocky || random(3)<.30?"granite":"bush";chance=rocky?.27:.24;scale=.65+random(4)*1.25;}
      } else {
        if(sample.ny<.82 || region==="scree" || region==="snowline" || region==="basalt" || region==="dunes" || region==="scrub")continue;
        kind=region==="shore"?"reeds":"grass";
        chance=region==="woodland" || region==="conifer"?.16:.40;scale=.7+random(4)*.65;
      }
      if(lean && kind){
        if(layer.kind==="canopy")chance*=lean.trees;
        else if(layer.kind==="ground" && (kind==="granite" || kind==="sandstone" || kind==="basalt")){chance*=lean.rocks;if(zone==="rocky")scale*=1.3;}
      }
      if(!kind || random(0)>chance)continue;
      regions[region]=(regions[region]??0)+1;
       const embed=.035+(1-Math.min(1,sample.ny))*scale*(layer.kind==="canopy"?.45:.9);
       push(kind,x,sample.y-embed,z,random(5)*Math.PI*2,scale,scale*(.9+random(6)*.2),scale,.86+random(7)*.24);
    }
  }
  if(zoneAt)zoneBand(data,road,lakes,world,seed,zoneAt,push,regions);
  return { batches:Object.fromEntries(Object.entries(buckets).map(([kind,values])=>[kind,new Float32Array(values)])),regions,instances };
}

/** The road's own band through a zone (within ZONE_BAND m): a forest stands close on both sides
 *  (from FOREST_EDGE m off the road's centre), a rocky stretch is strewn with boulders; open
 *  stretches add nothing. The scatter above is sparse by design (a tree every ~1,700 m²), which
 *  read as meadow in a forest zone. */
const ZONE_BAND = 140, FOREST_EDGE = 11, BOULDER_EDGE = 9;
function zoneBand(data: ChunkData, road: PolylineIndex, lakes: readonly ScatterWater[], world: string, seed: number, zoneAt: (x: number, z: number, pick: number) => SceneryZone | null,
  push: (kind: WorldAssetKind, x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number, tint: number) => void, regions: WorldScatterPlan["regions"]) {
  const nearest = makeNearestRoadPoint(), cell = 11, dry = world === "desert" || world === "sunset_dunes";
  const minX = data.cx * data.size, minZ = data.cz * data.size, maxX = minX + data.size, maxZ = minZ + data.size;
  for (let iz = Math.floor(minZ / cell); iz <= Math.floor(maxZ / cell); iz++) for (let ix = Math.floor(minX / cell); ix <= Math.floor(maxX / cell); ix++) {
    const random = (offset: number) => hash(ix, iz, seed ^ 0x6d1 ^ Math.imul(offset, 0x9e3779b1));
    const x = (ix + .1 + random(1) * .8) * cell, z = (iz + .1 + random(2) * .8) * cell;
    if (x < minX || x >= maxX || z < minZ || z >= maxZ) continue;
    const d = Math.sqrt(road.nearest(x, z, nearest, ZONE_BAND).distanceSq);
    if (!(d < ZONE_BAND)) continue;
    const zone = zoneAt(x, z, random(9));
    if (zone !== "forest" && zone !== "rocky") continue;
    const sample = scatterSurface(data, x, z);
    if (sample.ny < (zone === "forest" ? .7 : .5) || lakes.some(l => Math.hypot(x - l.x, z - l.z) < l.radius + 6)) continue;
    // Thickest by the road, thinning out across the band.
    const near = 1 - Math.max(0, d - 30) / (ZONE_BAND - 30);
    let kind: WorldAssetKind, chance: number, scale: number;
    if (zone === "forest") {
      if (d < FOREST_EDGE) continue;
      // The volcano's forest is a stand of dead trees.
      kind = dry ? "cactus" : world === "volcanic" ? "deadTree" : world === "fjord" || world === "alpine" || random(3) < .55 ? "pine" : "broadleaf";
      chance = (dry ? .22 : world === "volcanic" ? .14 : .5) * near; scale = .85 + random(4) * .9;
    } else {
      if (d < BOULDER_EDGE) continue;
      kind = dry ? "sandstone" : world === "volcanic" ? "basalt" : "granite";
      chance = .2 * near; scale = .7 + random(4) * 1.6;
    }
    if (random(0) > chance) continue;
    regions[zone === "forest" ? "conifer" : "scree"] = (regions[zone === "forest" ? "conifer" : "scree"] ?? 0) + 1;
    const embed = .035 + (1 - Math.min(1, sample.ny)) * scale * (zone === "forest" ? .45 : .9);
    push(kind, x, sample.y - embed, z, random(5) * Math.PI * 2, scale, scale * (.9 + random(6) * .2), scale, .86 + random(7) * .24);
  }
}

// Land-cover classes shared with the real-world field (see @shared/routeWorld AreaKind).
const COVER = { None: 0, Farmland: 1, Grass: 2, Park: 3, Forest: 4, Scrub: 5, Wetland: 6, Sand: 7, Rock: 8, Residential: 9, Commercial: 10, Industrial: 11, Cemetery: 12, Sports: 13, Railway: 14, Orchard: 15, Vineyard: 16, Water: 17, Building: 18, Paved: 19 } as const;

/** Town weights for the scatter: `urban` 0–1 (town lawns are mown: no wild grass clumps) and
 *  `paved` 0–1 (city-block ground between buildings is paving: no bushes). */
export interface ScatterTown { urban: (x: number, z: number) => number; paved: (x: number, z: number) => number }
/** Vegetation driven by mapped land cover: forests are wooded, fields stay open,
 *  gardens get a few trees, nothing grows on roads, paths, sidewalks, water or buildings
 *  (`roadEdge` is the distance beyond all of them). Species by cover: `species.ts`. */
export function generateRealWorldScatter(data: ChunkData, classes: Uint8Array, size: number, road: PolylineIndex, roadEdge: (x: number, z: number, reach: number) => number, seed: number, elevationDatum = 0, town?: ScatterTown): WorldScatterPlan {
  const buckets: Partial<Record<WorldAssetKind, number[]>> = {}, regions: WorldScatterPlan["regions"] = {};
  const nearest = makeNearestRoadPoint(); let instances = 0;
  const N = Math.round(Math.sqrt(classes.length)), cell = data.size / N;
  const minX = data.cx * data.size, minZ = data.cz * data.size, maxX = minX + data.size, maxZ = minZ + data.size;
  const classAt = (x: number, z: number) => { const i = Math.max(0, Math.min(N - 1, Math.floor((x - minX) / cell))), j = Math.max(0, Math.min(N - 1, Math.floor((z - minZ) / cell))); return classes[j * N + i]; };
  const clearOfBuildings = (x: number, z: number, r: number) => { for (const [dx, dz] of [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]]) if (classAt(x + dx, z + dz) === COVER.Building) return false; return true; };
  const push = (kind: WorldAssetKind, x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number, tint: number) => { (buckets[kind] ??= []).push(x, y, z, yaw, sx, sy, sz, tint); instances++; };
  void size;
  for (const layer of [{ cell: 14, salt: 0x5a1, kind: "canopy" }, { cell: 10, salt: 0x3c7, kind: "ground" }, { cell: 6.5, salt: 0x2f9, kind: "grass" }] as const) {
    for (let iz = Math.floor(minZ / layer.cell); iz <= Math.floor(maxZ / layer.cell); iz++) for (let ix = Math.floor(minX / layer.cell); ix <= Math.floor(maxX / layer.cell); ix++) {
      const random = (offset: number) => hash(ix, iz, seed ^ layer.salt ^ Math.imul(offset, 0x9e3779b1));
      let x = (ix + .15 + random(1) * .7) * layer.cell, z = (iz + .15 + random(2) * .7) * layer.cell;
      if (x < minX || x >= maxX || z < minZ || z >= maxZ) continue;
      const cover = classAt(x, z);
      let kind: WorldAssetKind | null = null, chance = 0, scale = 1, clearance = 1.5, variant: Variant | undefined;
      if (layer.kind === "canopy") {
        clearance = 3.2;
        // Orchard rows on a regular grid.
        if (cover === COVER.Orchard) { x = ix * layer.cell + layer.cell / 2; z = iz * layer.cell + layer.cell / 2; }
        const tree = canopySpecies(cover, x, z, seed, random, () => road.nearest(x, z, nearest, ACCENT_REACH).distanceSq < ACCENT_REACH * ACCENT_REACH);
        if (tree) { kind = tree.kind; chance = tree.chance; scale = tree.scale; variant = tree.variant; }
        if (kind && elevationDatum + (data.stats.maxHeight + data.stats.minHeight) / 2 > 900 && kind === "broadleaf" && random(8) < .6) { kind = "pine"; variant = undefined; }
      } else if (layer.kind === "ground") {
        clearance = 1.6;
        // City-block ground between buildings is paving and courtyards: no bushes there.
        if (town && town.paved(x, z) > .35) continue;
        if (cover === COVER.Forest) { chance = .22; kind = "bush"; scale = .8 + random(4) * .8; }
        else if (cover === COVER.Scrub) { chance = .55; kind = "bush"; scale = .7 + random(4) * .9; }
        else if (cover === COVER.Residential) { chance = .16; kind = "bush"; scale = .6 + random(4) * .5; }
        else if (cover === COVER.Park) { chance = .08; kind = "bush"; scale = .6 + random(4) * .5; }
        else if (cover === COVER.Vineyard) {
          // Vine rows: short bushes along a fixed direction.
          x = ix * layer.cell + layer.cell / 2; z = iz * layer.cell + ((ix % 2) ? .25 : .75) * layer.cell;
          chance = .95; kind = "bush"; scale = .42 + random(4) * .08;
        }
        else if (cover === COVER.Rock) { chance = .2; kind = "granite"; scale = .6 + random(4) * 1.1; }
        else if (cover === COVER.None || cover === COVER.Grass) { chance = .045; kind = "bush"; scale = .6 + random(4) * .6; }
        else if (cover === COVER.Wetland) { chance = .5; kind = "reeds"; scale = .8 + random(4) * .5; }
      } else {
        clearance = .8;
        // Town lawns and verges are mown: grass clumps there only by rule (`vegetation.ts`).
        if (town && town.urban(x, z) > .5 && cover !== COVER.Wetland) continue;
        if (cover === COVER.None || cover === COVER.Grass || cover === COVER.Park) { chance = .22; kind = "grass"; scale = .75 + random(4) * .6; }
        else if (cover === COVER.Wetland) { chance = .45; kind = "reeds"; scale = .7 + random(4) * .5; }
        else if (cover === COVER.Forest) { chance = .08; kind = "grass"; scale = .7 + random(4) * .4; }
      }
      if (!kind || random(0) > chance) continue;
      if (x < minX || x >= maxX || z < minZ || z >= maxZ) continue;
      if (classAt(x, z) === COVER.Water || classAt(x, z) === COVER.Building) continue;
      if ((layer.kind === "canopy" && !clearOfBuildings(x, z, 3.5)) || (layer.kind !== "canopy" && !clearOfBuildings(x, z, 1.2))) continue;
      const rideClear = layer.kind === "canopy" ? 9 : layer.kind === "ground" ? 7.5 : 6.4;
      if (road.nearest(x, z, nearest, rideClear).distanceSq < rideClear * rideClear) continue;
      if (roadEdge(x, z, clearance + 4) < clearance) continue;
      const sample = scatterSurface(data, x, z);
      if (sample.ny < (layer.kind === "canopy" ? .6 : .5)) continue;
      const region: WorldRegion = cover === COVER.Forest ? "woodland" : cover === COVER.Wetland ? "shore" : cover === COVER.Rock ? "scree" : "meadow";
      regions[region] = (regions[region] ?? 0) + 1;
      const embed = .035 + (1 - Math.min(1, sample.ny)) * scale * (layer.kind === "canopy" ? .45 : .9);
      const w = variant?.w ?? 1, h = variant?.h ?? 1;
      push(kind, x, sample.y - embed, z, random(5) * Math.PI * 2, scale * w, scale * h * (.9 + random(6) * .2), scale * w, (.84 + random(7) * .26) * (variant?.tone ?? 1));
    }
  }
  return { batches: Object.fromEntries(Object.entries(buckets).map(([kind, values]) => [kind, new Float32Array(values)])), regions, instances };
}
