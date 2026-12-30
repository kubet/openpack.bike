import {expect,test} from "bun:test";
import {BufferGeometry,Float32BufferAttribute,Mesh,MeshBasicMaterial,Raycaster,Vector3} from "three";
import {BuildingKind,FortPart,RoadKind,RoofShape,ROUTE_WORLD_VERSION,ROUTE_WORLD_ATTRIBUTION,type WorldBuilding,type RouteWorld} from "@shared/routeWorld";
import {BuildingPassages} from "./buildingPassages";
import {addBox,MeshBuilder,WorldField} from "./worldField";

test("mapped passages open both facades without removing the building above or extending into the street",()=>{
  for(const angle of [0,.6]){
    const c=Math.cos(angle),s=Math.sin(angle),point=(x:number,z:number)=>[x*c-z*s,x*s+z*c];
    const b:WorldBuilding={kind:BuildingKind.House,height:8,roof:RoofShape.Flat,seed:1,ring:[[-8,-6],[8,-6],[8,6],[-8,6]].flatMap(([x,z])=>point(x,z))};
    const p=new BuildingPassages([{kind:RoadKind.Service,width:3.6,tunnel:1,pts:[...point(0,-10),...point(0,10)]}]),open=p.forBuilding(b,()=>0),out=new MeshBuilder(true);
    addBox(out,0,0,-.5,8,8,6,angle,[.5,.5,.5],true);p.cut(out,0,open);p.lining(out,b,open);
    const geometry=new BufferGeometry();geometry.setAttribute("position",new Float32BufferAttribute(out.p,3));geometry.setIndex(out.i);
    const material=new MeshBasicMaterial(),mesh=new Mesh(geometry,material);mesh.updateMatrixWorld(true);
    const ray=(x:number,y:number)=>{const [ax,az]=point(x,-12),[bx,bz]=point(x,12);return new Raycaster(new Vector3(ax,y,az),new Vector3(bx-ax,0,bz-az).normalize(),0,24).intersectObject(mesh);};
    expect(ray(0,1.8)).toHaveLength(0);expect(ray(-1.5,1.8)).toHaveLength(0);expect(ray(1.5,1.8)).toHaveLength(0);
    expect(ray(0,4).length).toBeGreaterThan(0);expect(ray(4,1.8).length).toBeGreaterThan(0);
    expect(new Raycaster(new Vector3(0,1.8,0),new Vector3(0,1,0)).intersectObject(mesh)[0].point.y).toBeCloseTo(3.2,4);
    expect([...out.p,...out.n,...out.e!].every(Number.isFinite)).toBe(true);
    geometry.dispose();material.dispose();
  }
});

test("a mapped passage through a landmark is cut from its special geometry too",()=>{
  const b:WorldBuilding={kind:BuildingKind.House,height:10,roof:RoofShape.Flat,seed:1,fort:FortPart.Wall,ring:[20,20,40,20,40,40,20,40]};
  const world:RouteWorld={version:ROUTE_WORLD_VERSION,attribution:ROUTE_WORLD_ATTRIBUTION,bounds:{minX:0,minZ:0,maxX:512,maxZ:512},roads:[],rails:[],waterways:[],water:[],areas:[],buildings:[b],tunnels:[{kind:RoadKind.Service,width:4,tunnel:1,pts:[30,15,30,45]}]};
  const layers=new WorldField(world,()=>0).meshes(0,0,512,()=>0,()=>[0,1,0],()=>false);
  for(const m of [layers.buildings,layers.buildingDetails,layers.structures])if(m){
    const g=new BufferGeometry();g.setAttribute("position",new Float32BufferAttribute(m.positions,3));g.setIndex(Array.from(m.indices!));
    const material=new MeshBasicMaterial(),mesh=new Mesh(g,material);mesh.updateMatrixWorld();
    expect(new Raycaster(new Vector3(30,1.8,10),new Vector3(0,0,1),0,40).intersectObject(mesh)).toHaveLength(0);
    g.dispose();material.dispose();
  }
});
