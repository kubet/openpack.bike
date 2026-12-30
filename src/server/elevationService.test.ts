import {afterEach,expect,test} from "bun:test";
import {deflateSync,gunzipSync} from "node:zlib";
import {mkdir,mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {decodeTerrariumPng,pngCrc} from "./elevationPng";
import {ElevationService,gpsAltitudeAside,prepareRealTerrain,type TerrainFetcher} from "./elevationService";
import {routeFromPoints} from "../client/world/routeImport";
import type {MapData} from "@shared/mapFormat";
import {OsmTileService} from "./osmTiles";
import {WorldStore} from "./worldStore";
import {StreetLayoutService,type LayoutFetcher} from "./streetLayout";
import {validateImportedRoute} from "@shared/importedRoute";
import {riddenRoute} from "@shared/routeHooks";
import {registerImportedRoute} from "./importedMaps";

const directories:string[]=[];
async function directory(){await mkdir(".test-artifacts",{recursive:true});const dir=await mkdtemp(join(".test-artifacts","elevation-"));directories.push(dir);return dir;}
afterEach(async()=>{for(const dir of directories.splice(0))await rm(dir,{recursive:true,force:true});});

function png(height:(x:number,y:number)=>number,filterRows=false):Uint8Array<ArrayBuffer>{
  const header=Buffer.alloc(13);header.writeUInt32BE(256,0);header.writeUInt32BE(256,4);header[8]=8;header[9]=2;
  const pixels=Buffer.alloc(256*256*3);
  for(let y=0;y<256;y++)for(let x=0;x<256;x++){
    const h=height(x,y)+32768,p=(y*256+x)*3;pixels[p]=Math.floor(h/256);pixels[p+1]=Math.floor(h)%256;pixels[p+2]=Math.round((h-Math.floor(h))*256);
  }
  const raw=Buffer.alloc(256*769);
  for(let y=0;y<256;y++){
    const filter=filterRows?y%5:0;raw[y*769]=filter;
    for(let x=0;x<768;x++){
      const a=x>=3?pixels[y*768+x-3]:0,b=y?pixels[(y-1)*768+x]:0,c=y&&x>=3?pixels[(y-1)*768+x-3]:0,p=a+b-c;
      const pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c),predictor=filter===0?0:filter===1?a:filter===2?b:filter===3?Math.floor((a+b)/2):pa<=pb&&pa<=pc?a:pb<=pc?b:c;
      raw[y*769+1+x]=(pixels[y*768+x]-predictor)&255;
    }
  }
  const chunk=(name:string,data:Uint8Array)=>{const type=Buffer.from(name),out=Buffer.alloc(data.length+12);out.writeUInt32BE(data.length);type.copy(out,4);Buffer.from(data).copy(out,8);out.writeUInt32BE(pngCrc(Buffer.concat([type,data])),out.length-4);return out;};
  return new Uint8Array(Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk("IHDR",header),chunk("IDAT",deflateSync(raw)),chunk("IEND",new Uint8Array())]));
}
const map:MapData={closed:false,length:1000,controlPoints:[{x:0,y:0,z:0},{x:300,y:2,z:0},{x:600,y:3,z:100},{x:1000,y:5,z:200}],meta:{name:"Elevation fixture",seed:42,biome:"alpine",weather:"sunny",world:"alpine",geoReference:{latitude:45,longitude:19,projectionLatitude:45,elevationOrigin:100},imported:{format:"gpx",sourcePoints:4,warnings:[]}}};

test("Terrarium decodes all PNG filters, negative/fractional heights and rejects corrupt data",()=>{
  expect(pngCrc(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  const bytes=png((x,y)=>-120+x*.25+y*.125,true),heights=decodeTerrariumPng(bytes);
  expect(heights[0]).toBe(-120);expect(heights[65535]).toBe(-24.375);
  const broken=bytes.slice();broken[50]^=1;expect(()=>decodeTerrariumPng(broken)).toThrow("checksum");
  expect(()=>decodeTerrariumPng(bytes.slice(0,-2))).toThrow();
  expect(()=>decodeTerrariumPng(png(()=>-32768))).toThrow("missing");
});
test("downloads are deduplicated, concurrency bounded, and immutable cached tiles work offline",async()=>{
  const dir=await directory(),image=png((x,y)=>100+x*.125+y*.25);let requests=0,active=0,peak=0;
  const service=new ElevationService({directory:dir,fetch:(async()=>{requests++;peak=Math.max(peak,++active);await Bun.sleep(5);active--;return new Response(image);}) as TerrainFetcher});
  const shared=await Promise.all([service.tile(8,120,100),service.tile(8,120,100)]);expect(requests).toBe(1);expect(shared[0].hash).toBe(shared[1].hash);
  await Promise.all(Array.from({length:12},(_,i)=>service.tile(8,121+i,100)));expect(peak).toBeLessThanOrEqual(4);
  const offline=new ElevationService({directory:dir,fetch:(async()=>{throw new Error("offline");}) as TerrainFetcher});
  expect((await offline.tile(8,120,100)).heights[0]).toBe(100);
  await writeFile(join(dir,`${shared[0].hash}.elev`),new Uint8Array([1,2,3]));
  const repair=new ElevationService({directory:dir,fetch:(async()=>new Response(image)) as TerrainFetcher});
  expect((await repair.tile(8,120,100)).heights[65535]).toBe(195.625);
});
test("failed/cancelled preparation never returns a partial terrain world",async()=>{
  const dir=await directory();let requests=0;
  const service=new ElevationService({directory:dir,fetch:(async()=>{requests++;return new Response("unavailable",{status:503});}) as TerrainFetcher});
  await expect(prepareRealTerrain(map,()=>{},undefined,service,null)).rejects.toThrow("503");expect(requests).toBeLessThanOrEqual(4);
  const controller=new AbortController(),image=png(()=>120);requests=0;
  const good=new ElevationService({directory:dir,fetch:(async()=>{requests++;await Bun.sleep(5);return new Response(image);}) as TerrainFetcher});
  await expect(prepareRealTerrain(map,event=>{if(event.stage==="tiles"&&event.completed===1)controller.abort();},controller.signal,good,null)).rejects.toThrow("cancelled");
  expect(requests).toBeLessThanOrEqual(4);
  const quota=new ElevationService({directory:await directory(),maxBytes:10,fetch:(async()=>new Response(image)) as TerrainFetcher});
  await expect(quota.tile(8,100,100)).rejects.toThrow("budget");
});
test("a prepared route uses one consistent terrain datum and retains the original input",async()=>{
  // Without recorded elevation the road follows the ground model: flat ground, level road.
  const levelMap:MapData={...map,meta:{...map.meta,imported:{format:"gpx",sourcePoints:4,warnings:["No elevation data: the road will be level."]}}};
  const before=JSON.stringify(levelMap),events:unknown[]=[],image=png(()=>150);
  const service=new ElevationService({directory:await directory(),fetch:(async()=>new Response(image)) as TerrainFetcher});
  const result=await prepareRealTerrain(levelMap,e=>events.push(e),undefined,service,null);
  expect(result.meta.terrain?.datum).toBe(150);expect(result.controlPoints.every(p=>Math.abs(p.y)<1e-9)).toBe(true);
  expect(result.meta.terrain!.tiles.length).toBeLessThanOrEqual(64);expect(JSON.stringify(levelMap)).toBe(before);expect(events.length).toBeGreaterThan(3);
  expect(result.meta.imported!.warnings.some(w=>w.startsWith("Road elevation fitted"))).toBe(true);
});
test("recorded elevation shapes the road while the ground model anchors it",async()=>{
  const image=png(()=>150),service=new ElevationService({directory:await directory(),fetch:(async()=>new Response(image)) as TerrainFetcher});
  const result=await prepareRealTerrain(map,()=>{},undefined,service,null);
  const ys=result.controlPoints.map(p=>p.y);
  // The recorded 5 m rise survives; the flat ground keeps the average near the datum.
  expect(ys.at(-1)!-ys[0]).toBeGreaterThan(2.5);
  expect(Math.abs(ys.reduce((a,b)=>a+b,0)/ys.length)).toBeLessThan(1.5);
  expect(result.meta.imported!.warnings.some(w=>w.startsWith("Road elevation follows your recording"))).toBe(true);
});

test("an entirely unmapped recording still gets ridden network roads and control-point references",async()=>{
  const image=png(()=>150),service=new ElevationService({directory:await directory(),fetch:async()=>new Response(image)});
  const osm=new OsmTileService({directory:await directory(),fetch:async url=>url.endsWith("/planet")?Response.json({tiles:["https://tiles.openfreemap.org/planet/test/{z}/{x}/{y}.pbf"]}):new Response(null,{status:204})});
  const store=new WorldStore(await directory());
  const result=await prepareRealTerrain(map,()=>{},undefined,service,{osm,store});
  expect(result.meta.realWorld?.matched).toBe(0);
  expect(result.meta.realWorld!.counts.roads).toBeGreaterThan(0);
  expect(result.controlPoints.every(p=>p.w!==undefined)).toBe(true);
});

test("provider timeouts release pending work so a later retry succeeds",async()=>{
  let attempts=0;const image=png(()=>80);
  const service=new ElevationService({directory:await directory(),timeoutMs:15,fetch:(_url,options)=>{
    if(attempts++>0)return Promise.resolve(new Response(image));
    return new Promise((_resolve,reject)=>options.signal!.addEventListener("abort",()=>reject(options.signal!.reason),{once:true}));
  }});
  await expect(service.tile(8,100,100)).rejects.toThrow();
  expect((await service.tile(8,100,100)).heights[0]).toBe(80);expect(attempts).toBe(2);
});

test("a full terrain budget makes room (the tiles read longest ago go), and a saved route's tile comes back from its source",async()=>{
  const dir=await directory(),images=new Map<number,Uint8Array<ArrayBuffer>>();let requests=0;
  const image=(x:number)=>{if(!images.has(x))images.set(x,png((px,py)=>100+x*10+(px+py)%7));return images.get(x)!;};
  const options={directory:dir,maxBytes:2.5*256*256*4,fetch:(async(url:string)=>{requests++;return new Response(image(Number(String(url).split("/").at(-2))));}) as TerrainFetcher};
  const service=new ElevationService(options);
  const first=await service.tile(8,10,10);await Bun.sleep(20);
  await service.tile(8,11,10);await Bun.sleep(20);
  // (It said "The saved terrain budget is full" here, to every rider's new real-world route, for good.)
  const third=await service.tile(8,12,10);
  expect(await Bun.file(join(dir,`${first.hash}.elev`)).exists()).toBe(false);
  expect(await Bun.file(join(dir,`${third.hash}.elev`)).exists()).toBe(true);
  // A route prepared with the first asks for it by its hash (after a restart): fetched again, the same.
  requests=0;
  const again=await new ElevationService(options).routeTile(first.hash,8,10,10);
  expect(again.hash).toBe(first.hash);expect(requests).toBe(1);
});

// A tile read from memory is a read too: the busiest tiles never touched their file again, and went
// first when room was made.
test("making room keeps the tiles read last, from memory too",async()=>{
  const dir=await directory(),images=new Map<number,Uint8Array<ArrayBuffer>>();
  const image=(x:number)=>{if(!images.has(x))images.set(x,png((px,py)=>100+x*10+(px+py)%7));return images.get(x)!;};
  const service=new ElevationService({directory:dir,maxBytes:2.5*256*256*4,fetch:(async(url:string)=>new Response(image(Number(String(url).split("/").at(-2))))) as TerrainFetcher});
  const first=await service.tile(8,10,10);await Bun.sleep(20);
  const second=await service.tile(8,11,10);await Bun.sleep(20);
  await service.read(first.hash);await Bun.sleep(20);
  await service.tile(8,12,10);
  expect(await Bun.file(join(dir,`${first.hash}.elev`)).exists()).toBe(true);
  expect(await Bun.file(join(dir,`${second.hash}.elev`)).exists()).toBe(false);
});
test("a long route is prepared on the ground that keeps its hills; one prepared again keeps its own",async()=>{
  const image=png(()=>150),service=new ElevationService({directory:await directory(),fetch:(async()=>new Response(image)) as TerrainFetcher});
  const long:MapData={...map,length:120000,controlPoints:[0,1,2,3].map(k=>({x:k*40000,y:0,z:k*1000}))};
  const fresh=await prepareRealTerrain(long,()=>{},undefined,service,null);
  expect(fresh.meta.terrain!.zoom).toBeLessThan(13);expect(fresh.meta.terrain!.ground).toBe("dtm2");
  // Prepared again (a new street network) on the ground its stored road was fitted to.
  expect((await prepareRealTerrain({...long,meta:{...long.meta,terrain:{...fresh.meta.terrain!,ground:"dtm1"}}},()=>{},undefined,service,null)).meta.terrain!.ground).toBe("dtm1");
  // At the finest level the two are one: written as before.
  expect((await prepareRealTerrain(map,()=>{},undefined,service,null)).meta.terrain!.ground).toBe("dtm1");
});
test("a phone's GPS altitude gives way to the terrain data on mapped streets; off them, or prepared again, the road keeps it",async()=>{
  const noisy:MapData={...map,meta:{...map.meta,imported:{format:"gpx",sourcePoints:4,warnings:["Noisy elevation (about 3 m sample to sample, a GPS altitude) was smoothed over 200 m."]}}};
  expect(gpsAltitudeAside(noisy,.95)).toBe(true);
  // Off mapped streets (no map data, or most of it unmatched) the recording is the only deck.
  expect(gpsAltitudeAside(noisy,null)).toBe(false);
  expect(gpsAltitudeAside(noisy,.5)).toBe(false);
  expect(gpsAltitudeAside({...noisy,meta:{...noisy.meta,terrain:{} as never}},.95)).toBe(false);
  expect(gpsAltitudeAside(map,.95)).toBe(false);
  // The import's own words for it.
  const t0=Date.UTC(2026,5,1),phone=Array.from({length:400},(_,i)=>({lat:45+i*10/111195,lon:19,ele:100+((i*7919)%13-6),time:t0+i*1000}));
  expect(routeFromPoints("Phone",phone,"gpx").warnings.some(w=>w.startsWith("Noisy elevation"))).toBe(true);
  // No map data: the road follows the (smoothed) recording.
  const image=png(()=>150),service=new ElevationService({directory:await directory(),fetch:(async()=>new Response(image)) as TerrainFetcher});
  const off=await prepareRealTerrain(noisy,()=>{},undefined,service,null);
  expect(off.controlPoints.at(-1)!.y-off.controlPoints[0].y).toBeGreaterThan(2.5);
});

test("a crossing at sea rides on the water, not on the seabed the elevation data has there; an inland sea keeps its own level",async()=>{
  // The elevation data reads the seabed, 40 m down (it does in the English Channel, -35 m), and the
  // map's tiles are all sea; mapped also as a lake, it is an inland sea (the Caspian, 27 m below sea
  // level, is mapped both ways and its data reads its surface).
  const sea=(...classes:string[])=>({tile:async(x:number,y:number)=>({x,y,z:14,layers:[{name:"water",extent:4096,features:classes.map((c,i)=>({id:i,type:3 as const,properties:{class:c},parts:[[0,0,4096,0,4096,4096,0,4096]]}))}]})}) as unknown as OsmTileService;
  const crossing:MapData={...map,meta:{...map.meta,geoReference:{latitude:60,longitude:25,projectionLatitude:60,elevationOrigin:0},imported:{format:"gpx",sourcePoints:4,warnings:["No elevation data: the road will be level."]}}};
  // North of 60 N the data's sea reads 17 m up, its quays with it: that sea stays where it reads.
  for(const [reads,classes,surface] of [[-40,["ocean"],0],[-40,["ocean","lake"],-40],[17,["ocean"],17]] as const){
    const image=png(()=>reads),service=new ElevationService({directory:await directory(),fetch:(async()=>new Response(image)) as TerrainFetcher});
    // With the street layouts and their kin as well: the sea's areas pass every later step as they are.
    const layouts=new StreetLayoutService({directory:await directory(),fetch:(async()=>Response.json({elements:[]})) as LayoutFetcher});
    const store=new WorldStore(await directory()),result=await prepareRealTerrain(crossing,()=>{},undefined,service,{osm:sea(...classes),store,layouts});
    const origin=result.meta.geoReference!.elevationOrigin;
    for(const p of result.controlPoints)expect(p.y+origin).toBeCloseTo(surface,0);
    const bytes=await store.read(result.meta.realWorld!.hash),world=JSON.parse(Buffer.from(bytes[0]===0x1f?gunzipSync(bytes):bytes).toString("utf8"));
    expect(world.water.length).toBeGreaterThan(0);
    for(const w of world.water)expect(w.level+origin).toBeCloseTo(surface-.3,1);
    // Prepared again (a street data upgrade on load): it keeps the rule it was made with.
    if(reads===-40&&classes.length===1){
      expect(result.meta.terrain!.sea).toBe(1);
      const again=await prepareRealTerrain(result,()=>{},undefined,service,{osm:sea(...classes),store});
      for(const p of again.controlPoints)expect(p.y+again.meta.geoReference!.elevationOrigin).toBeCloseTo(0,0);
    }
  }
  // A route prepared before keeps its road when prepared again (a stored road on the seabed stays
  // there, its sea drawn as it was): only new routes take the sea's level.
  const store=new WorldStore(await directory()),image=png(()=>-40),service=new ElevationService({directory:await directory(),fetch:(async()=>new Response(image)) as TerrainFetcher});
  const again=await prepareRealTerrain({...crossing,meta:{...crossing.meta,terrain:{} as never}},()=>{},undefined,service,{osm:sea("ocean"),store}),origin=again.meta.geoReference!.elevationOrigin;
  for(const p of again.controlPoints)expect(p.y+origin).toBeCloseTo(-40,0);
  const bytes=await store.read(again.meta.realWorld!.hash),world=JSON.parse(Buffer.from(bytes[0]===0x1f?gunzipSync(bytes):bytes).toString("utf8"));
  for(const w of world.water)expect(w.level+origin).toBeCloseTo(-40.3,1);
});

test("a sliver of sea past a map tile's edge is at sea level too, an inland sea's at its own",async()=>{
  // The sea runs from 1.5 km along the ride to 4 m past a map tile's edge: that last piece holds no
  // grid point of its own, and it was drawn on the seabed beside the rest at sea level. An inland
  // sea's sliver (its lake ends on the same lines) keeps the inland sea's level, 27 m down.
  const lat=60,lon=25,m=111320*Math.cos(lat*Math.PI/180),from=lon+1500/m,edge=Math.floor((lon+6500/m+180)/360*16384)*360/16384-180,to=edge+4/m;
  for(const [reads,classes] of [[-40,["ocean"]],[-27,["ocean","lake"]]] as const){
    const terrain=(async(url:string)=>{const [z,tx]=url.split("/").slice(-3).map(s=>parseInt(s));return new Response(png(px=>{const at=(tx*256+px)/(256*2**z)*360-180;return at>=from&&at<=to?reads:6;}));}) as TerrainFetcher;
    const osm={tile:async(x:number,y:number)=>{const l0=x/2**14*360-180,l1=(x+1)/2**14*360-180,a=Math.max(0,Math.min(4096,(from-l0)/(l1-l0)*4096)),b=Math.max(0,Math.min(4096,(to-l0)/(l1-l0)*4096));return {x,y,z:14,layers:[{name:"water",extent:4096,features:b>a?classes.map((c,i)=>({id:i,type:3 as const,properties:{class:c},parts:[[a,0,b,0,b,4096,a,4096]]})):[]}]};}} as unknown as OsmTileService;
    const ride:MapData={closed:false,length:8000,controlPoints:Array.from({length:161},(_,i)=>({x:i*50,y:0,z:0})),meta:{...map.meta,geoReference:{latitude:lat,longitude:lon,projectionLatitude:lat,elevationOrigin:0},imported:{format:"gpx",sourcePoints:161,warnings:["No elevation data: the road will be level."]}}};
    const store=new WorldStore(await directory()),result=await prepareRealTerrain(ride,()=>{},undefined,new ElevationService({directory:await directory(),fetch:terrain}),{osm,store});
    const origin=result.meta.geoReference!.elevationOrigin,bytes=await store.read(result.meta.realWorld!.hash),world=JSON.parse(Buffer.from(bytes[0]===0x1f?gunzipSync(bytes):bytes).toString("utf8"));
    expect(world.water.length).toBeGreaterThan(classes.length);
    for(const w of world.water)if(reads===-40)expect(w.level+origin).toBeCloseTo(-.3,1);else expect(w.level+origin).toBeLessThan(-10);
  }
});

test("an out-and-back whose GPS U-turn is wider than a hook rides its turn once prepared on one street",async()=>{
  // 2 km north and back on a street mapped as one way, the legs 8 or 12 m apart (its two sides): no
  // hook in the recording, one once both legs are matched onto the street (it was cut: 63 and 49 m
  // short). A route that stays stylized keeps its id: nothing is cut there either way.
  const lat0=45.25,lon0=19.84,mPerLon=111195*Math.cos(lat0*Math.PI/180),tileX=(lon0+180)/360*2**14,column=(tileX%1)*4096;
  const osm={tile:async(x:number,y:number)=>({x,y,z:14,layers:x===Math.floor(tileX)?[{name:"transportation",extent:4096,features:[{id:7,type:2,properties:{class:"minor"},parts:[[column,-64,column,4160]]}]}]:[]})} as unknown as OsmTileService;
  const image=png((_,y)=>100+y*.05),service=new ElevationService({directory:await directory(),fetch:(async()=>new Response(image)) as TerrainFetcher});
  for(const gap of [8,12]){
    const at=(north:number,east:number,i:number)=>({lat:lat0+north/111195,lon:lon0+east/mPerLon,ele:100,time:Date.UTC(2026,5,1,8)+i*2000});
    const points=[...Array.from({length:201},(_,i)=>at(i*10,gap/2,i)),...Array.from({length:5},(_,k)=>at(2000+gap/2*Math.sin(Math.PI*(k+1)/6),gap/2*Math.cos(Math.PI*(k+1)/6),201+k)),...Array.from({length:201},(_,i)=>at((200-i)*10,-gap/2,206+i))];
    const {map:preview}=routeFromPoints("There and back",points,"gpx"),store=new WorldStore(await directory());
    // As the server's upload asks it (registerImportedRoute), on these services: served as ridden,
    // the whole road saved.
    const served=await registerImportedRoute(preview,{signal:AbortSignal.timeout(30000),onProgress:()=>{},prepare:(map,progress,signal)=>prepareRealTerrain(map,progress,signal,service,{osm,store})});
    const saved=join(process.cwd(),"maps","imported",`${served.meta.routeId}.json`);
    try{
      const stored=JSON.parse(await readFile(saved,"utf8")) as MapData;
      expect(stored.meta.realWorld?.matched).toBe(1);
      expect(stored.meta.imported?.turns).toBe(true);
      expect(Math.abs(served.length-stored.length)).toBeLessThan(.5);
      expect(Math.abs(riddenRoute(stored).length-stored.length)).toBeLessThan(.5);
      expect(validateImportedRoute(preview).meta.imported?.turns).toBeUndefined();
    }finally{await rm(saved,{force:true});}
  }
});

test("a U-turn ridden on a footway beside a dead-end street keeps its far end on a route that turns back",async()=>{
  // North on a street, east up a footway 9-11 m beside a 50 m dead-end street, back, on north: no
  // sample within 6 m of the dead end's end, but the GPS turns back there. A route that turns back
  // keeps it (it rode ~100 m short); one that doesn't cuts it as before (its ride cuts every hook).
  const lat0=45.25,lon0=19.84,mPerLon=111195*Math.cos(lat0*Math.PI/180),tileX=(lon0+180)/360*2**14,column=(tileX%1)*4096;
  const ty=(lat:number)=>(1-Math.log(Math.tan(lat*Math.PI/180)+1/Math.cos(lat*Math.PI/180))/Math.PI)/2*2**14,junction=ty(lat0+300/111195),row=(junction%1)*4096,end=((lon0+50/mPerLon+180)/360*2**14%1)*4096;
  const osm={tile:async(x:number,y:number)=>({x,y,z:14,layers:x===Math.floor(tileX)?[{name:"transportation",extent:4096,features:[{id:7,type:2,properties:{class:"minor"},parts:[[column,-64,column,4160]]},...(y===Math.floor(junction)?[{id:8,type:2,properties:{class:"minor"},parts:[[column,row,end,row]]}]:[])]}]:[]})} as unknown as OsmTileService;
  const image=png(()=>100),service=new ElevationService({directory:await directory(),fetch:(async()=>new Response(image)) as TerrainFetcher});
  const at=(north:number,east:number,i:number)=>({lat:lat0+north/111195,lon:lon0+east/mPerLon,ele:100,time:Date.UTC(2026,5,1,8)+i*2000});
  const track=[...Array.from({length:31},(_,i)=>[i*10,1]),[305,5],...[10,20,30,40,50].map(e=>[309,e]),[311,52],...[50,40,30,20,10].map(e=>[311,e]),[305,5],...Array.from({length:30},(_,i)=>[310+i*10,1])];
  const {map}=routeFromPoints("Footway turn",track.map(([n,e],i)=>at(n,e,i)),"gpx");
  for(const turns of [true,false]){
    const ride:MapData={...map,meta:{...map.meta,imported:{...map.meta.imported!,turns:turns||undefined}}};
    const result=await prepareRealTerrain(ride,()=>{},undefined,service,{osm,store:new WorldStore(await directory())}),xs=result.controlPoints.map(p=>p.x);
    expect(result.meta.realWorld?.matched).toBeGreaterThan(.9);
    if(turns)expect(Math.max(...xs)-Math.min(...xs)).toBeGreaterThan(40);else expect(Math.max(...xs)-Math.min(...xs)).toBeLessThan(10);
  }
});

test("a bridge over a long, narrow river clears it on ramps no steeper than a bridge's approach, never a wall",async()=>{
  // East along a street over a bridge 120 or 40 m long, across a river 600 m long whose water reaches
  // 5 m from the bridge's ends (flat ground, the water 0.3 m down), no heights recorded. The river's
  // length made it a large river's 7 m, and an arch to it from the span alone a 20 % wall at both
  // ends (Zurich: 72 m over 67 m of water, 28.6 m up).
  const lat0=45.25,lon0=19.84,mPerLon=111320*Math.cos(lat0*Math.PI/180),tx=(east:number)=>((lon0+east/mPerLon)+180)/360*2**14;
  const ty=(lat:number)=>(1-Math.log(Math.tan(lat*Math.PI/180)+1/Math.cos(lat*Math.PI/180))/Math.PI)/2*2**14,y0=Math.floor(ty(lat0)),row=(ty(lat0)%1)*4096;
  const at=(east:number,x:number)=>(tx(east)-x)*4096,north=(m:number)=>(ty(lat0+m/111320)-y0)*4096;
  const street=(id:number,from:number,to:number,x:number,brunnel?:string)=>({id,type:2,properties:{class:"minor",...(brunnel?{brunnel}:{})},parts:[[at(from,x),row,at(to,x),row]]});
  const image=png(()=>100),service=new ElevationService({directory:await directory(),fetch:(async()=>new Response(image)) as TerrainFetcher});
  const {map:ride}=routeFromPoints("Over the river",Array.from({length:151},(_,i)=>({lat:lat0,lon:lon0+i*10/mPerLon,ele:100,time:Date.UTC(2026,5,1,8)+i*2000})),"gpx");
  for(const span of [120,40]){
    const end=400+span,osm={tile:async(x:number,y:number)=>({x,y,z:14,layers:y!==y0?[]:[
      {name:"transportation",extent:4096,features:[street(1,-500,400,x),street(2,400,end,x,"bridge"),street(3,end,2500,x)]},
      {name:"water",extent:4096,features:[{id:4,type:3,properties:{class:"river"},parts:[[at(405,x),north(300),at(end-5,x),north(300),at(end-5,x),north(-300),at(405,x),north(-300)]]}]}]})} as unknown as OsmTileService;
    const store=new WorldStore(await directory()),result=await prepareRealTerrain(ride,()=>{},undefined,service,{osm,store}),cp=result.controlPoints;
    expect(result.meta.imported!.warnings.some(w=>w.startsWith("Road elevation fitted"))).toBe(true);
    const bytes=await store.read(result.meta.realWorld!.hash),level=JSON.parse(Buffer.from(bytes[0]===0x1f?gunzipSync(bytes):bytes).toString("utf8")).water[0].level;
    expect(level).toBeCloseTo(-.3,1);
    // No ramp past 6 % on the bridge or 20 m either side; the road off it stays on the ground.
    for(let i=1;i<cp.length;i++)if(cp[i].x>380&&cp[i-1].x<end+20)expect(Math.abs(cp[i].y-cp[i-1].y)/Math.hypot(cp[i].x-cp[i-1].x,cp[i].z-cp[i-1].z)).toBeLessThan(.0605);
    for(const p of cp)if(p.x<395||p.x>end+5)expect(Math.abs(p.y)).toBeLessThan(.01);
    // The deck never dips below its ends; it clears the water by 3 m where the span lets it rise that
    // far at 6 %, and elsewhere as far as it can (the 40 m bridge: 1.35 m at its middle).
    const deck=cp.filter(p=>p.x>400&&p.x<end);
    for(const p of deck){expect(p.y).toBeGreaterThan(-.001);expect(p.y).toBeGreaterThan(Math.min(level+3,.06*Math.min(p.x-400,end-p.x))-.03);}
    if(span===120)expect(Math.min(...deck.filter(p=>Math.abs(p.x-460)<10).map(p=>p.y-level))).toBeGreaterThan(2.99);
  }
});

test("an out-and-back over one bridge rides one deck both ways",async()=>{
  // There and back over a 216-226 m bridge across 196-206 m of river (the review's repro): each pass
  // counts its own wet points (44 or 45 at 4.5 m), and the clearance's class step at 200 m left the
  // passes' decks 4 m apart (2.70 m and 6.70 m over the same water).
  const lat0=45.25,lon0=19.84,mPerLon=111320*Math.cos(lat0*Math.PI/180),tx=(east:number)=>((lon0+east/mPerLon)+180)/360*2**14;
  const ty=(lat:number)=>(1-Math.log(Math.tan(lat*Math.PI/180)+1/Math.cos(lat*Math.PI/180))/Math.PI)/2*2**14,y0=Math.floor(ty(lat0)),row=(ty(lat0)%1)*4096;
  const at=(east:number,x:number)=>(tx(east)-x)*4096,north=(m:number)=>(ty(lat0+m/111320)-y0)*4096;
  const street=(id:number,from:number,to:number,x:number,brunnel?:string)=>({id,type:2,properties:{class:"minor",...(brunnel?{brunnel}:{})},parts:[[at(from,x),row,at(to,x),row]]});
  const image=png(()=>100),service=new ElevationService({directory:await directory(),fetch:(async()=>new Response(image)) as TerrainFetcher});
  const out=Array.from({length:151},(_,i)=>i*10),there=[...out,...out.slice(0,-1).reverse()];
  const {map:ride}=routeFromPoints("There and back",there.map((e,i)=>({lat:lat0,lon:lon0+e/mPerLon,ele:100,time:Date.UTC(2026,5,1,8)+i*2000})),"gpx");
  for(const width of [196,198,200,201,202,203,204,206]){
    const span=width+20,end=400+span,osm={tile:async(x:number,y:number)=>({x,y,z:14,layers:y!==y0?[]:[
      {name:"transportation",extent:4096,features:[street(1,-500,400,x),street(2,400,end,x,"bridge"),street(3,end,2500,x)]},
      {name:"water",extent:4096,features:[{id:4,type:3,properties:{class:"river"},parts:[[at(410,x),north(300),at(410+width,x),north(300),at(410+width,x),north(-300),at(410,x),north(-300)]]}]}]})} as unknown as OsmTileService;
    const cp=(await prepareRealTerrain(ride,()=>{},undefined,service,{osm,store:new WorldStore(await directory())})).controlPoints;
    // The passes: before and after the turn (the point farthest east); their decks mid-river.
    let turn=0;cp.forEach((p,i)=>{if(p.x>cp[turn].x)turn=i;});
    const mid=400+span/2,near=(from:number,to:number)=>{let best=Infinity,y=NaN;for(let i=from;i<to;i++){const d=Math.abs(cp[i].x-mid)+Math.abs(cp[i].z);if(d<best){best=d;y=cp[i].y;}}return y;};
    expect(Math.abs(near(0,turn)-near(turn,cp.length))).toBeLessThan(.5);
  }
},120000);
