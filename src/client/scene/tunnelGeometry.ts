import * as THREE from "three";
import type {TrackPath} from "../track";
import type {WorldBuilding} from "@shared/routeWorld";

export interface TunnelProfile {points:{x:number;y:number;z:number;dx:number;dz:number;roadHalf:number}[];half:number}
/** A mapped building passage already has its clipped walls, ceiling and floor
 * in BuildingPassages. Do not add a second freestanding shell through it. */
export function buildingOwnsTunnel(profile:TunnelProfile,buildings:readonly WorldBuilding[]):boolean{
  const inside=(x:number,z:number,ring:readonly number[])=>{let hit=false;for(let i=0,j=ring.length-2;i<ring.length;j=i,i+=2)if((ring[i+1]>z)!==(ring[j+1]>z)&&x<(ring[j]-ring[i])*(z-ring[i+1])/(ring[j+1]-ring[i+1])+ring[i])hit=!hit;return hit;};
  const points=profile.points.slice(1,-1);if(!points.length)return false;
  return buildings.some(b=>points.every(p=>inside(p.x,p.z,b.ring)&&!(b.holes??[]).some(h=>inside(p.x,p.z,h))));
}
/** The renderer and worker use the same swept footprint for walls, portals and planting. */
export function tunnelProfile(track:TrackPath,span:{start:number;end:number}):TunnelProfile{
  const steps=Math.max(1,Math.ceil((span.end-span.start)/4)),points:TunnelProfile["points"]=[];let half=2.5;
  for(let i=0;i<=steps;i++){
    const s=span.start+(span.end-span.start)*i/steps,p=track.positionAt(new THREE.Vector3(),s),t=track.tangentAt(new THREE.Vector3(),s),len=Math.hypot(t.x,t.z)||1,roadHalf=track.halfWidthAt(s);
    points.push({x:p.x,y:p.y,z:p.z,dx:t.x/len,dz:t.z/len,roadHalf});half=Math.max(half,roadHalf+.8);
  }
  return {points,half};
}

/** A mapped bore: open portals, a shaded vaulted interior and a solid cover. The road keeps
 * its fitted profile through it. All faces share one geometry/material, with no extra lights. */
export function tunnelGeometry(track:TrackPath,span:{start:number;end:number},masonry=false):THREE.BufferGeometry{
  const positions:number[]=[],colors:number[]=[],indices:number[]=[],sections:{inner:THREE.Vector3[];outer:THREE.Vector3[];floor:THREE.Vector3[]}[]=[];
  const stone=new THREE.Color(masonry?0xd2bf9c:0xb9b8b2),roof=new THREE.Color(masonry?0x70a448:0xa9a8a1);
  const {points,half}=tunnelProfile(track,span),steps=points.length-1,arches=12;
  const spring=3.2,rise=Math.min(3.2,half),top=spring+rise+.8,outerHalf=half+1.5;
  for(let i=0;i<=steps;i++){
    const p=points[i],point=(x:number,y:number)=>new THREE.Vector3(p.x-p.dz*x,p.y+y,p.z+p.dx*x);
    const inner=[point(-half,-.5)],outer=[point(-outerHalf,-.5)];
    for(let j=0;j<=arches;j++){const a=Math.PI*(1-j/arches);inner.push(point(Math.cos(a)*half,spring+Math.sin(a)*rise));outer.push(point(Math.cos(a)*outerHalf,top));}
    inner.push(point(half,-.5));outer.push(point(outerHalf,-.5));
    sections.push({inner,outer,floor:[point(-p.roadHalf,.025),point(-half,.025),point(half,.025),point(p.roadHalf,.025)]});
  }
  const quad=(a:THREE.Vector3,b:THREE.Vector3,c:THREE.Vector3,d:THREE.Vector3,color:THREE.Color)=>{
    const n=positions.length/3;for(const p of [a,b,c,d]){positions.push(p.x,p.y,p.z);colors.push(color.r,color.g,color.b);}indices.push(n,n+2,n+1,n,n+3,n+2);
  };
  for(let i=1;i<sections.length;i++){
    const a=sections[i-1],b=sections[i],depth=Math.min(i-.5,steps-i+.5)*4,shade=.55+.25*Math.exp(-depth/8);
    for(let j=1;j<a.inner.length;j++){
      quad(a.inner[j-1],a.inner[j],b.inner[j],b.inner[j-1],stone.clone().multiplyScalar(shade));
      quad(a.outer[j],a.outer[j-1],b.outer[j-1],b.outer[j],j>1&&j<a.inner.length-1?roof:stone);
    }
    for(const j of [0,2])quad(a.floor[j],a.floor[j+1],b.floor[j+1],b.floor[j],stone.clone().multiplyScalar(.65));
  }
  for(const end of [0,steps]){
    const s=sections[end];
    for(let j=1;j<s.inner.length;j++){
      const tint=stone.clone().multiplyScalar(j%2?.98:.92);
      if(end===0)quad(s.inner[j],s.inner[j-1],s.outer[j-1],s.outer[j],tint);
      else quad(s.inner[j-1],s.inner[j],s.outer[j],s.outer[j-1],tint);
    }
  }
  const geometry=new THREE.BufferGeometry();geometry.setAttribute("position",new THREE.Float32BufferAttribute(positions,3));geometry.setAttribute("color",new THREE.Float32BufferAttribute(colors,3));geometry.setIndex(indices);geometry.computeVertexNormals();geometry.computeBoundingSphere();
  return geometry;
}
