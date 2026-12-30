import {RoadKind,type WorldLine} from "@shared/routeWorld";
import type {TunnelProfile} from "../scene/tunnelGeometry";
import {SegmentGrid,type MeshBuilder,type PreparedLine} from "./worldField";

/** `sink`: how far the roof has come down onto the ground (0 over an open stretch, 1 at the end of
 *  the fade past it; absent: not drawn), `under` the ground beneath its arch while it sinks. */
type Point={x:number;y:number;z:number;dx:number;dz:number;s:number;left:number;right:number;roof:number;sink?:number;under?:number[]};
/** Each portal's open stretch ends at `inner` (a point index: where the hill first covers the
 *  roof, or short of the ride; -1: that portal stays shut). */
interface Bore {points:Point[];half:number;outer:number;length:number;aprons:{x:number;y:number;z:number;dx:number;dz:number;half:number}[][];inner:[number,number]}
/** The cut eases out over this much past an open stretch's inner end (m), under the roof. */
const FADE=12;
const ease=(t:number)=>{t=Math.max(0,Math.min(1,t));return t*t*(3-2*t);};
const tint=(hex:number):[number,number,number]=>[16,8,0].map(s=>{const v=((hex>>s)&255)/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}) as [number,number,number];
const STONE=tint(0xb9b8b2),DARK=tint(0x686864),GRASS=tint(0x709846),ASPHALT=tint(0x555555),DEPTH=tint(0x121211);
const ARCHES=10;

/** Only explicit map bores. Their floors join mapped deck ends; DEM hilltops never
 * become the road inside them. The roof replaces the small terrain strip cut for the opening. */
export class MappedTunnels {
  readonly bores:Bore[]=[];
  private grid=new SegmentGrid(40);
  private probe={edge:0,d:0,y:0,half:0,tag:0,t:0};
  constructor(mapped:readonly WorldLine[],lines:readonly PreparedLine[],ground:(x:number,z:number)=>number,ridden:readonly TunnelProfile[],inBuilding:(x:number,z:number)=>boolean=()=>false,ride?:(x:number,z:number)=>{y:number;d:number;half?:number;deck?:boolean}|null){
    // Every street's two ends in 4 m cells (line index × 2 + which end), made on the first bore:
    // a bore's end looked through all of a city's streets for one ending by it. Read in the
    // streets' order, so the nearest of two equally near ends is the same one it was.
    let ends:Map<number,number[]>|null=null;
    const cellKey=(cx:number,cz:number)=>(cx+524288)*1048576+(cz+524288);
    const nearEnds=(x:number,z:number):number[]=>{
      if(!ends){
        ends=new Map();
        lines.forEach((line,index)=>{for(const which of [0,1]){const end=which?line.x.length-1:0,ex=line.x[end],ez=line.z[end];if(!Number.isFinite(ex)||!Number.isFinite(ez))continue;const k=cellKey(Math.floor(ex/4),Math.floor(ez/4));let list=ends!.get(k);if(!list)ends!.set(k,list=[]);list.push(index*2+which);}});
      }
      const found:number[]=[];
      for(let cx=Math.floor((x-2)/4);cx<=Math.floor((x+2)/4);cx++)for(let cz=Math.floor((z-2)/4);cz<=Math.floor((z+2)/4);cz++){const list=ends.get(cellKey(cx,cz));if(list)found.push(...list);}
      return found.sort((a,b)=>a-b);
    };
    for(const road of mapped){
      // Underground footways/building accesses use the ridden passage renderer when
      // followed. They are not freestanding highway portals in the surrounding scene.
      if(road.tunnel!==1||road.kind>RoadKind.Service)continue;
      const pts=road.pts,n=pts.length/2;
      if(pts.some((x,i)=>i%2===0&&inBuilding(x,pts[i+1]))||pts.some((x,i)=>i%2===0&&i+3<pts.length&&inBuilding((x+pts[i+2])/2,(pts[i+1]+pts[i+3])/2)))continue;
      // The ride's own shell already covers this bore, including partial passes.
      if(ridden.some(t=>t.points.some(p=>Math.hypot(p.x-pts[0],p.z-pts[1])<road.width+2)||t.points.some(p=>Math.hypot(p.x-pts[pts.length-2],p.z-pts[pts.length-1])<road.width+2)))continue;
      // A bore's end meets the mapped street (or deck) ending within 2 m of it, the nearest.
      const height=(i:number)=>{
        const px=pts[i*2],pz=pts[i*2+1];
        let y=ground(px,pz),best=2;
        for(const code of nearEnds(px,pz)){
          const line=lines[code>>1],end=code&1?line.x.length-1:0;
          const d=Math.hypot(line.x[end]-px,line.z[end]-pz);
          if(d<best){best=d;y=line.bridge?line.y[end]+.02:ground(line.x[end],line.z[end]);}
        }
        return y;
      };
      const stations=[0];for(let i=1;i<n;i++)stations.push(stations[i-1]+Math.hypot(pts[i*2]-pts[i*2-2],pts[i*2+1]-pts[i*2-1]));
      const length=stations[n-1];if(length<12)continue;
      const start=height(0),end=height(n-1),half=Math.max(1.5,road.width/2+.6),outer=half+10,points:Point[]=[];
      const steps=Math.ceil(length/4),ceiling=3.2+Math.min(3.2,half);
      // A bore cuts existing ground. A flat urban passage must not manufacture
      // an earth mound and a depressed sidewalk merely to hold its roof.
      let cover=false;
      for(let k=0,i=1;k<=steps;k++){
        const s=length*k/steps;while(i<n-1&&stations[i]<s)i++;
        const f=(s-stations[i-1])/Math.max(.001,stations[i]-stations[i-1]),x=pts[i*2-2]+(pts[i*2]-pts[i*2-2])*f,z=pts[i*2-1]+(pts[i*2+1]-pts[i*2-1])*f;
        const dx=(pts[i*2]-pts[i*2-2])/(stations[i]-stations[i-1]||1),dz=(pts[i*2+1]-pts[i*2-1])/(stations[i]-stations[i-1]||1),y=start+(end-start)*s/length;
        cover||=ground(x,z)>y+ceiling+.7;
        points.push({x,y,z,dx,dz,s,left:ground(x+dz*outer,z-dx*outer),right:ground(x-dz*outer,z+dx*outer),roof:Math.max(y+ceiling+.7,ground(x,z))});
      }
      if(!cover)continue;
      // A bore is open only from each portal until the hill covers its roof (at least a segment);
      // past that the ground, and the streets or the ride on it, stay: the bore runs unseen beneath.
      // An open stretch's cut and roof keep off the ride's road: the roof reaches `outer` round each
      // point (the cut half + 8 m, in front of the portal too), and 12 m on as it fades. The stretch
      // ends that much short of where the ride comes near; a portal the ride passes stays shut. (Not
      // the ride on its deck, nor below the cut; a bore it goes through is its own, above.)
      const last=points.length-1,spacing=length/steps;
      const near=(p:Point)=>{const r=ride?.(p.x,p.z);return !!r&&!r.deck&&r.d<outer+(r.half??0)&&r.y>p.y-1;};
      const inner=([0,last] as const).map(portal=>{
        const step=portal?-1:1,from=points[portal].s,at=(i:number)=>Math.abs(points[i].s-from);
        let q=-1,stop=Infinity;
        for(let i=portal;i>=0&&i<=last;i+=step){
          if(q>=0&&at(i)>at(q)+FADE+spacing)break;
          if(near(points[i])){stop=at(i);break;}
          if(q<0&&points[i].roof>points[i].y+ceiling+.7)q=i===portal?i+step:i;
        }
        if(stop===Infinity)return q;
        const limit=stop-FADE;
        if(q<0||at(q)>limit){if(limit<spacing)return -1;q=portal+step*Math.floor(limit/spacing+1e-9);}
        return q;
      }) as [number,number];
      // The terrain cut also reaches a cell beyond each portal. Carry its paved
      // floor across that cell, then meet the unchanged approach surface.
      const aprons=[-1,1].map(sign=>{
        const p=points[sign<0?0:points.length-1],run=Array.from({length:4},(_,k)=>{
          const t=k/3,x=p.x+p.dx*sign*k*4,z=p.z+p.dz*sign*k*4;
          return {x,z,y:p.y+(ground(x,z)-p.y)*t,dx:p.dx,dz:p.dz,half:half-.6*t};
        });return sign<0?run.reverse():run;
      });
      // Each open stretch, and its roof sinking onto the ground over the cut's fade past it.
      for(const side of [0,1]){
        const q=inner[side];if(q<0)continue;
        const step=side?-1:1;
        for(let i=side?last:0;i!==q+step;i+=step)points[i].sink=0;
        for(let i=q+step;i>=0&&i<=last;i+=step){
          const d=Math.abs(points[i].s-points[q].s);points[i].sink=Math.min(points[i].sink??1,ease((d-4)/(FADE-4)));
          if(d>=FADE)break;
        }
      }
      for(const p of points)if(p.sink)p.under=Array.from({length:ARCHES+1},(_,j)=>{const x=Math.cos(Math.PI*(1-j/ARCHES))*half;return ground(p.x-p.dz*x,p.z+p.dx*x);});
      const id=this.bores.length;this.bores.push({points,half,outer,length,aprons,inner});
      // The cut follows the open stretches and their fade (tag: bore × 2 + whose).
      for(let i=1;i<points.length;i++){
        const a=points[i-1],b=points[i];if(a.sink===undefined||b.sink===undefined)continue;
        // Its own stretch's, else the fade of the nearer inner end.
        const [q0,q1]=inner,side=q0>=i?0:q1>=0&&i>q1?1:q1<0?0:q0<0?1:a.s-points[q0].s<=points[q1].s-b.s?0:1;
        this.grid.add(a.x,a.z,a.y,b.x,b.z,b.y,half+8,id*2+side);
      }
    }
  }
  ends(){return this.bores.flatMap(t=>[t.points[0],t.points[t.points.length-1]]);}
  /** Keep terrain below a bore's open stretch; its earth-covered roof supplies the upper surface. */
  height(x:number,z:number,y:number):number{
    const hit=this.grid.nearest(x,z,4,this.probe);if(hit.tag<0)return y;
    const bore=this.bores[hit.tag>>1],side=hit.tag&1,sign=side?1:-1,portal=side?bore.points.at(-1)!:bore.points[0],q=bore.points[bore.inner[side]];
    // Outside the portal, and past the inner end (deeper into the hill).
    const out=sign*((x-portal.x)*portal.dx+(z-portal.z)*portal.dz),deep=-sign*((x-q.x)*q.dx+(z-q.z)*q.dz);
    const fade=Math.max(ease((out-4)/8),ease((deep-4)/(FADE-4)),ease((hit.d-(bore.half+4))/4));
    // A metre below the floor leaves room for interpolation on the 8 m terrain
    // triangles at curved walls; the visible floor still joins the road exactly.
    return y+(Math.min(y,hit.y-1)-y)*(1-fade);
  }
  clear(x:number,z:number,y:number):boolean{
    const p=this.grid.nearest(x,z,4,this.probe);return p.tag>=0&&p.d<this.bores[p.tag>>1].outer&&y<p.y+7;
  }
  build(out:MeshBuilder,owns:(x:number,z:number)=>boolean,ground?:(x:number,z:number)=>number){
    const quad=(a:number[],b:number[],c:number[],d:number[],color:[number,number,number])=>{
      const ux=b[0]-a[0],uy=b[1]-a[1],uz=b[2]-a[2],vx=c[0]-a[0],vy=c[1]-a[1],vz=c[2]-a[2],nx=uy*vz-uz*vy,ny=uz*vx-ux*vz,nz=ux*vy-uy*vx,l=Math.hypot(nx,ny,nz)||1;
      const ids=[a,b,c,d].map(p=>out.vertex(p[0],p[1],p[2],nx/l,ny/l,nz/l,...color));out.tri(ids[0],ids[1],ids[2]);out.tri(ids[0],ids[2],ids[3]);
    };
    // Each open stretch with its apron (and the box round them): no skirt hangs across one (a twin's
    // tube; its roof covers it).
    let opened:{half:number;run:{x:number;z:number}[];box:number[]}[]|undefined;
    const tubeAt=(x:number,z:number)=>(opened??=this.bores.flatMap(o=>[0,1].filter(side=>o.inner[side]>=0).map(side=>{
      const run=side?[...o.points.slice(o.inner[1]),...o.aprons[1]]:[...o.aprons[0],...o.points.slice(0,o.inner[0]+1)],xs=run.map(p=>p.x),zs=run.map(p=>p.z),r=o.half+1;
      return {half:o.half,run,box:[Math.min(...xs)-r,Math.max(...xs)+r,Math.min(...zs)-r,Math.max(...zs)+r]};
    }))).some(({half,run,box})=>x>box[0]&&x<box[1]&&z>box[2]&&z<box[3]&&run.some((b,k)=>{
      const a=run[k-1];if(!a)return false;
      const vx=b.x-a.x,vz=b.z-a.z,t=Math.max(0,Math.min(1,((x-a.x)*vx+(z-a.z)*vz)/(vx*vx+vz*vz||1)));
      return Math.hypot(a.x+vx*t-x,a.z+vz*t-z)<half+1;
    }));
    for(const bore of this.bores){
      const {points,half,outer,inner}=bore,arches=ARCHES,last=points.length-1;
      if(inner[0]<0&&inner[1]<0)continue;
      // Segments drawn: the open stretches' bore; the roof also over the cut's fade past them.
      const tube=new Uint8Array(points.length);
      if(inner[0]>=0)for(let i=1;i<=inner[0];i++)tube[i]=1;
      if(inner[1]>=0)for(let i=inner[1]+1;i<=last;i++)tube[i]=1;
      const at=(p:{x:number;z:number;dx:number;dz:number},x:number,y:number)=>[p.x-p.dz*x,y,p.z+p.dx*x];
      const rings:({inner:number[][];cover:number[][]}|undefined)[]=[];
      const ring=(i:number)=>rings[i]??=(()=>{const p=points[i];
        const inner=[at(p,-half,p.y-.2)],cover=[at(p,-outer,p.left)];
        for(let j=0;j<=arches;j++){
          const angle=Math.PI*(1-j/arches),x=Math.cos(angle)*half;
          inner.push(at(p,x,p.y+3.2+Math.sin(angle)*Math.min(3.2,half)));
          cover.push(at(p,x,p.under?p.roof+(p.under[j]-p.roof)*p.sink!:p.roof));
        }
        inner.push(at(p,half,p.y-.2));cover.push(at(p,outer,p.right));return {inner,cover};
      })();
      for(let i=1;i<points.length;i++){
        const a=points[i-1],b=points[i];if(a.sink===undefined||b.sink===undefined||!owns((a.x+b.x)/2,(a.z+b.z)/2))continue;
        const A=ring(i-1),B=ring(i);
        for(let j=1;j<A.inner.length;j++){
          if(tube[i])quad(A.inner[j-1],B.inner[j-1],B.inner[j],A.inner[j],DARK);
          quad(A.cover[j],B.cover[j],B.cover[j-1],A.cover[j-1],GRASS);
        }
        if(tube[i])quad(at(a,-half,a.y+.02),at(a,half,a.y+.02),at(b,half,b.y+.02),at(b,-half,b.y+.02),ASPHALT);
      }
      for(const [side,end] of [[0,0],[1,last]]){
        if(inner[side]<0)continue;
        const p=points[end];
        if(owns(p.x,p.z)){const r=ring(end);for(let j=1;j<r.inner.length;j++){
          if(end===0)quad(r.inner[j-1],r.inner[j],r.cover[j],r.cover[j-1],STONE);
          else quad(r.inner[j],r.inner[j-1],r.cover[j-1],r.cover[j],STONE);
        }}
        // The open stretch ends in the dark: near black, lit from below so the sun never finds it.
        const q=points[inner[side]];if(!owns(q.x,q.z))continue;
        const r2=ring(inner[side]).inner,c=at(q,0,q.y-.2),base=out.vertex(c[0],c[1],c[2],0,-1,0,...DEPTH);
        for(let j=1;j<r2.length;j++){
          const u=out.vertex(r2[j-1][0],r2[j-1][1],r2[j-1][2],0,-1,0,...DEPTH),v=out.vertex(r2[j][0],r2[j][1],r2[j][2],0,-1,0,...DEPTH);
          if(side)out.tri(base,u,v);else out.tri(base,v,u);
        }
      }
      // Where the roof ends on the hill, a grass skirt hangs from it to a metre under the floor: the
      // ground drawn there (8 m triangles) still dips into the cut, a slot under the roof's edge.
      for(let i=0;i<=last;i++){
        const p=points[i];if(p.sink===undefined||!owns(p.x,p.z))continue;
        for(const step of [-1,1]){
          const next=points[i+step];if(next?next.sink!==undefined:inner[step<0?0:1]>=0)continue;
          const c=ring(i).cover,low=p.y-1,vertex=(q:number[],y:number)=>out.vertex(q[0],y,q[2],step*p.dx,0,step*p.dz,...GRASS);
          for(let j=1;j<c.length;j++){
            const a=c[step<0?j:j-1],b=c[step<0?j-1:j],n=Math.ceil(Math.hypot(b[0]-a[0],b[2]-a[2]));
            if(a[1]<=low&&b[1]<=low||Array.from({length:n+1},(_,k)=>k/n||0).some(f=>tubeAt(a[0]+(b[0]-a[0])*f,a[2]+(b[2]-a[2])*f)))continue;
            const A=vertex(a,a[1]),B=vertex(b,b[1]),lowB=b[1]>low?vertex(b,low):B,lowA=a[1]>low?vertex(a,low):A;
            if(b[1]>low)out.tri(A,B,lowB);
            if(a[1]>low)out.tri(A,lowB,lowA);
          }
        }
      }
      for(const apron of bore.aprons)for(let i=1;i<apron.length;i++){
        if(inner[apron===bore.aprons[0]?0:1]<0)continue;
        const a=apron[i-1],b=apron[i];if(!owns((a.x+b.x)/2,(a.z+b.z)/2))continue;
        const outerA=apron===bore.aprons[0]&&i===1,outerB=apron===bore.aprons[1]&&i===apron.length-1;
        const point=(p:typeof a,u:number,outer:boolean)=>{const v=at(p,u*p.half,p.y+.02);if(outer&&ground)v[1]=ground(v[0],v[2])+.02;return v;};
        const steps=Math.ceil(half*2);
        for(let j=0;j<steps;j++){
          const u=j/steps*2-1,v=(j+1)/steps*2-1;
          quad(point(a,u,outerA),point(a,v,outerA),point(b,v,outerB),point(b,u,outerB),ASPHALT);
        }
      }
    }
  }
}
