import {ElevationSampler,type RealTerrainData} from "@shared/realTerrain";
import type {RouteWorld} from "@shared/routeWorld";
import {urbanWeight} from "./worldField";

const CELL=64,STEP=32,RADIUS=5;
const smooth=(v:number)=>{const t=Math.max(0,Math.min(1,v));return t*t*(3-2*t);};
export interface GroundLevel {y:number;weight:number}

/** One low-relief urban datum for streets, paths and the ground between them.
 * A spatial fit has no preferred ridden line. Sloping/rough neighbourhoods keep
 * their terrain; a genuine planar grade is reproduced exactly. */
/** A lattice index as one number (a Map keyed by strings allocated a key per lookup: millions of
 *  them, the worker's single largest cost on a long route). Exact for |i| < 2^20. */
const latticeKey=(i:number,j:number)=>(i+1048576)*2097152+(j+1048576);
/** A node's neighbourhood: its samples' offsets, heights and weights, the Gaussian of each offset,
 *  and the order by height (reused: nodes are built one at a time). */
const SIDE=2*RADIUS+1,NX=new Float64Array(SIDE*SIDE),NZ=new Float64Array(SIDE*SIDE),NY=new Float64Array(SIDE*SIDE),NW=new Float64Array(SIDE*SIDE),NO=new Int32Array(SIDE*SIDE);
const NQ=Float64Array.from({length:SIDE*SIDE},(_,k)=>{const x=(Math.floor(k/SIDE)-RADIUS)*STEP,z=(k%SIDE-RADIUS)*STEP;return Math.exp(-(x*x+z*z)/(2*80*80));});

export class GroundGrade {
  /** Samples (height, urban weight) in blocks of 64×64 lattice points, NaN until read: a node reads
   *  its 121 from a block or two, so the block last read is kept to hand. */
  private readonly blocks=new Map<number,Float64Array>();
  private blockX=NaN;private blockZ=NaN;private block:Float64Array|null=null;
  private readonly nodes=new Map<number,GroundLevel>();
  /** The last cell's 4×4 nodes: a road's samples fall in one cell many times in a row. */
  private cellX=NaN;private cellZ=NaN;private readonly cell:GroundLevel[]=[];
  constructor(private readonly ground:(x:number,z:number)=>number,private readonly urban:(x:number,z:number)=>number){}
  private node(ix:number,iz:number):GroundLevel{
    const key=latticeKey(ix,iz),known=this.nodes.get(key);if(known)return known;
    // The neighbourhood in reused typed arrays (a node built 121 sample objects and a sorted copy:
    // a long route builds tens of thousands of nodes). Same samples, same order, same sums.
    const xs=NX,zs=NZ,ys=NY,ws=NW;let w=0,u=0,n=0;
    for(let i=-RADIUS;i<=RADIUS;i++)for(let j=-RADIUS;j<=RADIUS;j++){
      // Sample points sit on a STEP lattice (STEP divides CELL).
      const x=i*STEP,z=j*STEP,sx=ix*CELL+x,sz=iz*CELL+z,lx=sx/STEP,lz=sz/STEP,bx=Math.floor(lx/64),bz=Math.floor(lz/64);
      if(bx!==this.blockX||bz!==this.blockZ){
        const k=latticeKey(bx,bz);let b=this.blocks.get(k);if(!b){b=new Float64Array(64*64*2).fill(NaN);this.blocks.set(k,b);}
        this.block=b;this.blockX=bx;this.blockZ=bz;
      }
      const b=this.block!,at=((lz-bz*64)*64+(lx-bx*64))*2;
      if(Number.isNaN(b[at])){b[at]=this.ground(sx,sz);b[at+1]=this.urban(sx,sz);}
      const y=b[at],urban=b[at+1],q=NQ[n];w+=q;u+=urban*q;
      xs[n]=x;zs[n]=z;ys[n]=y;ws[n]=q*urban**4;n++;
    }
    // Fit the built-land terrace, not the riverbed or embankment next to it.
    // A majority of the neighbourhood must support the plane; selecting one
    // contour through a real hillside is not evidence that the hillside is flat.
    // (The weighted median by height, a stable sort of the samples' order: only where there is
    // built land to weigh; out in the country every weight is 0 and no sort is needed.)
    let total=0;for(let k=0;k<n;k++)total+=ws[k];
    let cumulative=0,level=this.ground(ix*CELL,iz*CELL),gx=0,gz=0;
    if(total>1e-8){
      for(let k=0;k<n;k++)NO[k]=k;
      const order=NO.subarray(0,n).sort((a,b)=>ys[a]-ys[b]||a-b);
      for(let k=0;k<n;k++){const s=order[k];cumulative+=ws[s];if(cumulative>=total/2){level=ys[s];break;}}
    }
    let support=0,residual=0;
    for(let pass=0;pass<3;pass++){
      let sw=0,sx=0,sz=0,sy=0,sxx=0,szz=0,sxz=0,sxy=0,szy=0;
      for(let k=0;k<n;k++){const px=xs[k],pz=zs[k],py=ys[k],q=ws[k]*(1-smooth((Math.abs(py-level-gx*px-gz*pz)-1)/1.5));sw+=q;sx+=q*px;sz+=q*pz;sy+=q*py;sxx+=q*px*px;szz+=q*pz*pz;sxz+=q*px*pz;sxy+=q*px*py;szy+=q*pz*py;}
      if(sw<1e-8)break;
      const xx=sxx-sx*sx/sw,zz=szz-sz*sz/sw,xz=sxz-sx*sz/sw,xy=sxy-sx*sy/sw,zy=szy-sz*sy/sw,det=xx*zz-xz*xz;
      if(det>1e-6){gx=(xy*zz-zy*xz)/det;gz=(zy*xx-xy*xz)/det;}
      level=(sy-gx*sx-gz*sz)/sw;support=sw;
    }
    for(let k=0;k<n;k++){const r=ys[k]-level-gx*xs[k]-gz*zs[k];residual+=Math.min(4,r*r)*ws[k];}
    const weight=smooth((u/w-.12)/.3)*smooth((support/Math.max(total,1e-8)-.55)/.3)*(1-smooth((Math.hypot(gx,gz)-.012)/.018))*(1-smooth((Math.sqrt(residual/Math.max(total,1e-8))-.6)/1.4));
    const node={y:level,weight};this.nodes.set(key,node);return node;
  }
  level(x:number,z:number):GroundLevel{
    const fx=x/CELL,fz=z/CELL,ix=Math.floor(fx),iz=Math.floor(fz),tx=fx-ix,tz=fz-iz;
    if(ix!==this.cellX||iz!==this.cellZ){
      for(let j=0;j<4;j++)for(let i=0;i<4;i++)this.cell[j*4+i]=this.node(ix+i-1,iz+j-1);
      this.cellX=ix;this.cellZ=iz;
    }
    // A positive cubic B-spline blends the regional fits without introducing
    // new extrema. Its slopes and curvature agree at every lattice boundary;
    // bilinear levels left a crease every 64 m. Affine grades remain exact.
    const wx0=(1-tx)**3/6,wx1=(3*tx**3-6*tx*tx+4)/6,wx2=(-3*tx**3+3*tx*tx+3*tx+1)/6,wx3=tx**3/6;
    const wz0=(1-tz)**3/6,wz1=(3*tz**3-6*tz*tz+4)/6,wz2=(-3*tz**3+3*tz*tz+3*tz+1)/6,wz3=tz**3/6;
    let y=0,weight=0;
    for(let j=0;j<4;j++){
      const wz=j===0?wz0:j===1?wz1:j===2?wz2:wz3;
      for(let i=0;i<4;i++){const p=this.cell[j*4+i],w=(i===0?wx0:i===1?wx1:i===2?wx2:wx3)*wz;y+=p.y*w;weight+=p.weight*w;}
    }
    return {y,weight};
  }
  height(x:number,z:number):number{const raw=this.ground(x,z),p=this.level(x,z);return raw+(p.y-raw)*p.weight;}
}

/** The same sampler is used by the ride's presentation and by terrain workers. */
export function prepareGround(real:RealTerrainData,world?:RouteWorld|null){
  const raw=new ElevationSampler(real.reference,real.manifest.zoom,real.tiles),model=real.manifest.ground==='dtm2'?'dtm2':'dtm1',elevation=real.manifest.ground?raw.ground(model):raw.blurred(1),town=world?raw.filtered(6,2,model):null,urban=world?urbanWeight(world):()=>0;
  // Outside the loaded tiles (or on an invalid height) the ground is 0. Read without throwing:
  // the scenery samples well past the tiles' edge, and an exception per sample was most of it.
  const base=(x:number,z:number)=>{
    try{
      const h=elevation.heightOrUndefined(x,z);if(h===undefined)return 0;
      const u=urban(x,z);if(!(town&&u>0))return h-real.manifest.datum;
      const t=town.heightOrUndefined(x,z);return t===undefined?0:h+(Math.min(h,t)-h)*u-real.manifest.datum;
    }catch{return 0;}
  };
  const grade=new GroundGrade(base,urban);
  return {grade,elevation,town,urban,height:(x:number,z:number)=>grade.height(x,z)};
}
