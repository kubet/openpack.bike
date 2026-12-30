import type {WorldBuilding,WorldLine} from "@shared/routeWorld";
import {earcut} from "./earcut";
import type {MeshBuilder} from "./worldField";

type Plane=[number,number,number,number];
type Vertex=number[]; // position, normal, colour, optional material coordinates
interface Passage {planes:Plane[];corners:Vertex[];dx:number;dz:number}
const distance=(v:Vertex,p:Plane)=>v[0]*p[0]+v[1]*p[1]+v[2]*p[2]+p[3];
function clip(poly:Vertex[],p:Plane,sign=1):Vertex[]{
  const out:Vertex[]=[];
  for(let i=0;i<poly.length;i++){
    const a=poly[i],b=poly[(i+1)%poly.length],da=distance(a,p)*sign,db=distance(b,p)*sign;
    if(da>=0)out.push(a);
    if(da*db<0){const t=da/(da-db);out.push(a.map((v,k)=>v+(b[k]-v)*t));}
  }
  return out;
}
function emit(out:MeshBuilder,poly:Vertex[]){
  if(poly.length<3)return;
  const ids=poly.map(v=>out.vertex(v[0],v[1],v[2],v[3],v[4],v[5],v[6],v[7],v[8],v[9],v[10],v[11]));
  for(let i=1;i+1<ids.length;i++){
    const a=poly[0],b=poly[i],c=poly[i+1],u=[b[0]-a[0],b[1]-a[1],b[2]-a[2]],v=[c[0]-a[0],c[1]-a[1],c[2]-a[2]];
    if(Math.hypot(u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0])>1e-7)out.tri(ids[0],ids[i],ids[i+1]);
  }
}

/** Cut only explicitly mapped passages through a footprint. The building remains above
 * and beside the opening; the lining is clipped to that footprint, never into the street. */
export class BuildingPassages {
  private readonly roads:{road:WorldLine;minX:number;minZ:number;maxX:number;maxZ:number}[];
  constructor(roads:readonly WorldLine[]){
    this.roads=roads.filter(r=>r.tunnel===1).map(road=>{
      const xs=road.pts.filter((_,i)=>i%2===0),zs=road.pts.filter((_,i)=>i%2===1),w=road.width/2;
      return {road,minX:Math.min(...xs)-w,minZ:Math.min(...zs)-w,maxX:Math.max(...xs)+w,maxZ:Math.max(...zs)+w};
    });
  }
  forBuilding(b:WorldBuilding,ground:(x:number,z:number)=>number):Passage[]{
    const xs=b.ring.filter((_,i)=>i%2===0),zs=b.ring.filter((_,i)=>i%2===1),minX=Math.min(...xs),maxX=Math.max(...xs),minZ=Math.min(...zs),maxZ=Math.max(...zs),out:Passage[]=[];
    for(const r of this.roads){
      if(r.maxX<minX||r.minX>maxX||r.maxZ<minZ||r.minZ>maxZ)continue;
      const p=r.road.pts,half=r.road.width/2+.15;
      for(let i=2;i<p.length;i+=2){
        const ax=p[i-2],az=p[i-1],bx=p[i],bz=p[i+1],len=Math.hypot(bx-ax,bz-az);if(len<.1)continue;
        if(Math.max(ax,bx)+half<minX||Math.min(ax,bx)-half>maxX||Math.max(az,bz)+half<minZ||Math.min(az,bz)-half>maxZ)continue;
        const dx=(bx-ax)/len,dz=(bz-az)/len,nx=-dz,nz=dx,ay=ground(ax,az),by=ground(bx,bz),slope=(by-ay)/len,base=ay-slope*(dx*ax+dz*az);
        const planes:Plane[]=[[dx,0,dz,-dx*ax-dz*az+.1],[-dx,0,-dz,dx*bx+dz*bz+.1],[nx,0,nz,half-nx*ax-nz*az],[-nx,0,-nz,half+nx*ax+nz*az],[-slope*dx,1,-slope*dz,-base+.8],[slope*dx,-1,slope*dz,base+3.2]];
        const corners=[[ax+nx*half,ay,az+nz*half],[bx+nx*half,by,bz+nz*half],[bx-nx*half,by,bz-nz*half],[ax-nx*half,ay,az-nz*half]];
        out.push({planes,corners,dx,dz});
      }
    }
    return out;
  }
  /** Only this building's newly emitted triangles; preserve existing facade attributes. */
  cut(out:MeshBuilder,from:number,passages:Passage[]){
    if(!passages.length)return;
    const indices=out.i.splice(from),vertex=(i:number)=>[...out.p.slice(i*3,i*3+3),...out.n.slice(i*3,i*3+3),...out.c.slice(i*3,i*3+3),...(out.e?.slice(i*3,i*3+3)??[])];
    for(let k=0;k<indices.length;k+=3){
      const ids=indices.slice(k,k+3),tri=ids.map(vertex),cuts=passages.filter(p=>!p.planes.some(plane=>tri.every(v=>distance(v,plane)<0)));
      if(!cuts.length){out.i.push(...ids);continue;}
      let pieces=[tri];
      for(const passage of cuts){
        const next:Vertex[][]=[];
        for(const poly of pieces){
          if(passage.planes.some(p=>poly.every(v=>distance(v,p)<0))){next.push(poly);continue;}
          let inside=poly;
          for(const plane of passage.planes){const outside=clip(inside,plane,-1);if(outside.length>=3)next.push(outside);inside=clip(inside,plane);if(inside.length<3)break;}
        }
        pieces=next;
      }
      for(const poly of pieces)emit(out,poly);
    }
  }
  lining(out:MeshBuilder,b:WorldBuilding,passages:Passage[]){
    if(!passages.length)return;
    const xy=[...b.ring],holes:number[]=[];for(const h of b.holes??[]){holes.push(xy.length/2);xy.push(...h);}
    const tris=earcut(xy,holes),regions:Plane[][]=[];
    for(let i=0;i<tris.length;i+=3){
      const ids=tris.slice(i,i+3),area=ids.reduce((s,j,k)=>{const l=ids[(k+1)%3];return s+xy[j*2]*xy[l*2+1]-xy[l*2]*xy[j*2+1]},0),sign=area>0?1:-1;
      regions.push(ids.map((j,k)=>{const l=ids[(k+1)%3],dx=xy[l*2]-xy[j*2],dz=xy[l*2+1]-xy[j*2+1];return [-dz*sign,0,dx*sign,(dz*xy[j*2]-dx*xy[j*2+1])*sign] as Plane;}));
    }
    for(const passage of passages){
      const p=passage.corners,top=p.map(v=>[v[0],v[1]+3.2,v[2]]),floor=p.map(v=>[v[0],v[1]+.025,v[2]]);
      const faces=[{v:[floor[3],floor[2],floor[1],floor[0]],n:[0,1,0],c:.12},{v:[top[0],top[1],top[2],top[3]],n:[0,-1,0],c:.23},{v:[p[0],p[1],top[1],top[0]],n:[passage.dz,0,-passage.dx],c:.3},{v:[p[2],p[3],top[3],top[2]],n:[-passage.dz,0,passage.dx],c:.3}];
      for(const face of faces){
        let poly=face.v.map(v=>[...v,...face.n,face.c,face.c,face.c]);
        const a=poly[0],c=poly[1],d=poly[2],u=[c[0]-a[0],c[1]-a[1],c[2]-a[2]],v=[d[0]-a[0],d[1]-a[1],d[2]-a[2]];
        if((u[1]*v[2]-u[2]*v[1])*face.n[0]+(u[2]*v[0]-u[0]*v[2])*face.n[1]+(u[0]*v[1]-u[1]*v[0])*face.n[2]<0)poly.reverse();
        for(const planes of regions){let part=poly;for(const plane of planes)part=clip(part,plane);emit(out,part);}
      }
    }
  }
}
