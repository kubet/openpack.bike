import {expect,test} from "bun:test";
import {buildingGround} from "./buildingGround";

test("building seating ignores a raised corner, keeps level floors and clears the uphill ground",()=>{
  const ring=[0,0,24,0,24,24,0,24],hill=(x:number,z:number)=>6*Math.max(0,1-Math.hypot(x-24,z-24)/5);
  const g=buildingGround(ring,hill,6);
  expect(g.floor).toBe(2);expect(g.min).toBe(0);expect(g.floor+6).toBeGreaterThan(g.max);
  const flat=buildingGround(ring,()=>11,6);expect(flat.floor).toBe(11);
  const slope=buildingGround(ring,(x,z)=>.05*x+.05*z,6);
  expect(Math.abs(slope.floor-1.2)).toBeLessThan(.41);expect(slope.floor).toBeLessThan(slope.max-1);
});
