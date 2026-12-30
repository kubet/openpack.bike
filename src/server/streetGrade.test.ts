import {expect,test} from "bun:test";
import {existsSync} from "node:fs";
import {BufferGeometry,BufferAttribute,Mesh,MeshBasicMaterial,Raycaster,Vector3} from "three";
import {scatterSurface} from "../terrain/scatter/worldScatter";
import {loadOfflineRoute,startOfflineWorker} from "./chunkBench";
import type {TerrainStreamChunk} from "../client/terrainWorker";

const route=process.env.OPENPACK_COASTAL_ROUTE ?? "";
test.skipIf(!existsSync(`maps/imported/${route}.json`))("coastal crossings keep the rendered street section planar through a real climb",async()=>{
  const fixture=await loadOfflineRoute(route);if(!fixture)throw new Error("Prepared coastal route has missing terrain/world data");
  const worker=startOfflineWorker(fixture.init),chunks=new Map<string,TerrainStreamChunk>();
  const height=async(x:number,z:number)=>{
    const cx=Math.floor(x/512),cz=Math.floor(z/512),key=`${cx},${cz}`;
    if(!chunks.has(key))chunks.set(key,(await worker.chunk(cx,cz)).data);
    return scatterSurface(chunks.get(key)!,x,z).y;
  };
  try{
    for(const [start,end]of [[280,400],[600,700]])for(let s=start;s<=end;s+=2){
      const track=fixture.track,p=track.positionAt(new Vector3(),s),t=track.tangentAt(new Vector3(),s),l=Math.hypot(t.x,t.z),half=track.halfWidthAt(s),ys=[];
      for(const d of [-half,-half/2,0,half/2,half])ys.push(await height(p.x+t.z/l*d,p.z-t.x/l*d));
      const at=`station ${s}`;
      expect(Math.abs(ys[4]-ys[0]),`${at} crossfall`).toBeLessThan(.22);
      expect(Math.abs(ys[2]-(ys[0]+ys[4])/2),`${at} ridge`).toBeLessThan(.1);
      expect(Math.max(...ys.map(y=>Math.abs(y-p.y))),`${at} support across both lanes`).toBeLessThan(.3);
      expect(Math.abs(t.y/l),`${at} grade spike`).toBeLessThan(.22);
    }
    expect(fixture.track.positionAt(new Vector3(),400).y-fixture.track.positionAt(new Vector3(),280).y).toBeGreaterThan(14);
  }finally{worker.stop();}
},60000);

const town=process.env.OPENPACK_TOWN_ROUTE ?? "";
test.skipIf(!existsSync(`maps/imported/${town}.json`))("parallel cycleway and separately mapped footways keep flat full-width beds",async()=>{
  const fixture=await loadOfflineRoute(town);if(!fixture)throw new Error("Prepared town route has missing terrain/world data");
  const worker=startOfflineWorker(fixture.init),chunks=new Map<string,TerrainStreamChunk>();
  const height=async(x:number,z:number)=>{
    const cx=Math.floor(x/512),cz=Math.floor(z/512),key=`${cx},${cz}`;
    if(!chunks.has(key))chunks.set(key,(await worker.chunk(cx,cz)).data);
    return scatterSurface(chunks.get(key)!,x,z).y;
  };
  try{
    // Complete mapped bands beside the boulevard, sampled at one-metre steps.
    // These had 6–9% transverse slopes despite the shared urban grade.
    for(const id of [5085,20229,5922,3909]){
      const road=fixture.init.routeWorld!.roads[id];
      for(let j=2;j<road.pts.length;j+=2){
        const ax=road.pts[j-2],az=road.pts[j-1],dx=road.pts[j]-ax,dz=road.pts[j+1]-az,l=Math.hypot(dx,dz),half=road.width/2;
        for(let s=0;s<=l;s++){
          const x=ax+dx*s/l,z=az+dz*s/l,a=await height(x+dz/l*half,z-dx/l*half),b=await height(x-dz/l*half,z+dx/l*half);
          expect(Math.abs(a-b)/road.width,`way ${id}, metre ${s}`).toBeLessThan(.025);
        }
      }
    }
    // The upper paths meet the bridge as separate narrow decks. Test their
    // actual triangles, not the lower terrain painted beneath them.
    const chunk=chunks.get("1,2")!,m=chunk.world!.roads!,geometry=new BufferGeometry();
    geometry.setAttribute("position",new BufferAttribute(m.positions,3));geometry.setIndex(new BufferAttribute(m.indices!,1));
    const material=new MeshBasicMaterial(),mesh=new Mesh(geometry,material);mesh.updateMatrixWorld();
    try{for(const id of [5038,4911]){
      const road=fixture.init.routeWorld!.roads[id],pts=road.pts,st=[0];for(let i=2;i<pts.length;i+=2)st.push(st.at(-1)!+Math.hypot(pts[i]-pts[i-2],pts[i+1]-pts[i-1]));
      let previous:number|undefined;
      for(let s=st.at(-1)!-20;s<st.at(-1)!-.1;s++){
        let j=1;while(st[j]<s)j++;const t=(s-st[j-1])/(st[j]-st[j-1]),x=pts[j*2-2]+(pts[j*2]-pts[j*2-2])*t,z=pts[j*2-1]+(pts[j*2+1]-pts[j*2-1])*t;
        const hit=new Raycaster(new Vector3(x,30,z),new Vector3(0,-1,0)).intersectObject(mesh)[0];
        expect(hit,`upper path ${id}, station ${s}`).toBeDefined();
        const y=hit.point.y;expect(y).toBeGreaterThan(8);expect(y).toBeLessThan(10.05);
        if(previous!==undefined){expect(y-previous).toBeGreaterThan(-.02);expect(y-previous).toBeLessThan(.15);}previous=y;
      }
    }}finally{geometry.dispose();material.dispose();}
  }finally{worker.stop();}
},60000);
