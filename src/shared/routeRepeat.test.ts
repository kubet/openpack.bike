import {expect,test} from "bun:test";
import {unifyRepeatedPasses} from "./routeRepeat";

test("repeated-pass matching uses the nearest station when several candidates have full weight",()=>{
  const points=Array.from({length:402},(_,i)=>i<=200?{x:i*4,z:0}:{x:(401-i)*4,z:18}),heights=points.map(p=>p.x*.02);
  const shared=unifyRepeatedPasses(points,heights,false,{reach:30});
  for(let i=40;i<160;i++){expect(shared[i]).toBeCloseTo(heights[i],10);expect(shared[401-i]).toBeCloseTo(heights[401-i],10);}
});

test("a ride of many laps shares its road without reading every lap for each lap's points",()=>{
  // 400 laps of a 120 m indoor track, a point every 15 m, each lap a little off the last: each
  // point's pass is looked up by its place, not in every other lap's list (9.4 s before, 1.5 now).
  const lap=120,r=lap/(2*Math.PI),points:{x:number;z:number}[]=[],heights:number[]=[];
  for(let s=0;s<lap*400;s+=15){const a=s/r,k=Math.floor(s/lap);points.push({x:r*Math.cos(a)+Math.sin(k*1.7)*.8,z:r*Math.sin(a)*.6+Math.cos(k*2.3)*.8});heights.push(2*Math.sin(a)+Math.sin(k*.9)*.2);}
  const started=performance.now(),shared=unifyRepeatedPasses(points,heights,true);
  expect(performance.now()-started).toBeLessThan(4000);
  // One surface: the same spot on lap 10 and lap 200 is one height, though recorded 1.4 m apart.
  const spot=(k:number)=>Math.round(k*lap/15);
  expect(Math.abs(heights[spot(10)]-heights[spot(200)])).toBeGreaterThan(.1);
  expect(shared[spot(10)]).toBeCloseTo(shared[spot(200)],1);
});
