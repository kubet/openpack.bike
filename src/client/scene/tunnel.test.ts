import {expect,test} from "bun:test";
import * as THREE from "three";
import {TrackPath} from "../track";
import {buildingOwnsTunnel,tunnelGeometry,tunnelProfile} from "./tunnelGeometry";
import {BuildingKind,RoofShape} from "@shared/routeWorld";
import {TunnelGround} from "../world/tunnelGround";

test("a mapped tunnel has open portals and an inward-facing bore above the riding corridor",()=>{
  const track=new TrackPath([{x:0,y:0,z:0},{x:0,y:2,z:80}],80,false);
  const geometry=tunnelGeometry(track,{start:20,end:60}),mesh=new THREE.Mesh(geometry,new THREE.MeshBasicMaterial());
  mesh.updateMatrixWorld(true);
  for(const s of [21,30,40,50,59]){
    const p=track.positionAt(new THREE.Vector3(),s);p.y+=2;
    const up=new THREE.Raycaster(p,new THREE.Vector3(0,1,0)).intersectObject(mesh);
    expect(up.length).toBeGreaterThan(0);expect(up[0].distance).toBeGreaterThan(3);
    for(const dx of [-1,1])expect(new THREE.Raycaster(p,new THREE.Vector3(dx,0,0)).intersectObject(mesh)[0].distance).toBeGreaterThan(track.halfWidthAt(s));
  }
  const p=track.positionAt(new THREE.Vector3(),10);p.y+=1.8;
  expect(new THREE.Raycaster(p,track.tangentAt(new THREE.Vector3(),40),0,60).intersectObject(mesh)).toHaveLength(0);
  expect([...geometry.attributes.position.array,...geometry.attributes.normal.array].every(Number.isFinite)).toBe(true);
  geometry.dispose();
});

test("a building passage has one shell owner, and a courtyard is not a covered bore",()=>{
  const track=new TrackPath([{x:0,y:0,z:0},{x:0,y:0,z:80}],80,false),p=tunnelProfile(track,{start:20,end:40});
  const b={ring:[-10,19,10,19,10,41,-10,41],height:8,roof:RoofShape.Flat,kind:BuildingKind.House,seed:1};
  expect(buildingOwnsTunnel(p,[b])).toBe(true);
  expect(buildingOwnsTunnel(p,[{...b,holes:[[-5,25,5,25,5,35,-5,35]]}])).toBe(false);
  expect(buildingOwnsTunnel(p,[])).toBe(false);
});

test("terrain triangles cannot protrude through an oblique tunnel floor",()=>{
  const track=new TrackPath([{x:1,y:0,z:2},{x:61,y:3,z:82}],100,false),profile=tunnelProfile(track,{start:20,end:80}),ground=new TunnelGround([profile],8);
  for(const p of profile.points.slice(1,-1))for(const side of [-p.roadHalf,0,p.roadHalf]){
    const x=p.x-p.dz*side,z=p.z+p.dx*side,x0=Math.floor(x/8)*8,z0=Math.floor(z/8)*8,u=(x-x0)/8,v=(z-z0)/8;
    const h=(x:number,z:number)=>ground.height(x,z,20),a=h(x0,z0),b=h(x0+8,z0),c=h(x0,z0+8),d=h(x0+8,z0+8);
    const y=u+v<=1?a+(b-a)*u+(c-a)*v:d+(c-d)*(1-u)+(b-d)*(1-v);
    expect(y).toBeLessThan(p.y-.08);
  }
  expect(ground.height(200,200,20)).toBe(20);
});
