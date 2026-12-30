/** Height of the triangles actually attached by the terrain streamer. */
export interface SurfaceChunk {cx:number;cz:number;size:number;resolution:number;heights:Float32Array;
  /** What the chunk's scatter stands where (worldScatter.ts): per kind, records x, y, z, yaw, sx, sy, sz, tint. */
  worldScatter?:{batches:Partial<Record<string,ArrayLike<number>>>}}
export class TerrainSurface {
  private readonly chunks=new Map<number,SurfaceChunk>();
  private size=512;
  /** Changes with every chunk attached or detached: what was laid on the surface may need laying again. */
  version=0;
  private key(x:number,z:number){return (x+32768)*65536+z+32768;}
  add(chunk:SurfaceChunk){this.size=chunk.size;this.chunks.set(this.key(chunk.cx,chunk.cz),chunk);this.version++;}
  remove(chunk:SurfaceChunk){const key=this.key(chunk.cx,chunk.cz);if(this.chunks.get(key)===chunk){this.chunks.delete(key);this.version++;}}
  /** The scatter of the attached chunks under a box: per kind, its records. */
  scatter(minX:number,minZ:number,maxX:number,maxZ:number):[string,ArrayLike<number>][]{
    const out:[string,ArrayLike<number>][]=[];
    for(let cz=Math.floor(minZ/this.size);cz<=Math.floor(maxZ/this.size);cz++)for(let cx=Math.floor(minX/this.size);cx<=Math.floor(maxX/this.size);cx++){
      const batches=this.chunks.get(this.key(cx,cz))?.worldScatter?.batches;
      if(batches)for(const [kind,records] of Object.entries(batches))if(records)out.push([kind,records]);
    }
    return out;
  }
  height(x:number,z:number):number|undefined{
    const cx=Math.floor(x/this.size),cz=Math.floor(z/this.size),c=this.chunks.get(this.key(cx,cz));if(!c)return;
    const gx=(x-cx*c.size)/c.size*c.resolution,gz=(z-cz*c.size)/c.size*c.resolution,i=Math.floor(gx),j=Math.floor(gz),u=gx-i,v=gz-j,n=c.resolution+1,k=j*n+i,h=c.heights;
    return u+v<=1?h[k]+(h[k+1]-h[k])*u+(h[k+n]-h[k])*v:h[k+n+1]+(h[k+n]-h[k+n+1])*(1-u)+(h[k+1]-h[k+n+1])*(1-v);
  }
}
export const drawnTerrain=new TerrainSurface();
