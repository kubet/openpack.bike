import type {TunnelProfile} from "../scene/tunnelGeometry";
import {SegmentGrid} from "./worldField";

/** The road owns the floor of an explicitly mapped bore. Cap the terrain
 * vertices around it too, so their triangles cannot rise through the floor.
 * The existing 16 m paved approaches carry the cap beyond each portal. */
export class TunnelGround {
  private readonly grid=new SegmentGrid(40);
  private readonly probe={edge:0,d:0,y:0,half:0,tag:0,t:0};
  constructor(profiles:readonly TunnelProfile[],private readonly cell:number){
    for(const t of profiles)for(let i=1;i<t.points.length;i++){
      const a=t.points[i-1],b=t.points[i];this.grid.add(a.x,a.z,a.y,b.x,b.z,b.y,t.half+cell*Math.SQRT2,this.grid.ax.length);
    }
  }
  height(x:number,z:number,y:number){
    const hit=this.grid.nearest(x,z,this.cell,this.probe);if(hit.tag<0)return y;
    const s=hit.tag,g=this.grid,dx=g.bx[s]-g.ax[s],dz=g.bz[s]-g.az[s],l2=dx*dx+dz*dz;
    const along=((x-g.ax[s])*dx+(z-g.az[s])*dz)/Math.max(1e-9,l2),level=g.ay[s]+(g.by[s]-g.ay[s])*along;
    const t=Math.max(0,Math.min(1,hit.edge/this.cell)),fade=1-t*t*(3-2*t);
    return y+Math.min(0,level-.12-y)*fade;
  }
}
