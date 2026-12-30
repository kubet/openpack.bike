import { expect, test } from "bun:test";
import * as THREE from "three";
import { TrackPath } from "../track";
import { buildRoadRibbonChunks, buildRoadShoulderChunks, roadSections } from "./roadGeometry";
import { roadConformedHeight, ROAD_PROFILE } from "@shared/roadProfile";

const points = [{ x:0,y:0,z:0 },{ x:180,y:15,z:0 },{ x:180,y:25,z:180 },{ x:0,y:10,z:180 }];
test("server-length stationing wraps and chunked ribbons share positions and UV phase", () => {
  const track = new TrackPath(points, 950);
  const origin = track.positionAt(new THREE.Vector3(),0);
  expect(track.positionAt(new THREE.Vector3(),track.length).distanceTo(origin)).toBeLessThan(1e-8);
  expect(track.positionAt(new THREE.Vector3(),track.length+.5).distanceTo(track.positionAt(new THREE.Vector3(),.5))).toBeLessThan(1e-8);
  const chunks = buildRoadRibbonChunks(track,4.5,.02);
  expect(chunks.length).toBe(2);
  const end = chunks[0].attributes.position.count-2;
  for (let side=0; side<2; side++) {
    const a = new THREE.Vector3().fromBufferAttribute(chunks[0].attributes.position,end+side);
    const b = new THREE.Vector3().fromBufferAttribute(chunks[1].attributes.position,side);
    expect(a.distanceTo(b)).toBeLessThan(1e-5);
    expect(chunks[0].attributes.uv.getY(end+side)).toBeCloseTo(chunks[1].attributes.uv.getY(side),5);
  }
  chunks.forEach(geometry=>geometry.dispose());
});

test("long roads have bounded cullable sections instead of million-triangle marking meshes", () => {
  const sections = roadSections(100000);
  expect(sections.length).toBe(200);
  expect(sections.every(section=>section.segments<=250)).toBe(true);
  expect(sections.at(-1)!.end).toBe(100000);
});

test("open-route staging asphalt supports the whole bicycle without changing endpoint stationing",()=>{
  const track=new TrackPath([{x:0,y:0,z:0},{x:0,y:1,z:100},{x:0,y:2,z:200},{x:0,y:3,z:300}],300,false);
  const road=buildRoadRibbonChunks(track,4.5,.02);
  expect(road[0].boundingBox!.min.z).toBeLessThan(-11.9);
  expect(road.at(-1)!.boundingBox!.max.z).toBeGreaterThan(305.9);
  expect(track.positionAt(new THREE.Vector3(),-8).z).toBe(0);
  expect(track.positionAt(new THREE.Vector3(),400).z).toBe(300);
  expect(track.terrainSupportPoints()[0].z).toBeLessThan(-11.9);
  road.forEach(g=>g.dispose());
});

test("verges weld at the lap seam and become continuous bridge shoulders",()=>{
  const track=new TrackPath(points,950),chunks=buildRoadShoulderChunks(track,.02);
  const first=chunks[0],last=chunks.at(-1)!;
  for(let side=0;side<2;side++) for(let edge=0;edge<3;edge++){
    const a=new THREE.Vector3().fromBufferAttribute(first.attributes.position,side*first.attributes.position.count/2+edge);
    const b=new THREE.Vector3().fromBufferAttribute(last.attributes.position,(side+1)*last.attributes.position.count/2-3+edge);
    expect(a.distanceTo(b)).toBeLessThan(1e-5);
  }
  const bridges=buildRoadShoulderChunks(track,.02,[{start:0,end:track.length}]);
  expect(bridges.every(g=>g.index!.count>0)).toBe(true);
  expect(bridges.every(g=>Array.from({length:g.attributes.color.count},(_,i)=>g.attributes.color.getW(i)).every(alpha=>alpha===1))).toBe(true);
  [...chunks,...bridges].forEach(g=>g.dispose());
  for(const d of [ROAD_PROFILE.bedHalf,ROAD_PROFILE.shoulderEnd,ROAD_PROFILE.safeCorridor,ROAD_PROFILE.featherEnd]){
    expect(Math.abs(roadConformedHeight(90,20,d-.0001)-roadConformedHeight(90,20,d+.0001))).toBeLessThan(.001);
  }
});
