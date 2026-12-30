import {expect,test} from "bun:test";
import {SurfaceJoins} from "./surfaceJoins";
import {TerrainSurface} from "../scene/terrainSurface";

test("a diagonal ribbon handoff lies on the actual terrain triangles across its full width",()=>{
  const join={x:33,z:29,y:4,tx:.6,tz:.8,grade:.12,half:4},field=new SurfaceJoins([join],8),heights=new Float32Array(81);
  for(let z=0;z<=8;z++)for(let x=0;x<=8;x++)heights[z*9+x]=field.height(x*8,z*8,-2);
  const surface=new TerrainSurface();surface.add({cx:0,cz:0,size:64,resolution:8,heights});
  for(let d=-join.half;d<=join.half;d+=.5)expect(surface.height(join.x+join.tz*d,join.z-join.tx*d)).toBeCloseTo(join.y,5);
  expect(field.height(join.x-join.tx*16,join.z-join.tz*16,-2)).toBe(-2);
  expect(field.height(join.x+join.tx*40,join.z+join.tz*40,-2)).toBe(-2);
});

test("handoff support keeps the adjoining lower path out of its grid footprint",()=>{
  const field=new SurfaceJoins([{x:33,z:29,y:8,tx:1,tz:0,grade:0,half:2}],8);
  // The end crosses x=32..40. The slab carries the road behind that cell;
  // raising another whole cell there would bank the lower path beside it.
  expect(field.height(32,24,2)).toBe(8);
  expect(field.height(24,24,2)).toBe(2);
  expect(field.height(24,32,2)).toBe(2);
});
