/** A level building datum from the whole perimeter, rather than its highest
 * corner. Sampling by edge length prevents dense mapping on one wall from
 * shifting every storey. The walls still reach the lowest ground, and the roof
 * clears the uphill side on genuinely steep sites. */
export function buildingGround(ring:readonly number[],height:(x:number,z:number)=>number,wallHeight:number){
  const samples:{y:number;weight:number}[]=[];let min=Infinity,max=-Infinity,total=0;
  for(let i=0;i<ring.length;i+=2){
    const j=(i+2)%ring.length,dx=ring[j]-ring[i],dz=ring[j+1]-ring[i+1],length=Math.hypot(dx,dz),steps=Math.max(1,Math.ceil(length/8));
    for(let k=0;k<steps;k++){
      const y=height(ring[i]+dx*k/steps,ring[i+1]+dz*k/steps);if(!Number.isFinite(y))continue;
      const weight=length/steps;samples.push({y,weight});total+=weight;min=Math.min(min,y);max=Math.max(max,y);
    }
  }
  samples.sort((a,b)=>a.y-b.y);let weight=0,floor=min;
  for(const s of samples){weight+=s.weight;floor=s.y;if(weight>=total/2)break;}
  floor=Math.max(floor,max-Math.max(0,wallHeight-2));
  return {min,max,floor};
}
