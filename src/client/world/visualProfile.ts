import {unifyRepeatedPasses} from "@shared/routeRepeat";
import type {GroundLevel} from "./groundGrade";

/** Presentation-only grading: a 40 m Gaussian removes short DEM ripples; gentle
 * urban corridors also share a broader grade across parallel passes. Straight
 * grades, real hills and structures remain. Stations and physics use the source curve. */
export class VisualProfile {
  private readonly correction: Float64Array;
  private readonly step: number;
  constructor(points: readonly {x:number;y:number;z:number}[], private readonly length:number, private readonly closed:boolean,
    private readonly structures:readonly {start:number;end:number}[] = [],town?:ArrayLike<number>,roads?:ArrayLike<number>,ground?:(x:number,z:number)=>GroundLevel) {
    const n=points.length-1;
    this.step=length/n;
    this.correction=new Float64Array(n+1);
    if(!(this.step>0)||n<2)return;
    const radius=Math.min(n,Math.ceil(120/this.step)),sigma=40/this.step;
    const kernel=Array.from({length:radius*2+1},(_,i)=>Math.exp(-(((i-radius)/sigma)**2)/2));
    // Reflect about open endpoints: a noisy first/last sample must not extrapolate
    // its local grade for another 120 m or move the starting/finishing elevation.
    const source=(i:number):number=>closed?points[((i%n)+n)%n].y:i<0?2*points[0].y-points[-i].y:i>n?2*points[n].y-points[2*n-i].y:points[i].y;
    const index=(i:number)=>closed?((i%n)+n)%n:Math.max(0,Math.min(n,i));
    const groundLevels=ground?points.map(p=>ground(p.x,p.z)):undefined;
    const heights=points.map((p,i)=>{
      let sum=0,weight=0,urban=0;
      for(let k=-radius;k<=radius;k++){const w=kernel[k+radius];sum+=source(i+k)*w;weight+=w;urban+=(town?.[index(i+k)]?1:0)*w;}
      let y=sum/weight;
      if(urban>0){
        // A gently graded town street should not inherit a succession of small
        // DEM/barometer humps. Fit a longer grade only where the surrounding
        // 400 m has little relief; real hills and structures retain their profile.
        const reach=Math.min(n,Math.ceil(200/this.step));let lo=Infinity,hi=-Infinity,total=0,w=0;
        for(let k=-reach;k<=reach;k++){const h=source(i+k),q=Math.exp(-.5*(k*this.step/100)**2);lo=Math.min(lo,h);hi=Math.max(hi,h);total+=q*h;w+=q;}
        const t=Math.max(0,Math.min(1,(8-(hi-lo))/4));y+=(total/w-y)*t*t*(3-2*t)*urban/weight;
      }
      if(groundLevels){const level=groundLevels[i];y+=(level.y-y)*level.weight;}
      return this.weight(i*this.step)===0?p.y:y;
    });
    // Repeated streets still share a surface after grading; structures stay separated.
    const ps=points.slice(0,closed?n:n+1).map((p,i)=>({...p,bridge:this.weight(i*this.step)===0}));
    const heading=(i:number)=>{const a=points[Math.max(0,i-1)],b=points[Math.min(n,i+1)],l=Math.hypot(b.x-a.x,b.z-a.z)||1;return [(b.x-a.x)/l,(b.z-a.z)/l];};
    const directions=ps.map((_,i)=>heading(i));
    const grade=(i:number)=>Math.abs(source(i+1)-source(i-1))/(2*this.step);
    const shared=unifyRepeatedPasses(ps,heights.slice(0,ps.length),closed,{reach:town?30:10,compatible:(i,s,d)=>{
      // Coincident streets meet; neighbouring hillside roads do not become one
      // surface just because their elevations happen to cross a numeric cutoff.
      if(d<=1)return true;
      const parallel=Math.abs(directions[i][0]*directions[s][0]+directions[i][1]*directions[s][1])>.9;
      if(!parallel)return d<2;
      if(roads&&(roads[i]??-1)>=0&&roads[i]===roads[s])return d<=10;
      return !!town?.[i]&&!!town[s]&&grade(i)<.035&&grade(s)<.035&&Math.abs(heights[i]-heights[s])<3;
    }});
    // Partner membership changes at the edge of an overlap. Smooth its residual,
    // not the source profile a second time: a cutoff must never add a steep ramp.
    for(let i=0;i<=n;i++){
      let sum=0,weight=0;
      for(let k=-radius;k<=radius;k++){const j=index(i+k),w=kernel[k+radius];sum+=(shared[j]-heights[j])*w;weight+=w;}
      // A shared spatial datum is already reconciled across all roads. Route
      // matching may only correct the portion still owned by the recording.
      this.correction[i]=heights[i]+sum/weight*(1-(groundLevels?.[i].weight??0))-points[i].y;
    }
    if(closed)this.correction[n]=this.correction[0];
  }
  /** Keep decks/bores and their seams intact, easing the correction over 80 m. */
  private weight(s:number):number {
    let distance=Infinity;
    for(const span of this.structures)for(const shift of this.closed?[-this.length,0,this.length]:[0])distance=Math.min(distance,Math.max(span.start+shift-s,s-span.end-shift,0));
    const t=Math.min(1,distance/80);return t*t*(3-2*t);
  }
  offset(s:number):number {
    if(!(this.step>0))return 0;
    const station=this.closed?((s%this.length)+this.length)%this.length:Math.max(0,Math.min(this.length,s));
    const weight=this.weight(station);if(weight===0)return 0;
    const f=station/this.step,n=this.correction.length-1,i=Math.min(n-1,Math.floor(f)),t=f-i;
    const at=(j:number)=>this.closed?this.correction[((j%n)+n)%n]:this.correction[Math.max(0,Math.min(n,j))];
    const a=at(i),b=at(i+1),m0=(b-at(i-1))/2,m1=(at(i+2)-a)/2;
    // Apply protection at the exact station, after interpolation and repeated-pass
    // reconciliation. Otherwise sub-sample portals leak corrections into the bore.
    return (((2*t-3)*t*t+1)*a+((t-2)*t+1)*t*m0+(-2*t+3)*t*t*b+(t-1)*t*t*m1)*weight;
  }
}
