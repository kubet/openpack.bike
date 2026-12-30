import {expect,test} from "bun:test";
import * as THREE from "three";
import {RoadKind,type WorldLine} from "@shared/routeWorld";
import {MappedTunnels} from "./tunnels";
import {TunnelGround} from "./tunnelGround";
import {MeshBuilder,type PreparedLine} from "./worldField";

const meshOf=(out:MeshBuilder)=>{
  const geometry=new THREE.BufferGeometry();geometry.setAttribute("position",new THREE.Float32BufferAttribute(out.p,3));geometry.setIndex(out.i);
  const mesh=new THREE.Mesh(geometry,new THREE.MeshBasicMaterial());mesh.updateMatrixWorld(true);return mesh;
};
const down=(mesh:THREE.Mesh,x:number,z:number)=>new THREE.Raycaster(new THREE.Vector3(x,500,z),new THREE.Vector3(0,-1,0)).intersectObject(mesh)[0]?.point.y;

test("mapped bores open at their portals with connected floors and inward walls; the hill stays over them",()=>{
  const road:WorldLine={kind:RoadKind.Trunk,width:10,tunnel:1,pts:[0,0,100,0]};
  const ground=(x:number)=>10+.04*x+12*Math.sin(Math.PI*Math.max(0,Math.min(100,x))/100);
  const tunnels=new MappedTunnels([road],[],ground,[]),out=new MeshBuilder();tunnels.build(out,()=>true);
  const mesh=meshOf(out);
  // The hill covers the roof from 24 m in at each end (the open stretches end in the dark there).
  expect(tunnels.bores[0].inner.map(i=>tunnels.bores[0].points[i].s)).toEqual([24,76]);
  for(const x of [0,1,20,80,99,100]){
    const floor=10+.04*x,p=new THREE.Vector3(x,floor+1.8,0);
    expect(new THREE.Raycaster(p,new THREE.Vector3(0,-1,0)).intersectObject(mesh)[0].point.y).toBeCloseTo(floor+.02,4);
    expect(tunnels.height(x,0,ground(x))).toBeLessThan(floor-.9);
    for(const z of [-1,1])expect(new THREE.Raycaster(p,new THREE.Vector3(0,0,z)).intersectObject(mesh)[0].distance).toBeGreaterThan(5);
  }
  // Looking in, each open stretch ends in a near-black wall lit from below (the sun never finds it).
  for(const end of [[-5,1],[105,-1]]){
    const [x0,dir]=end,hit=new THREE.Raycaster(new THREE.Vector3(x0,10+.04*x0+1.6,0),new THREE.Vector3(dir,.04*dir,0).normalize(),0,110).intersectObject(mesh)[0];
    expect(Math.abs(hit.point.x-50)).toBeCloseTo(26,0);
    const v=hit.face!.a;expect(out.n[v*3+1]).toBe(-1);expect(out.c[v*3]+out.c[v*3+1]+out.c[v*3+2]).toBeLessThan(.03);
  }
  expect(new THREE.Raycaster(new THREE.Vector3(10,12.4,0),new THREE.Vector3(0,1,0)).intersectObject(mesh)[0].distance).toBeGreaterThan(4);
  // A chunk holding the dark end but not the portal still draws it.
  const part=new MeshBuilder();tunnels.build(part,x=>x>=12&&x<50);const partMesh=meshOf(part);
  expect(new THREE.Raycaster(new THREE.Vector3(-5,10-.2+1.6,0),new THREE.Vector3(1,.04,0).normalize(),0,110).intersectObject(partMesh)[0].point.x).toBeCloseTo(24,0);
  partMesh.geometry.dispose();partMesh.material.dispose();
  // Past the dark end the roof sinks onto the ground over the cut's 12 m fade (no crease), always
  // above the cut ground; under the hill the ground is the hill's, and nothing is drawn over it.
  for(const x of [26,28,30,32,34,35.5,64.5,66,70,74]){const y=down(mesh,x,0)!;expect(y).toBeGreaterThan(tunnels.height(x,0,ground(x))+.05);expect(y).toBeLessThan(Math.max(ground(x),10+.04*x+7.1)+.01);}
  for(const x of [36,64])expect(down(mesh,x,0)!).toBeCloseTo(ground(x),2);
  for(const x of [36.5,50,63.5])expect(down(mesh,x,0)).toBeUndefined();
  expect(tunnels.height(50,0,ground(50))).toBe(ground(50));
  expect(tunnels.height(50,80,30)).toBe(30);
  expect([...out.p,...out.n].every(Number.isFinite)).toBe(true);
  // No tag means no guessed bore; a ridden bore is already owned by its renderer.
  expect(new MappedTunnels([{...road,tunnel:undefined}],[],ground,[]).bores).toHaveLength(0);
  expect(new MappedTunnels([road],[],()=>0,[]).bores).toHaveLength(0);
  expect(new MappedTunnels([{...road,kind:RoadKind.Service}],[],ground,[],()=>true).bores).toHaveLength(0);
  expect(new MappedTunnels([road],[],ground,[{half:6,points:[{x:0,z:0,y:10,dx:1,dz:0,roadHalf:5}]}]).bores).toHaveLength(0);
  mesh.geometry.dispose();mesh.material.dispose();
});

test("the ride over a mapped bore keeps its road's ground; a ride through a tunnel keeps its floor",()=>{
  // A 200 m bore under a 30 m hill (floor 10 m), and a ridden one beside it at z = 300.
  const road:WorldLine={kind:RoadKind.Trunk,width:10,tunnel:1,pts:[0,0,200,0]},ridden:WorldLine={...road,pts:[0,300,200,300]};
  const ground=(x:number)=>10+30*Math.sin(Math.PI*Math.max(0,Math.min(200,x))/200);
  const profile={half:6,points:Array.from({length:41},(_,i)=>({x:i*5,z:300,y:10,dx:1,dz:0,roadHalf:5}))};
  // The ride crosses over the hill at x = 100 (30 m above the floor), and again 8 m inside the far
  // portal, 3.8 m above the floor (below the bore's roof); it rides through the other bore.
  const ride=(x:number,z:number)=>{
    if(Math.abs(z-300)<60)return {y:10,d:Math.abs(z-300),half:3};
    if(Math.abs(z)>=60)return null;
    const c=Math.abs(x-100)<Math.abs(x-192)?100:192;return {y:ground(c),d:Math.abs(x-c),half:3};
  };
  const tunnels=new MappedTunnels([road,ridden],[],ground,[profile],()=>false,ride),beds=new TunnelGround([profile],8);
  const surface=(x:number,z:number)=>beds.height(x,z,tunnels.height(x,z,ground(x)));
  expect(tunnels.bores).toHaveLength(1);
  // Under the ride the ground is its road's.
  for(const z of [-6,-3,0,3,6])expect(Math.abs(surface(100,z)-ground(100))).toBeLessThan(.01);
  for(const x of [188,190,192,194,196])for(const z of [-3,0,3])expect(Math.abs(surface(x,z)-ground(x))).toBeLessThan(.01);
  // The near portal still opens; the far one, with the ride across its mouth, stays shut.
  expect(tunnels.bores[0].inner[1]).toBe(-1);
  expect(surface(5,0)).toBeLessThan(9.1);
  // Riding through the other bore, the ride keeps its floor under the hill.
  for(const x of [20,60,100,140,180])expect(surface(x,300)).toBeCloseTo(10-.12,5);
});

test("an open stretch keeps its whole footprint off the ride: it ends short of it, or the portal stays shut",()=>{
  // Low ground for the last 80 m (a cut-and-cover approach), a hill before it.
  const road:WorldLine={kind:RoadKind.Trunk,width:10,tunnel:1,pts:[0,0,200,0]};
  const ground=(x:number)=>10+25*Math.sin(Math.PI*Math.max(0,Math.min(120,x))/120);
  const crossing=(c:number,y:number,deck=false)=>(x:number,z:number)=>Math.abs(z)<60?{y,d:Math.abs(x-c),half:3,deck}:null;
  // The ride crosses the approach 50 m inside the far portal: the mouth stays, its stretch (cut,
  // roof and their fade) ending short of the ride; on its deck the ride changes nothing.
  const t=new MappedTunnels([road],[],ground,[],()=>false,crossing(150,10)),b=t.bores[0];
  expect(b.points[b.inner[1]].s).toBe(180);
  for(const x of [146,150,154])for(const z of [-6,0,6])expect(t.height(x,z,ground(x))).toBe(ground(x));
  expect(t.height(198,0,ground(198))).toBeLessThan(9.1);
  const out=new MeshBuilder();t.build(out,()=>true);const mesh=meshOf(out);
  for(const x of [147,150,153])expect(down(mesh,x,0)).toBeUndefined();
  expect(down(mesh,195,0)).toBeGreaterThan(16);
  mesh.geometry.dispose();mesh.material.dispose();
  const onDeck=new MappedTunnels([road],[],ground,[],()=>false,crossing(150,10,true)).bores[0];
  expect(onDeck.points[onDeck.inner[1]].s).toBe(108);
  // The ride beside the bore, or across the cut in front of a portal on an embankment: its road's
  // ground is never lowered (the cut reaches half + 8 m to the side and 12 m out of the portal).
  const hill=(x:number)=>10+30*Math.sin(Math.PI*Math.max(0,Math.min(200,x))/200);
  for(const off of [5,7,9,11,13,15,17,19,21,25]){
    const beside=new MappedTunnels([road],[],hill,[],()=>false,(x,z)=>Math.abs(z-off)<30?{y:hill(x),d:Math.abs(z-off),half:3}:null);
    for(let x=-12;x<=212;x+=1)for(const dz of [-3,0,3])expect(hill(x)-beside.height(x,off+dz,hill(x))).toBeLessThan(.01);
  }
  for(const c of [-12,-6,-2,2,6]){
    const bank=(x:number)=>Math.abs(x-c)<6?Math.max(16,hill(x)):hill(x);
    const across=new MappedTunnels([road],[],bank,[],()=>false,crossing(c,16));
    for(const dx of [-3,0,3])for(const z of [-6,-2,0,2,6])expect(across.height(c+dx,z,bank(c+dx))).toBe(bank(c+dx));
  }
  // A mapped deck ending at a cliff: the portal is under the hill at once, and still opens a segment.
  const cliff=(x:number)=>x<-8?0:25,deck={kind:RoadKind.Trunk,width:10,bridge:true,unpaved:false,rail:false,x:new Float32Array([-60,0]),z:new Float32Array([0,0]),y:new Float32Array([10,10]),box:{minX:-60,minZ:0,maxX:0,maxZ:0}} as PreparedLine;
  const cut=new MappedTunnels([road],[deck],cliff,[]);
  expect(cut.bores[0].inner[0]).toBe(1);
  expect(cut.height(2,0,25)).toBeLessThan(10+15*2/200-.9);
  const face=new MeshBuilder();cut.build(face,()=>true);expect(face.i.length).toBeGreaterThan(0);
});

test("where a roof ends on the hill, a grass skirt hangs from its edge to a metre under the floor",()=>{
  // The drawn ground's 8 m triangles still dip into the cut there: looking back from under the hill,
  // every line under a roof's end meets the skirt, a grass face turned to the eye.
  const road:WorldLine={kind:RoadKind.Trunk,width:10,tunnel:1,pts:[0,0,100,0]};
  const ground=(x:number)=>10+.04*x+12*Math.sin(Math.PI*Math.max(0,Math.min(100,x))/100);
  const tunnels=new MappedTunnels([road],[],ground,[]),out=new MeshBuilder();tunnels.build(out,()=>true);
  const mesh=meshOf(out),outer=tunnels.bores[0].outer,roof=new THREE.Raycaster(new THREE.Vector3(30,500,0),new THREE.Vector3(0,-1,0)).intersectObject(mesh)[0].face!.a;
  for(const [end,dir] of [[36,-1],[64,1]])for(const z of [-outer+.5,-5,0,5,outer-.5])for(let y=10+.04*end-.9;y<ground(end)-.05;y+=1.5){
    const hit=new THREE.Raycaster(new THREE.Vector3(50,y,z),new THREE.Vector3(dir,0,0)).intersectObject(mesh)[0],v=hit.face!.a;
    expect(hit.point.x).toBeCloseTo(end,4);expect(out.n[v*3]).toBe(-dir);
    for(const k of [0,1,2])expect(out.c[v*3+k]).toBe(out.c[roof*3+k]);
  }
  // Drawn once across a chunk seam; on a bank the skirt never stands above the roof's edge.
  const split=[(x:number)=>36>x,(x:number)=>x>=36].map(owns=>{const b=new MeshBuilder();tunnels.build(b,owns);return b.i.length;});
  expect(split[0]+split[1]).toBe(out.i.length);
  const bank=(x:number,z:number)=>ground(x)-(z>8?20:0),banked=new MappedTunnels([road],[],bank,[]),b=new MeshBuilder();banked.build(b,()=>true);
  const bankMesh=meshOf(b);let skirt=0;
  for(let v=0;v<b.p.length/3;v++)if(b.n[v*3+1]===0&&Math.abs(b.n[v*3])===1&&b.p[v*3]>1&&b.p[v*3]<99){
    skirt++;const [x,y,z]=[b.p[v*3],b.p[v*3+1],b.p[v*3+2]],edge=down(bankMesh,x+(x<50?-.01:.01),z*.999)!;
    expect(y).toBeLessThanOrEqual(edge+.05);expect(y).toBeGreaterThanOrEqual(Math.min(10+.04*x-1,edge-.05)-1e-6);
  }
  expect(skirt).toBeGreaterThan(0);
  mesh.geometry.dispose();mesh.material.dispose();bankMesh.geometry.dispose();bankMesh.material.dispose();
});

test("a ride passing beside an open stretch keeps the roof's grass off its asphalt",()=>{
  // The roof reaches half + 10 m to the side: a ride's asphalt within that keeps the portal shut.
  const road:WorldLine={kind:RoadKind.Trunk,width:10,tunnel:1,pts:[0,0,200,0]};
  const hill=(x:number)=>10+30*Math.sin(Math.PI*Math.max(0,Math.min(200,x))/200);
  for(const off of [16.7,17.5,18.5]){
    const ride=(x:number,z:number)=>Math.abs(z-off)<30&&x>-40&&x<60?{y:hill(x),d:Math.abs(z-off),half:3}:null;
    const t=new MappedTunnels([road],[],hill,[],()=>false,ride),out=new MeshBuilder();t.build(out,()=>true);const mesh=meshOf(out);
    expect(t.bores[0].inner[1]).toBeGreaterThan(0);
    for(let x=-10;x<=40;x+=.5)for(let u=-3;u<=3;u+=.5){const y=down(mesh,x,off+u);if(y!==undefined)expect(y-hill(x)).toBeLessThan(.02);}
    mesh.geometry.dispose();mesh.material.dispose();
  }
});
