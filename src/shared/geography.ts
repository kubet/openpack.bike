/** Route-local equirectangular coordinates retain an invertible geographic origin. */
export interface GeoReference {latitude:number;longitude:number;projectionLatitude:number;elevationOrigin:number}
export const METRES_PER_DEGREE=111320;
export const wrapLongitude=(longitude:number)=>((longitude+180)%360+360)%360-180;
/** A longitude past ±180° (a route across the date line) brought back; any other exactly as it is. */
export const inLongitudeRange=(longitude:number)=>longitude>180||longitude< -180?wrapLongitude(longitude):longitude;
export function worldToGeo(x:number,z:number,reference:GeoReference){
  return {latitude:reference.latitude-z/METRES_PER_DEGREE,longitude:reference.longitude+x/(METRES_PER_DEGREE*Math.cos(reference.projectionLatitude*Math.PI/180))};
}
export function validateGeoReference(value:unknown):GeoReference|undefined {
  if(value==null)return undefined;
  const r=value as GeoReference;
  if(![r.latitude,r.longitude,r.projectionLatitude,r.elevationOrigin].every(v=>typeof v==="number"&&Number.isFinite(v)) || Math.abs(r.latitude)>90 || Math.abs(r.projectionLatitude)>90 || Math.abs(r.longitude)>180 || Math.abs(r.elevationOrigin)>12000)throw new Error("Invalid geographic route reference.");
  return {latitude:r.latitude,longitude:r.longitude,projectionLatitude:r.projectionLatitude,elevationOrigin:r.elevationOrigin};
}
