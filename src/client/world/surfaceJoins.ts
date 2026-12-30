/** A terrain/ribbon handoff. Heading points out into the terrain-owned road. */
export interface SurfaceJoin {x:number;z:number;y:number;tx:number;tz:number;grade:number;half:number}
export const SURFACE_JOIN_APPROACH=16;
/** The approach plus the last terrain cell touched by its grading. */
export const SURFACE_JOIN_OVERLAP=24;
interface JoinPatch extends SurfaceJoin {minX:number;minZ:number;maxX:number;maxZ:number;inside:number}
const smooth=(v:number)=>{const t=Math.max(0,Math.min(1,v));return t*t*(3-2*t);};

/** A full terrain triangle at the handoff must lie on the ribbon's end plane.
 * Beyond it, ease into the street grade. The inside influence ends before the
 * actual bridge/bore, leaving its lower ground and overhead cover intact. */
export class SurfaceJoins {
  private readonly cells=new Map<string,JoinPatch[]>();
  constructor(joins:readonly SurfaceJoin[],private readonly cell:number){
    for(const join of joins){const reach=join.half+cell*4;
      // Only the grid cells actually crossed by the ribbon's end need the
      // exact plane. A radius around the end unnecessarily filled adjoining
      // lower footways beside a curved bridge approach.
      let minX=Infinity,minZ=Infinity,maxX=-Infinity,maxZ=-Infinity;
      const steps=Math.max(1,Math.ceil(join.half*8/cell));
      for(let i=0;i<=steps;i++)for(const offset of [-.0001,.0001]){
        const side=-join.half+2*join.half*i/steps,x=Math.floor((join.x+join.tz*side+join.tx*offset)/cell)*cell,z=Math.floor((join.z-join.tx*side+join.tz*offset)/cell)*cell;
        minX=Math.min(minX,x);minZ=Math.min(minZ,z);maxX=Math.max(maxX,x+cell);maxZ=Math.max(maxZ,z+cell);
      }
      const inside=Math.max(...[minX,maxX].flatMap(x=>[minZ,maxZ].map(z=>-((x-join.x)*join.tx+(z-join.z)*join.tz))));
      const patch={...join,minX,minZ,maxX,maxZ,inside};
      for(let x=Math.floor((join.x-reach)/64);x<=Math.floor((join.x+reach)/64);x++)for(let z=Math.floor((join.z-reach)/64);z<=Math.floor((join.z+reach)/64);z++){
        const key=`${x},${z}`,list=this.cells.get(key);if(list)list.push(patch);else this.cells.set(key,[patch]);
      }
    }
  }
  height(x:number,z:number,y:number):number{
    const joins=this.cells.get(`${Math.floor(x/64)},${Math.floor(z/64)}`);if(!joins)return y;
    let sum=0,weight=0,influence=0;
    for(const p of joins){const dx=x-p.x,dz=z-p.z,along=dx*p.tx+dz*p.tz;
      const distance=Math.hypot(Math.max(p.minX-x,x-p.maxX,0),Math.max(p.minZ-z,z-p.maxZ,0));
      const w=(1-smooth(distance/(along<0?this.cell:12)))*(1-smooth((-along-p.inside)/Math.max(.001,SURFACE_JOIN_APPROACH-p.inside)));
      if(w<=0)continue;sum+=(p.y+p.grade*along)*w;weight+=w;influence=Math.max(influence,w);
    }
    return weight?y+(sum/weight-y)*influence:y;
  }
}
