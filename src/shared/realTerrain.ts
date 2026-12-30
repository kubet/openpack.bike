import {worldToGeo,type GeoReference} from "./geography";
import type {TrackControlPoint} from "./mapFormat";

export const TERRAIN_TILE_SIZE=256;
export const MAX_TERRAIN_TILES=64;
export const TERRAIN_MARGIN=3072;
export interface TerrainTileId {x:number;y:number;hash:string}
export interface RealTerrainManifest {
  version:1;provider:"mapzen-terrarium";zoom:number;datum:number;metresPerPixel:number;
  tiles:TerrainTileId[];bounds:{minX:number;minZ:number;maxX:number;maxZ:number};
  /** "dtm1": prepared on the opened+blurred bare-ground model, "dtm2": on the same keeping its
   *  metres below level 13 (ElevationSampler.filtered; older routes: raw surface model). */
  ground?:"dtm1"|"dtm2";
  /** Prepared with the open sea at sea level (a road over it rides on the water, not the seabed the
   *  data has there); a route prepared again keeps the rule it was made with. */
  sea?:1;
  /** Coarse tiles far around the route, for the distant landscape only. */
  horizon?:{zoom:number;tiles:TerrainTileId[]};
}
export interface ElevationTile {x:number;y:number;heights:Float32Array}
export interface RealTerrainData {reference:GeoReference;manifest:RealTerrainManifest;tiles:ElevationTile[];horizon?:ElevationTile[]}
export type TerrainProgress={stage:"map"|"tiles"|"road";completed:number;total:number}|{stage:"match"|"world"};
export function mercatorPixel(latitude:number,longitude:number,zoom:number){
  if(!Number.isFinite(latitude)||!Number.isFinite(longitude)||Math.abs(latitude)>85.05112878)throw new Error("Real terrain is available between 85° south and 85° north.");
  const width=2**zoom*TERRAIN_TILE_SIZE;
  return {x:(longitude+180)/360*width-.5,y:(1-Math.asinh(Math.tan(latitude*Math.PI/180))/Math.PI)/2*width-.5};
}
export function tileKey(x:number,y:number,zoom:number){const n=2**zoom;return `${((x%n)+n)%n}/${y}`;}
/** A usable height: finite and within the planet's range (m). */
const valid=(v:number)=>Number.isFinite(v)&&v>=-12000&&v<=12000;

/** A complete rectangular buffer covers every streamed chunk plus derivative samples.
 *  Longer routes select a coarser source level rather than growing memory without limit. */
export function planTerrain(points:readonly TrackControlPoint[],reference:GeoReference){
  const bounds={minX:Infinity,minZ:Infinity,maxX:-Infinity,maxZ:-Infinity};
  for(const p of points){bounds.minX=Math.min(bounds.minX,p.x);bounds.maxX=Math.max(bounds.maxX,p.x);bounds.minZ=Math.min(bounds.minZ,p.z);bounds.maxZ=Math.max(bounds.maxZ,p.z);}
  bounds.minX-=TERRAIN_MARGIN;bounds.minZ-=TERRAIN_MARGIN;bounds.maxX+=TERRAIN_MARGIN;bounds.maxZ+=TERRAIN_MARGIN;
  const nw=worldToGeo(bounds.minX,bounds.minZ,reference),se=worldToGeo(bounds.maxX,bounds.maxZ,reference);
  for(let zoom=13;zoom>=6;zoom--){
    const a=mercatorPixel(nw.latitude,nw.longitude,zoom),b=mercatorPixel(se.latitude,se.longitude,zoom);
    const x0=Math.floor((a.x-1)/256),x1=Math.floor((b.x+1)/256),y0=Math.max(0,Math.floor((a.y-1)/256)),y1=Math.min(2**zoom-1,Math.floor((b.y+1)/256));
    const count=(x1-x0+1)*(y1-y0+1);if(count>MAX_TERRAIN_TILES)continue;
    const tiles:{x:number;y:number}[]=[];
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)tiles.push({x:((x%2**zoom)+2**zoom)%2**zoom,y});
    return {zoom,tiles,bounds,metresPerPixel:40075016.686*Math.cos(reference.projectionLatitude*Math.PI/180)/(2**zoom*256)};
  }
  throw new Error("This route covers too large an area for the real-terrain budget.");
}

export const MAX_HORIZON_TILES=16;
/** Distance around the route that the distant landscape covers. */
export const HORIZON_REACH=30000;

/** Coarse tiles covering the route plus HORIZON_REACH: hills and mountains on the horizon. */
export function planHorizon(points:readonly TrackControlPoint[],reference:GeoReference){
  const bounds={minX:Infinity,minZ:Infinity,maxX:-Infinity,maxZ:-Infinity};
  for(const p of points){bounds.minX=Math.min(bounds.minX,p.x);bounds.maxX=Math.max(bounds.maxX,p.x);bounds.minZ=Math.min(bounds.minZ,p.z);bounds.maxZ=Math.max(bounds.maxZ,p.z);}
  bounds.minX-=HORIZON_REACH;bounds.minZ-=HORIZON_REACH;bounds.maxX+=HORIZON_REACH;bounds.maxZ+=HORIZON_REACH;
  const nw=worldToGeo(bounds.minX,bounds.minZ,reference),se=worldToGeo(bounds.maxX,bounds.maxZ,reference);
  for(let zoom=10;zoom>=6;zoom--){
    const a=mercatorPixel(Math.min(85,nw.latitude),nw.longitude,zoom),b=mercatorPixel(Math.max(-85,se.latitude),se.longitude,zoom);
    const x0=Math.floor(a.x/256),x1=Math.floor((b.x+1)/256),y0=Math.max(0,Math.floor(a.y/256)),y1=Math.min(2**zoom-1,Math.floor((b.y+1)/256));
    if((x1-x0+1)*(y1-y0+1)>MAX_HORIZON_TILES)continue;
    const tiles:{x:number;y:number}[]=[];
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)tiles.push({x:((x%2**zoom)+2**zoom)%2**zoom,y});
    return {zoom,tiles,bounds};
  }
  return null;
}

export class ElevationSampler {
  private readonly tiles=new Map<string,Float32Array>();
  constructor(readonly reference:GeoReference,readonly zoom:number,tiles:readonly ElevationTile[]){
    for(const tile of tiles){if(tile.heights.length!==256*256)throw new Error("Invalid terrain tile size.");this.tiles.set(tileKey(tile.x,tile.y,zoom),tile.heights);}
  }
  /** The tile a pixel lies in. The last one is kept: a height reads four neighbouring pixels,
   *  nearly always of one tile, and a key string per read was most of a sample's cost. */
  private lastX=NaN;private lastY=NaN;private lastTile:Float32Array|undefined;
  private tileAt(tx:number,ty:number):Float32Array|undefined{
    if(tx!==this.lastX||ty!==this.lastY){this.lastTile=this.tiles.get(tileKey(tx,ty,this.zoom));this.lastX=tx;this.lastY=ty;}
    return this.lastTile;
  }
  pixel(x:number,y:number):number {
    const tx=Math.floor(x/256),ty=Math.floor(y/256),data=this.tileAt(tx,ty);
    if(!data)throw new Error("Terrain sample is outside the prepared route area.");
    const value=data[(y-ty*256)*256+(x-tx*256)];
    if(!Number.isFinite(value)||value< -12000||value>12000)throw new Error("Elevation data contains an invalid height.");
    return value;
  }
  /** Morphological opening (min then max over a square of `radius` pixels): removes raised
   *  objects narrower than the window — buildings, tree stands, bridge decks — from a
   *  surface model while keeping wider hills and every valley. */
  opened(radius=2):ElevationSampler{
    const w=radius*2+1,span=256+radius*2,line=new Float32Array(span),g=new Float32Array(span),h=new Float32Array(span);
    // van Herk / Gil-Werman running min/max: constant work per pixel for any radius.
    const filter=(maximum:boolean,out:Float32Array,offset:number,stride:number)=>{
      for(let i=0,k=0;i<span;i++,k++){if(k===w)k=0;const v=line[i];g[i]=k===0?v:maximum?(g[i-1]>v?g[i-1]:v):(g[i-1]<v?g[i-1]:v);}
      for(let i=span-1;i>=0;i--){const v=line[i];h[i]=i===span-1||(i+1)%w===0?v:maximum?(h[i+1]>v?h[i+1]:v):(h[i+1]<v?h[i+1]:v);}
      for(let i=0,r2=2*radius;i<256;i++){const a=h[i],b=g[i+r2];out[offset+i*stride]=maximum?(a>b?a:b):(a<b?a:b);}
    };
    const pass=(source:ElevationSampler,maximum:boolean)=>{
      const tiles:ElevationTile[]=[];
      for(const [key,data] of source.tiles){
        const [tx,ty]=key.split("/").map(Number),row=new Float32Array(256*256),out=new Float32Array(256*256);
        const n=2**this.zoom,left=source.tiles.get(tileKey(tx-1,ty,this.zoom)),right=source.tiles.get(tileKey((tx+1)%n,ty,this.zoom)),up=source.tiles.get(tileKey(tx,ty-1,this.zoom)),down=source.tiles.get(tileKey(tx,ty+1,this.zoom));
        for(let y=0;y<256;y++){
          const base=y*256;
          for(let i=0;i<span;i++){const x=i-radius;line[i]=x<0?(left?left[base+256+x]:data[base]):x>=256?(right?right[base+x-256]:data[base+255]):data[base+x];}
          filter(maximum,row,base,1);
        }
        // Across tile edges the vertical pass reads unfiltered neighbours (bounded, conservative).
        for(let x=0;x<256;x++){
          for(let i=0;i<span;i++){const y=i-radius;line[i]=y<0?(up?up[(256+y)*256+x]:row[x]):y>=256?(down?down[(y-256)*256+x]:row[255*256+x]):row[y*256+x];}
          filter(maximum,out,x,256);
        }
        tiles.push({x:tx,y:ty,heights:out});
      }
      return new ElevationSampler(this.reference,this.zoom,tiles);
    };
    return pass(pass(this,false),true);
  }
  /** An opening of `radius` pixels and `passes` blurs, as tuned at the finest level, 13. "dtm2" keeps
   *  their metres at a coarser level (a long route's: the same pixels there are hills; a 290 km route
   *  kept 11 % of its climbing), down to none under a pixel; "dtm1" keeps the pixels. */
  filtered(radius:number,passes:number,model:"dtm1"|"dtm2"):ElevationSampler{
    const scale=model==="dtm1"?1:2**(Math.min(13,this.zoom)-13),r=Math.floor(radius*scale);
    return (r>0?this.opened(r):this).blurred(Math.round(passes*scale*scale));
  }
  /** Bare-ground approximation shared by the road profile and the scenery. */
  ground(model:"dtm1"|"dtm2"="dtm2"):ElevationSampler{return this.filtered(2,2,model);}
  /** Binomial blur of the height grid. Surface models show building blocks and tree
   *  canopies as bumps; ground used for scenery should not. Hills keep their shape. */
  blurred(passes=1):ElevationSampler{
    let source:ElevationSampler=this;
    for(let pass=0;pass<passes;pass++){
      const tiles:ElevationTile[]=[];
      for(const [key,data] of source.tiles){
        const [tx,ty]=key.split("/").map(Number),out=new Float32Array(256*256),row=new Float32Array(256*256);
        // Beyond the tile: the neighbour's height, or where it is missing or invalid the nearest
        // height inside this tile (the route area's outer edge). Direct reads: a lookup that threw
        // there cost ~50 000 exceptions and ~900 000 string keys per blur of a 60-tile route.
        const left=source.tiles.get(tileKey(tx-1,ty,this.zoom)),right=source.tiles.get(tileKey(tx+1,ty,this.zoom)),up=source.tiles.get(tileKey(tx,ty-1,this.zoom)),down=source.tiles.get(tileKey(tx,ty+1,this.zoom));
        const across=(y:number,x:number)=>{const v=x<0?left?.[y*256+256+x]:x>255?right?.[y*256+x-256]:data[y*256+x];return v!==undefined&&valid(v)?v:data[y*256+(x<0?0:x>255?255:x)];};
        const along=(x:number,y:number)=>{const v=y<0?up?.[(256+y)*256+x]:down?.[(y-256)*256+x];return v!==undefined&&valid(v)?v:data[(y<0?0:255)*256+x];};
        for(let y=0;y<256;y++)for(let x=0;x<256;x++){
          const base=y*256+x;
          row[base]=(x>=2&&x<=253?data[base-2]+4*data[base-1]+6*data[base]+4*data[base+1]+data[base+2]:across(y,x-2)+4*across(y,x-1)+6*data[base]+4*across(y,x+1)+across(y,x+2))/16;
        }
        for(let y=0;y<256;y++)for(let x=0;x<256;x++){
          const base=y*256+x,at=(yy:number)=>yy>=0&&yy<=255?row[yy*256+x]:along(x,yy);
          out[base]=(y>=2&&y<=253?row[base-512]+4*row[base-256]+6*row[base]+4*row[base+256]+row[base+512]:at(y-2)+4*at(y-1)+6*row[base]+4*at(y+1)+at(y+2))/16;
        }
        tiles.push({x:tx,y:ty,heights:out});
      }
      source=new ElevationSampler(this.reference,this.zoom,tiles);
    }
    return source;
  }
  /** Height, or undefined outside the loaded tiles. */
  heightOrUndefined(x:number,z:number):number|undefined {
    const geo=worldToGeo(x,z,this.reference),p=mercatorPixel(geo.latitude,geo.longitude,this.zoom);
    const px=Math.floor(p.x),py=Math.floor(p.y),u=p.x-px,v=p.y-py;
    const a=this.sample(px,py),b=this.sample(px+1,py),c=this.sample(px,py+1),d=this.sample(px+1,py+1);
    return a===undefined||b===undefined||c===undefined||d===undefined?undefined:(a*(1-u)+b*u)*(1-v)+(c*(1-u)+d*u)*v;
  }
  private sample(x:number,y:number):number|undefined {
    const tx=Math.floor(x/256),ty=Math.floor(y/256),data=this.tileAt(tx,ty);
    const value=data?.[(y-ty*256)*256+(x-tx*256)];
    return value!==undefined&&Number.isFinite(value)&&value>=-12000&&value<=12000?value:undefined;
  }
  heightAt(x:number,z:number):number {
    const geo=worldToGeo(x,z,this.reference),p=mercatorPixel(geo.latitude,geo.longitude,this.zoom);
    const px=Math.floor(p.x),py=Math.floor(p.y),u=p.x-px,v=p.y-py;
    return (this.pixel(px,py)*(1-u)+this.pixel(px+1,py)*u)*(1-v)+(this.pixel(px,py+1)*(1-u)+this.pixel(px+1,py+1)*u)*v;
  }
}

/** Tiles travel as four byte planes (every height's first byte, then every second byte, …): the
 *  sign/exponent planes of smooth terrain are nearly constant, so a tile compresses ~40 % smaller,
 *  losslessly. The URL flag keeps caches of the plain format apart. */
export const TILE_PLANES="planes";
export function toBytePlanes(bytes:Uint8Array):Uint8Array<ArrayBuffer> {
  const n=bytes.length>>2,out=new Uint8Array(bytes.length);
  for(let i=0;i<n;i++){out[i]=bytes[i*4];out[n+i]=bytes[i*4+1];out[2*n+i]=bytes[i*4+2];out[3*n+i]=bytes[i*4+3];}
  return out;
}
export function fromBytePlanes(planes:Uint8Array):Uint8Array<ArrayBuffer> {
  const n=planes.length>>2,out=new Uint8Array(planes.length);
  for(let i=0;i<n;i++){out[i*4]=planes[i];out[i*4+1]=planes[n+i];out[i*4+2]=planes[2*n+i];out[i*4+3]=planes[3*n+i];}
  return out;
}
export function decodeElevationBytes(bytes:ArrayBuffer):Float32Array {
  if(bytes.byteLength!==256*256*4)throw new Error("Terrain tile is incomplete.");
  const view=new DataView(bytes),out=new Float32Array(256*256);
  for(let i=0;i<out.length;i++){const h=view.getFloat32(i*4,true);if(!Number.isFinite(h)||h< -12000||h>12000)throw new Error("Terrain tile contains invalid elevations.");out[i]=h;}
  return out;
}
