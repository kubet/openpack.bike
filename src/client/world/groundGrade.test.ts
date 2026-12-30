import {expect,test} from "bun:test";
import {GroundGrade,prepareGround} from "./groundGrade";
import {ElevationSampler,mercatorPixel,type ElevationTile,type RealTerrainData} from "@shared/realTerrain";
import type {RouteWorld} from "@shared/routeWorld";

test("urban roads and neighbouring land use one level instead of independent mounds",()=>{
  const ground=new GroundGrade((x,z)=>4+.6*Math.sin(x/13)+.4*Math.cos(z/17),()=>1);
  for(let x=-180;x<=180;x+=11)for(let z=-180;z<=180;z+=13){
    expect(Math.abs(ground.height(x,z)-4)).toBeLessThan(.06);
    expect(Math.abs(ground.level(x,z).y-4)).toBeLessThan(.06);
  }
});

test("a real plane remains a plane, and hills and nonurban terrain keep their relief",()=>{
  const plane=(x:number,z:number)=>7+x*.008-z*.004,flat=new GroundGrade(plane,()=>1);
  for(let x=-200;x<=200;x+=17)for(let z=-200;z<=200;z+=19)expect(flat.height(x,z)).toBeCloseTo(plane(x,z),10);
  const slope=(x:number,z:number)=>x*.15+z*.05+Math.sin(x/60),hill=new GroundGrade(slope,()=>1),rural=new GroundGrade(slope,()=>0);
  for(let x=-200;x<=200;x+=17){expect(hill.height(x,25)).toBe(slope(x,25));expect(rural.height(x,25)).toBe(slope(x,25));}
});

test("a riverbank beside a flat urban terrace cannot pull the terrace into a slope",()=>{
  const ground=new GroundGrade(x=>10-Math.min(12,Math.max(0,x-40)*.12),x=>Math.max(0,Math.min(1,(120-x)/80)));
  for(let x=-80;x<=0;x+=8){const p=ground.level(x,0);expect(Math.abs(p.y-10)).toBeLessThan(.15);expect(p.weight).toBeGreaterThan(.85);}
});

test("shared urban grading has no slope creases at spatial grid boundaries",()=>{
  const ground=new GroundGrade((x,z)=>3+.00002*x*x+.00001*z*z+.4*Math.sin(x/15),()=>1),eps=.001;
  for(const axis of [0,1])for(let k=-2;k<=2;k++)for(let along=-100;along<=100;along+=13){
    const h=(delta:number)=>axis===0?ground.height(k*64+delta,along):ground.height(along,k*64+delta);
    expect(Math.abs((h(eps)-h(0))/eps-(h(0)-h(-eps))/eps)).toBeLessThan(.00001);
  }
});

test("the scenery's ground and town follow the model the route was prepared on",()=>{
  // A hill 40 m high and about 1 km across at level 10 (153 m a pixel at lat 0).
  const zoom=10,c=mercatorPixel(0,0,zoom),tx=Math.floor(c.x/256),ty=Math.floor(c.y/256),tiles:ElevationTile[]=[],sigma=380/153;
  for(let y=ty-1;y<=ty+1;y++)for(let x=tx-1;x<=tx+1;x++)tiles.push({x,y,heights:Float32Array.from({length:65536},(_,i)=>{const px=x*256+i%256-c.x,py=y*256+Math.floor(i/256)-c.y;return 100+40*Math.exp(-(px*px+py*py)/(2*sigma*sigma));})});
  const world={bounds:{minX:-1,maxX:1,minZ:-1,maxZ:1},buildings:[]} as unknown as RouteWorld;
  const top=(ground:"dtm1"|"dtm2")=>{const g=prepareGround({reference:{latitude:0,longitude:0,projectionLatitude:0,elevationOrigin:0},manifest:{zoom,datum:100,ground},tiles} as unknown as RealTerrainData,world);return [g.elevation.heightAt(0,0),g.town!.heightAt(0,0)];};
  for(const h of top("dtm2"))expect(h).toBeGreaterThan(136);
  expect(top("dtm1")).toEqual([new ElevationSampler({latitude:0,longitude:0,projectionLatitude:0,elevationOrigin:0},zoom,tiles).ground("dtm1").heightAt(0,0),new ElevationSampler({latitude:0,longitude:0,projectionLatitude:0,elevationOrigin:0},zoom,tiles).opened(6).blurred(2).heightAt(0,0)]);
});
