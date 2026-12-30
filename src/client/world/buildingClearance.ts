import type {WorldBuilding} from "@shared/routeWorld";
export interface RideNear {x?:number;z?:number;y:number;d:number;half?:number}

/** Validate against the final ridden geometry, including synthetic connectors and
 * lateral steering. Import-time checks preceded matching/filleting and missed these. */
export function buildingBlocksRide(b:WorldBuilding,ride:(x:number,z:number)=>RideNear|null):boolean{
  const ring=b.ring,n=ring.length/2;
  let cx=0,cz=0;
  for(let i=0;i<n;i++){
    const j=(i+1)%n,ax=ring[i*2],az=ring[i*2+1],dx=ring[j*2]-ax,dz=ring[j*2+1]-az,steps=Math.max(1,Math.ceil(Math.hypot(dx,dz)));
    cx+=ax;cz+=az;
    for(let k=0;k<steps;k++){
      const p=ride(ax+dx*k/steps,az+dz*k/steps);
      // Balconies and cornices project 1.25 m beyond the footprint.
      if(p&&p.d<(p.half??3.5)+1.5)return true;
    }
  }
  const p=ride(cx/n,cz/n);if(p?.x===undefined||p.z===undefined)return false;
  const inside=(r:number[])=>{let hit=false;for(let i=0,j=r.length-2;i<r.length;j=i,i+=2)if((r[i+1]>p.z!)!==(r[j+1]>p.z!)&&p.x!<(r[j]-r[i])*(p.z!-r[i+1])/(r[j+1]-r[i+1])+r[i])hit=!hit;return hit;};
  return inside(ring)&&!(b.holes??[]).some(inside);
}
