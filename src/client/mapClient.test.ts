import {afterEach,expect,test} from "bun:test";
import {loadMapOnce,cancelMapLoad,getMap} from "./mapClient";
import type {MapData} from "@shared/mapFormat";
const originalFetch=globalThis.fetch,originalWindow=globalThis.window;
const map=(name:string):MapData=>({length:300,closed:false,controlPoints:[{x:0,y:0,z:0},{x:0,y:0,z:100},{x:0,y:0,z:200},{x:0,y:0,z:300}],meta:{name,seed:1,biome:"alpine",weather:"sunny",world:"alpine",imported:{format:"gpx",sourcePoints:4,warnings:[]}}});
const location={search:""};
function setup(){Object.defineProperty(globalThis,"window",{value:{location},configurable:true,writable:true});}
function fetcher(fn:()=>Promise<Response>){globalThis.fetch=Object.assign(fn,{preconnect:originalFetch.preconnect}) as typeof fetch;}
afterEach(()=>{cancelMapLoad();globalThis.fetch=originalFetch;if(originalWindow)globalThis.window=originalWindow;else Reflect.deleteProperty(globalThis,"window");});
test("late responses from a replaced route cannot overwrite the current route",async()=>{
  setup();location.search="?map=slow_route";let firstResolve!:(value:Response)=>void,secondResolve!:(value:Response)=>void,calls=0;
  fetcher(()=>new Promise(resolve=>{if(calls++===0)firstResolve=resolve;else secondResolve=resolve;}));
  const first=loadMapOnce().catch(error=>error.name);location.search="?map=current_route";const second=loadMapOnce();
  secondResolve(Response.json({ok:true,map:map("Current")}));await second;
  firstResolve(Response.json({ok:true,map:map("Stale")}));expect(await first).toBe("AbortError");expect(getMap().meta.name).toBe("Current");
});
test("failed loads and cancelled same-route loads are retryable",async()=>{
  setup();location.search="?map=retry_route";let count=0;
  fetcher(async()=>count++===0?Response.json({ok:false,error:"temporary outage"},{status:503}):Response.json({ok:true,map:map("Recovered")}));
  await expect(loadMapOnce()).rejects.toThrow("temporary outage");expect((await loadMapOnce()).meta.name).toBe("Recovered");
  location.search="?map=cancelled_route";let finish!:(value:Response)=>void;
  fetcher(()=>new Promise(resolve=>finish=resolve));const old=loadMapOnce().catch(error=>error.name);cancelMapLoad();
  fetcher(async()=>Response.json({ok:true,map:map("Reopened")}));expect((await loadMapOnce()).meta.name).toBe("Reopened");
  finish(Response.json({ok:true,map:map("Cancelled")}));expect(await old).toBe("AbortError");expect(getMap().meta.name).toBe("Reopened");
});
