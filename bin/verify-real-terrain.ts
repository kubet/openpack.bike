/** Live, opt-in provider integration check. Does not run as part of bun test. */
import assert from "node:assert/strict";
import {routeFromPoints} from "../src/client/world/routeImport";
import {registerImportedRoute} from "../src/server/importedMaps";
import {ElevationService,prepareRealTerrain} from "../src/server/elevationService";
import {ElevationSampler} from "../src/shared/realTerrain";

const points=Array.from({length:81},(_,i)=>({lat:45.16+i*.00008,lon:19.72+i*.00014,ele:200+i*.1}));
const original=routeFromPoints("Real terrain integration sample",points,"gpx").map;
const progress:unknown[]=[];
const controller=new AbortController();
const saved=await registerImportedRoute(original,{signal:controller.signal,onProgress:event=>{progress.push(event);if(event.stage==="tiles"&&(event.completed===event.total||event.completed===0))console.log(`${event.completed}/${event.total} elevation tiles`);}});
assert(saved.meta.terrain && saved.meta.geoReference);
let externalRequests=0;
const offline=new ElevationService({fetch:async()=>{externalRequests++;throw new Error("Offline verification blocks external requests");}});
const preparedAgain=await prepareRealTerrain(original,()=>{},undefined,offline);
assert.equal(externalRequests,0);
assert.deepEqual(preparedAgain.controlPoints,saved.controlPoints);
const tiles=await Promise.all(saved.meta.terrain.tiles.map(async tile=>({...tile,heights:(await offline.read(tile.hash)).heights})));
const sampler=new ElevationSampler(saved.meta.geoReference,saved.meta.terrain.zoom,tiles);
const centreHeight=sampler.heightAt(0,0);
assert(Number.isFinite(centreHeight));
const report={status:"PASS",route:saved.meta.routeId,length:saved.length,source:saved.meta.terrain.provider,zoom:saved.meta.terrain.zoom,
  tiles:tiles.length,metresPerPixel:saved.meta.terrain.metresPerPixel,datum:saved.meta.terrain.datum,offlineRequests:externalRequests,
  terrainSample:{x:-256,z:64,height:sampler.heightAt(-256,64)-saved.meta.terrain.datum},
  roadHeightRange:[Math.min(...saved.controlPoints.map(p=>p.y)),Math.max(...saved.controlPoints.map(p=>p.y))],progress};
await Bun.write(new URL("../performance/real-terrain-provider.json",import.meta.url),JSON.stringify(report,null,2));
console.log(JSON.stringify(report,null,2));
