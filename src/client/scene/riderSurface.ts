import type {TrackPath} from "../track";
import {getMap,getRouteWorld} from "../mapClient";
import {ROAD_SURFACE_LIFT} from "@shared/roadProfile";
import {networkStretches,inStretches} from "./rideCrossSection";
import {drawnTerrain} from "./terrainSurface";
import {SURFACE_JOIN_OVERLAP} from "../world/surfaceJoins";

const ownership=new WeakMap<TrackPath,ReturnType<typeof networkStretches>>();
/** Use the same surface owner as Road.tsx: terrain paint, or a ribbon/deck/bore.
 * Sampling the source spline leaves the rider above the depressed terrain bed. */
export function ridingHeight(track:TrackPath,s:number,x:number,z:number,profileY:number):number{
  return streetHeight(track,s,x,z,profileY)??profileY+ROAD_SURFACE_LIFT;
}
/** ridingHeight's surface, but undefined where the network's drawn terrain carries the road and
 *  has not streamed in yet (what is laid on the street waits for it). */
export function streetHeight(track:TrackPath,s:number,x:number,z:number,profileY:number):number|undefined{
  let spans=ownership.get(track);if(!spans){spans=networkStretches(track,getRouteWorld(),getMap().meta.realWorld?.structures.tunnels);ownership.set(track,spans);}
  const station=track.closed?((s%track.length)+track.length)%track.length:s;
  if(inStretches(spans,station)){const height=drawnTerrain.height(x,z);return height===undefined?undefined:height+.002;}
  // A curved approach can meet the tangent terrain plane just inside the
  // overlap. Ride the visible top there, while bridge cores and bores keep
  // their own floor even when terrain lies above/below the structure.
  if(spans.some(p=>Math.min(Math.abs(station-p.start),Math.abs(station-p.end))<SURFACE_JOIN_OVERLAP)){
    const height=drawnTerrain.height(x,z);if(height!==undefined&&Math.abs(height-profileY)<.5)return Math.max(profileY+ROAD_SURFACE_LIFT,height+.002);
  }
  return profileY+ROAD_SURFACE_LIFT;
}
