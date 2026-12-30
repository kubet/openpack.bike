// Compatibility entry point; GPX and FIT now share the validated route pipeline.
import { parseGpxRoute,routeFromPoints } from "./routeImport";

export interface GpxPoint {lat:number;lon:number;ele?:number;time?:number}
export function parseGpx(text:string):GpxPoint[]{return parseGpxRoute(text).points;}
export function gpxToMapData(name:string,text:string){
  const parsed=parseGpxRoute(text);
  return routeFromPoints(name,parsed.points,"gpx",parsed.warnings).map;
}
