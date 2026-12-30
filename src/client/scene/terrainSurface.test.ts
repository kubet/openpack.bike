import {expect,test} from "bun:test";
import {TerrainSurface} from "./terrainSurface";

test("riding support follows the rendered triangle rather than a bilinear patch",()=>{
  const surface=new TerrainSurface(),chunk={cx:0,cz:0,size:8,resolution:1,heights:new Float32Array([0,0,0,8])};
  surface.add(chunk);
  expect(surface.height(2,2)).toBe(0);
  expect(surface.height(6,6)).toBe(4);
  expect(surface.height(4,4)).toBe(0);
  surface.remove(chunk);expect(surface.height(2,2)).toBeUndefined();
});

test("streamed borders and replacement chunks keep the currently attached surface",()=>{
  const surface=new TerrainSurface(),left={cx:-1,cz:0,size:8,resolution:1,heights:new Float32Array([0,1,0,1])},right={...left,cx:0,heights:new Float32Array([1,2,1,2])};
  surface.add(left);surface.add(right);
  expect(surface.height(-.0001,4)).toBeCloseTo(1,4);expect(surface.height(0,4)).toBe(1);
  const replacement={...right,heights:new Float32Array([2,3,2,3])};surface.add(replacement);surface.remove(right);
  expect(surface.height(0,4)).toBe(2);surface.remove(replacement);expect(surface.height(0,4)).toBeUndefined();
});

test("its version changes as chunks come and go, not when a stale chunk's removal is ignored",()=>{
  const surface=new TerrainSurface(),chunk={cx:0,cz:0,size:8,resolution:1,heights:new Float32Array(4)},start=surface.version;
  surface.add(chunk);expect(surface.version).toBe(start+1);
  surface.remove({...chunk});expect(surface.version).toBe(start+1);
  surface.remove(chunk);expect(surface.version).toBe(start+2);
});

test("the scatter of the chunks under a box, by kind",()=>{
  const surface=new TerrainSurface(),a={cx:0,cz:0,size:8,resolution:1,heights:new Float32Array(4),worldScatter:{batches:{pine:[1,0,1,0,1,1,1,1]}}},b={...a,cx:1,worldScatter:{batches:{lamp:[9,0,1,0,1,1,1,1]}}};
  surface.add(a);surface.add(b);
  expect(surface.scatter(0,0,7,7).map(([k])=>k)).toEqual(["pine"]);
  expect(surface.scatter(0,0,12,7).map(([k])=>k).sort()).toEqual(["lamp","pine"]);
});
