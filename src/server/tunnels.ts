// Add omitted underground roads from the same cached tiles, without re-matching the ride.
import type {MapData} from "@shared/mapFormat";
import {TUNNELS_VERSION,validateRouteWorld} from "@shared/routeWorld";

/** Whether a real-world route still needs its tunnels added (one prepared before them). */
export const tunnelsDue=(map:MapData)=>!!map.meta.realWorld&&!!map.meta.geoReference&&map.meta.realWorld.tunnels!==TUNNELS_VERSION;
export async function withTunnels(map:MapData):Promise<MapData>{
  const real=map.meta.realWorld,reference=map.meta.geoReference;
  if(!real||!reference||!tunnelsDue(map))return map;
  try{
    const {worldStore}=await import("./worldStore");
    let world=validateRouteWorld(JSON.parse(new TextDecoder().decode(Bun.gunzipSync(await worldStore.read(real.hash)))));
    if(!world.tunnels){
      const {planWorldTiles,collectFeatures,assembleWorld}=await import("./routeWorldBuilder");
      const {OsmTileService}=await import("./osmTiles");
      const cached=new OsmTileService({fetch:()=>Promise.reject(new Error("cached tiles only"))}),signal=AbortSignal.timeout(20000);
      const tiles=await Promise.all(planWorldTiles(map.controlPoints,reference).map(t=>cached.tile(t.x,t.y,signal)));
      const features=collectFeatures(tiles,reference,world.bounds);
      world={...world,tunnels:assembleWorld(features,{route:map.controlPoints,area:world.bounds}).tunnels};
    }
    const saved=await worldStore.save(world);
    return {...map,meta:{...map.meta,realWorld:{...real,...saved,tunnels:TUNNELS_VERSION}}};
  }catch(error){console.warn(`[route] tunnels unavailable for ${map.meta.routeId}: ${(error as Error).message}`);return map;}
}
