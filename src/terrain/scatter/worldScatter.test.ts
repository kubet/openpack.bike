import { expect, test } from "bun:test";
import { TerrainGen } from "../TerrainGen";
import { PolylineIndex, makeNearestRoadPoint } from "../../shared/PolylineIndex";
import { generateWorldScatter, regionAt, scatterSurface, SCATTER_STRIDE } from "./worldScatter";
import { recomputeChunkNormals } from "../../client/terrainPipeline";
import { worldAssetGeometry } from "../../client/scene/worldAssets";

const emptyRoad = new PolylineIndex([]);
function plane(cx=0,cz=0) {
  const data=new TerrainGen({seed:4,resolution:16,chunkSize:256}).generateChunk(cx,cz);
  for(let i=0;i<data.heights.length;i++) data.positions[i*3+1]=data.heights[i]=10;
  data.moisture.fill(.8);recomputeChunkNormals(data);return data;
}
test("surface sampling follows the rendered triangles, not a bilinear approximation",()=>{
  const data=plane();
  data.positions[(data.resolution+2)*3+1]=30;
  expect(scatterSurface(data,4,4).y).toBeCloseTo(10,6);
  expect(scatterSurface(data,12,12).y).toBeCloseTo(20,6);
});
test("regional scatter is deterministic, grounded, bounded and clear of roads and water",()=>{
  const data=plane();
  const road=new PolylineIndex([{x:128,y:10,z:-50},{x:128,y:10,z:300}]);
  const lake={x:60,z:70,radius:35,waterY:11};
  const plan=generateWorldScatter(data,road,[lake],"alpine",41,0);
  expect(plan.instances).toBeGreaterThan(50);
  expect(plan.instances).toBeLessThan(400);
  expect(plan).toEqual(generateWorldScatter(data,road,[lake],"alpine",41,0));
  expect(plan).not.toEqual(generateWorldScatter(data,road,[lake],"alpine",42,0));
  const nearest=makeNearestRoadPoint();
  for(const [kind,records] of Object.entries(plan.batches)) for(let i=0;i<records.length;i+=SCATTER_STRIDE){
    const [x,y,z]=records.subarray(i,i+3);
    expect(x>=0 && x<256 && z>=0 && z<256).toBe(true);
    expect(y).toBeCloseTo(scatterSurface(data,x,z).y-.035,4);
    const clearance=kind==="pine" || kind==="broadleaf"?15:kind==="grass" || kind==="reeds"?8:11;
    expect(road.nearest(x,z,nearest).distanceSq).toBeGreaterThanOrEqual(clearance**2-.001);
    expect(Math.hypot(x-lake.x,z-lake.z)).toBeGreaterThanOrEqual(lake.radius);
  }
  const other=generateWorldScatter(plane(1,0),emptyRoad,[],"alpine",41,0);
  for(const records of Object.values(other.batches)) for(let i=0;i<records.length;i+=SCATTER_STRIDE) expect(records[i]>=256 && records[i]<512).toBe(true);
});
test("dry and volcanic regions have distinct silhouettes within geometry budgets",()=>{
  const data=plane();
  for(const world of ["desert","sunset_dunes","volcanic"]){
    const plan=generateWorldScatter(data,emptyRoad,[],world,4,0);
    expect(plan.instances).toBeGreaterThan(0);
    expect(plan.batches.pine).toBeUndefined();expect(plan.batches.grass).toBeUndefined();
  }
  expect(regionAt("alpine",0,0,180,1,.5,Infinity,1)).toBe("snowline");
  expect(regionAt("fjord",0,0,10,1,.5,5,1)).toBe("shore");
  for(const kind of ["pine","broadleaf","cactus","deadTree","granite","sandstone","basalt","bush","dryBush","grass","reeds"] as const){
    const near=worldAssetGeometry(kind),far=worldAssetGeometry(kind,true);
    expect(near.attributes.position.count/3).toBeLessThan(400);
    expect(far.attributes.position.count).toBeLessThanOrEqual(near.attributes.position.count);
    expect(near.boundingBox!.min.y).toBeCloseTo(0,5);
    expect([...near.attributes.position.array].every(Number.isFinite)).toBe(true);
  }
});
test("a route's scenery zones: a forest closes in on the road, open keeps few trees, rocky strews boulders; no zone, no change",()=>{
  const data=plane();
  const road=new PolylineIndex([{x:128,y:10,z:-50},{x:128,y:10,z:300}]);
  const count=(plan:ReturnType<typeof generateWorldScatter>,kinds:string[])=>kinds.reduce((n,k)=>n+(plan.batches[k as keyof typeof plan.batches]?.length??0)/SCATTER_STRIDE,0);
  const none=generateWorldScatter(data,road,[],"alpine",41,0);
  const zoned=(zone:"forest"|"open"|"rocky")=>generateWorldScatter(data,road,[],"alpine",41,0,undefined,undefined,()=>zone);
  const trees=["pine","broadleaf"],forest=zoned("forest");
  expect(count(forest,trees)).toBeGreaterThan(3*count(none,trees));
  expect(count(zoned("open"),trees)).toBeLessThan(count(none,trees));
  expect(count(zoned("rocky"),["granite"])).toBeGreaterThan(2*count(none,["granite"]));
  // No zone anywhere: the scatter of a route without zones, record for record.
  expect(generateWorldScatter(data,road,[],"alpine",41,0,undefined,undefined,()=>null)).toEqual(none);
  // The forest stands back from the asphalt (11 m from the road's centre).
  const nearest=makeNearestRoadPoint();
  for(const kind of trees) { const r=forest.batches[kind as "pine"]; for(let i=0;r && i<r.length;i+=SCATTER_STRIDE) expect(road.nearest(r[i],r[i+2],nearest).distanceSq).toBeGreaterThanOrEqual(11*11-.001); }
});
