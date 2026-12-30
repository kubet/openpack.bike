import {expect,test} from "bun:test";
import {ElevationSampler,mercatorPixel,planTerrain,tileKey} from "./realTerrain";
import {worldToGeo} from "./geography";
import {TerrainGen} from "../terrain/TerrainGen";
import {recomputeChunkNormals} from "../client/terrainPipeline";

test("geographic origin is invertible and date-line tile plans remain bounded",()=>{
  const reference={latitude:45,longitude:179.99,projectionLatitude:45,elevationOrigin:100};
  expect(worldToGeo(0,0,reference)).toEqual({latitude:45,longitude:179.99});
  const plan=planTerrain([{x:0,y:0,z:0},{x:2500,y:0,z:2000}],reference);
  expect(plan.tiles.length).toBeLessThanOrEqual(64);expect(plan.tiles.some(t=>t.x===0)).toBe(true);expect(plan.tiles.some(t=>t.x===2**plan.zoom-1)).toBe(true);
  const long=planTerrain([{x:0,y:0,z:0},{x:220000,y:0,z:120000}],{...reference,longitude:0});
  expect(long.tiles.length).toBeLessThanOrEqual(64);expect(long.zoom).toBeLessThan(plan.zoom);
});
test("bilinear elevation sampling crosses tile boundaries continuously",()=>{
  const reference={latitude:0,longitude:0,projectionLatitude:0,elevationOrigin:0},zoom=6;
  const centre=mercatorPixel(0,0,zoom),tx=Math.floor(centre.x/256),ty=Math.floor(centre.y/256),tiles=[];
  for(let y=ty-1;y<=ty+1;y++)for(let x=tx-1;x<=tx+1;x++){
    const heights=Float32Array.from({length:65536},(_,i)=>(x*256+i%256)*.125+(y*256+Math.floor(i/256))*.25);
    tiles.push({x,y,heights});
  }
  const sampler=new ElevationSampler(reference,zoom,tiles);
  expect(sampler.heightAt(0,0)).toBeCloseTo(centre.x*.125+centre.y*.25,4);
  expect(Math.abs(sampler.heightAt(-.001,0)-sampler.heightAt(.001,0))).toBeLessThan(.001);
  expect(tileKey(-1,3,zoom)).toBe("63/3");
  expect(()=>sampler.heightAt(10000000,0)).toThrow("outside");
});
test("geographic generation preserves shared chunk-edge heights and bypasses procedural mountains",()=>{
  let calls=0;
  const gen=new TerrainGen({resolution:8,chunkSize:64,erosion:"subtle"},(x,z)=>{calls++;return 10+x*.1+z*.2;});
  const a=gen.generateChunk(0,0),b=gen.generateChunk(1,0);
  for(let row=0;row<=8;row++)expect(a.positions[(row*9+8)*3+1]).toBe(b.positions[row*9*3+1]);
  expect(a.positions[1]).toBe(10);expect(calls).toBeGreaterThan(162);
});
test("post-conformance normals agree on shared chunk borders",()=>{
  const height=(x:number,z:number)=>Math.sin(x*.01)*20+Math.cos(z*.02)*8;
  const gen=new TerrainGen({resolution:16,chunkSize:128},height);
  const a=gen.generateChunk(0,0,"deferred"),b=gen.generateChunk(1,0,"deferred");
  recomputeChunkNormals(a,height);recomputeChunkNormals(b,height);
  for(let row=0;row<=16;row++)for(let axis=0;axis<3;axis++)expect(a.normals[(row*17+16)*3+axis]).toBe(b.normals[row*17*3+axis]);
});

test("blurred reads neighbour tiles directly and matches the per-pixel lookup it replaced, holes and wrap included",()=>{
  // The previous blur: every edge sample through pixel(), with a clamp into the tile when that threw.
  const reference=(source:ElevationSampler)=>{
    const kernel=[1,4,6,4,1],tiles:{x:number;y:number;heights:Float32Array}[]=[];
    for(const [key,data] of (source as unknown as {tiles:Map<string,Float32Array>}).tiles){
      const [tx,ty]=key.split("/").map(Number),out=new Float32Array(256*256),row=new Float32Array(256*256);
      const at=(px:number,py:number)=>{try{return source.pixel(px,py);}catch{return source.pixel(Math.max(tx*256,Math.min(tx*256+255,px)),Math.max(ty*256,Math.min(ty*256+255,py)));}};
      for(let y=0;y<256;y++)for(let x=0;x<256;x++){let sum=0;if(x>=2&&x<=253){const b=y*256+x;sum=data[b-2]+4*data[b-1]+6*data[b]+4*data[b+1]+data[b+2];}else for(let k=-2;k<=2;k++)sum+=kernel[k+2]*at(tx*256+x+k,ty*256+y);row[y*256+x]=sum/16;}
      for(let y=0;y<256;y++)for(let x=0;x<256;x++){let sum=0;if(y>=2&&y<=253){const b=y*256+x;sum=row[b-512]+4*row[b-256]+6*row[b]+4*row[b+256]+row[b+512];}else for(let k=-2;k<=2;k++){const yy=y+k;sum+=kernel[k+2]*(yy>=0&&yy<=255?row[yy*256+x]:at(tx*256+x,ty*256+yy));}out[y*256+x]=sum/16;}
      tiles.push({x:tx,y:ty,heights:out});
    }
    return tiles;
  };
  const zoom=3,n=2**zoom,tile=(x:number,y:number,seed:number)=>({x,y,heights:Float32Array.from({length:256*256},(_,i)=>Math.sin(i*.013+seed)*40+(i%256)*.3+seed*7)});
  // An L of tiles with a hole, a lone tile, tiles on both sides of the antimeridian, the top row.
  const tiles=[tile(1,1,1),tile(2,1,2),tile(1,2,3),tile(4,4,4),tile(0,0,5),tile(n-1,0,6),tile(3,2,7)];
  tiles[2].heights[5]=NaN; // an invalid neighbour height falls back to the tile's own edge
  const source=new ElevationSampler({latitude:0,longitude:0,projectionLatitude:0,elevationOrigin:0} as never,zoom,tiles);
  const fast=source.blurred(1),expected=reference(source);
  for(const t of expected){
    const got=(fast as unknown as {tiles:Map<string,Float32Array>}).tiles.get(tileKey(t.x,t.y,zoom))!;
    for(let i=0;i<t.heights.length;i++)if(!(Object.is(got[i],t.heights[i])))throw new Error(`tile ${t.x}/${t.y} pixel ${i}: ${got[i]} vs ${t.heights[i]}`);
  }
});

test("opened: running min/max with bounded tile-edge reads, bit for bit against a direct transcription",()=>{
  const reference=(source:ElevationSampler,radius:number,zoom:number)=>{
    const w=radius*2+1,span=256+radius*2,line=new Float32Array(span),g=new Float32Array(span),h=new Float32Array(span),all=(s:ElevationSampler)=>(s as unknown as {tiles:Map<string,Float32Array>}).tiles;
    const filter=(maximum:boolean,out:Float32Array,offset:number,stride:number)=>{
      for(let i=0,k=0;i<span;i++,k++){if(k===w)k=0;const v=line[i];g[i]=k===0?v:maximum?(g[i-1]>v?g[i-1]:v):(g[i-1]<v?g[i-1]:v);}
      for(let i=span-1;i>=0;i--){const v=line[i];h[i]=i===span-1||(i+1)%w===0?v:maximum?(h[i+1]>v?h[i+1]:v):(h[i+1]<v?h[i+1]:v);}
      for(let i=0,r2=2*radius;i<256;i++){const a=h[i],b=g[i+r2];out[offset+i*stride]=maximum?(a>b?a:b):(a<b?a:b);}
    };
    const pass=(src:ElevationSampler,maximum:boolean)=>{
      const tiles:{x:number;y:number;heights:Float32Array}[]=[],map=all(src);
      for(const [key,data] of map){
        const [tx,ty]=key.split("/").map(Number),row=new Float32Array(256*256),out=new Float32Array(256*256),n=2**zoom;
        const left=map.get(tileKey(tx-1,ty,zoom)),right=map.get(tileKey((tx+1)%n,ty,zoom)),up=map.get(tileKey(tx,ty-1,zoom)),down=map.get(tileKey(tx,ty+1,zoom));
        for(let y=0;y<256;y++){const base=y*256;for(let i=0;i<span;i++){const x=i-radius;line[i]=x<0?(left?left[base+256+x]:data[base]):x>=256?(right?right[base+x-256]:data[base+255]):data[base+x];}filter(maximum,row,base,1);}
        for(let x=0;x<256;x++){for(let i=0;i<span;i++){const y=i-radius;line[i]=y<0?(up?up[(256+y)*256+x]:row[x]):y>=256?(down?down[(y-256)*256+x]:row[255*256+x]):row[y*256+x];}filter(maximum,out,x,256);}
        tiles.push({x:tx,y:ty,heights:out});
      }
      return new ElevationSampler(src.reference,zoom,tiles);
    };
    return all(pass(pass(source,false),true));
  };
  const zoom=3,n=2**zoom,tile=(x:number,y:number,seed:number)=>({x,y,heights:Float32Array.from({length:256*256},(_,i)=>Math.sin(i*.37+seed)*30+Math.cos(i*.0021)*80+seed)});
  const source=new ElevationSampler({latitude:0,longitude:0,projectionLatitude:0,elevationOrigin:0} as never,zoom,[tile(1,1,1),tile(2,1,2),tile(1,2,3),tile(4,4,4),tile(n-1,0,6),tile(0,0,5)]);
  for(const radius of [2,6]){
    const fast=(source.opened(radius) as unknown as {tiles:Map<string,Float32Array>}).tiles,expected=reference(source,radius,zoom);
    for(const [key,want] of expected){const got=fast.get(key)!;for(let i=0;i<want.length;i++)if(got[i]!==want[i])throw new Error(`r${radius} ${key} pixel ${i}: ${got[i]} vs ${want[i]}`);}
  }
});

test("byte planes round-trip every tile byte exactly and compress smaller than the plain tile",async()=>{
  const {toBytePlanes,fromBytePlanes}=await import("./realTerrain");
  const heights=Float32Array.from({length:256*256},(_,i)=>120+Math.sin(i*.001)*30+(i%256)*.05+Math.random()*.01);
  heights[7]=-11999.5;heights[8]=8848.25;
  const bytes=new Uint8Array(heights.buffer),planes=toBytePlanes(bytes),back=fromBytePlanes(planes);
  expect(back).toEqual(bytes);
  expect(new Float32Array(back.buffer)).toEqual(heights);
  expect(Bun.gzipSync(planes).length).toBeLessThan(Bun.gzipSync(bytes).length*.9);
});
test("the bare ground keeps a long route's hills: a coarse level's pixels are hills, not buildings",()=>{
  // Heights by pixel from the reference's own (lat 0: 19 m a pixel at level 13, 153 m at 10).
  const sampler=(zoom:number,height:(px:number,py:number)=>number)=>{
    const c=mercatorPixel(0,0,zoom),tx=Math.floor(c.x/256),ty=Math.floor(c.y/256),tiles=[];
    for(let y=ty-1;y<=ty+1;y++)for(let x=tx-1;x<=tx+1;x++)tiles.push({x,y,heights:Float32Array.from({length:65536},(_,i)=>height(x*256+i%256-c.x,y*256+Math.floor(i/256)-c.y))});
    return new ElevationSampler({latitude:0,longitude:0,projectionLatitude:0,elevationOrigin:0},zoom,tiles);
  };
  // A hill 40 m high and about 1 km across (σ 380 m), at level 10 and at 13.
  const hill=(zoom:number)=>{const sigma=380/(153*2**(10-zoom));return sampler(zoom,(x,y)=>100+40*Math.exp(-(x*x+y*y)/(2*sigma*sigma)));};
  for(const zoom of [10,11,12,13]){expect(hill(zoom).ground().heightAt(0,0)).toBeGreaterThan(136);expect(hill(zoom).filtered(6,2,"dtm2").heightAt(0,0)).toBeGreaterThan(130);}
  // A route prepared on "dtm1" keeps the ground its road was fitted to.
  expect(hill(10).ground("dtm1").heightAt(0,0)).toBeLessThan(120);
  // A building 15 m high, 38 m across at level 13 and 76 m at 12, is still taken off.
  for(const zoom of [12,13])expect(sampler(zoom,(x,y)=>x>=-1&&x<1&&y>=-1&&y<1?115:100).ground().heightAt(0,0)).toBeLessThan(101);
});
