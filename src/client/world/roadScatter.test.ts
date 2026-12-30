import {expect,test} from "bun:test";
import {clearRoadScatter} from "./vegetation";
import {addVectorPolygon,VectorPacker,Surface} from "./vectorRoads";
import type {WorldScatterPlan} from "../../terrain/scatter/worldScatter";

test("finished junction asphalt and cycleways clear every planting pass while keeping lawn trees",()=>{
  const pack=new VectorPacker(512);
  addVectorPolygon(pack,[100,100,110,100,110,110,100,110],Surface.Carriageway);
  addVectorPolygon(pack,[120,100,123,100,123,110,120,110],Surface.Cycleway);
  const record=(x:number,z:number)=>[x+512,0,z-512,0,1,1,1,1];
  const plan:WorldScatterPlan={batches:{streetTree:Float32Array.from([...record(105,105),...record(115,105),...record(121,105)]),lamp:Float32Array.from(record(106,106))},instances:4,regions:{}};
  clearRoadScatter(plan,pack.pack().data,512,-512,()=>Infinity);
  expect(plan.instances).toBe(1);expect(plan.batches.streetTree![0]).toBe(627);expect(plan.batches.lamp!.length).toBe(0);
});
