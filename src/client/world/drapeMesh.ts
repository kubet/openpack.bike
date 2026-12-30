import type {MeshArrays} from './worldField';

/** Split a ground-following mesh on the terrain's world-anchored grid and diagonals.
 *  Interpolating only its original vertices cuts through slopes between them. Carry
 *  each vertex's lift above ground through the clipping, then seat every new vertex.
 *  Keep the original triangle where the entire error is under 5 mm. */
export function drapeMesh(mesh:MeshArrays,ground:(x:number,z:number)=>number,cell:number):MeshArrays{
  // x, lift, z, normal xyz, colour rgb, optional material coordinates xyz, original y.
  const vertices:number[][]=[],stride=mesh.extra?13:10;
  for(let i=0;i<mesh.positions.length;i+=3){
    const x=mesh.positions[i],z=mesh.positions[i+2];
    vertices.push([x,mesh.positions[i+1]-ground(x,z),z,...mesh.normals.subarray(i,i+3),...mesh.colors.subarray(i,i+3),...(mesh.extra?mesh.extra.subarray(i,i+3):[]),mesh.positions[i+1]]);
  }
  const positions:number[]=[],normals:number[]=[],colors:number[]=[],extra:number[]=[],indices:number[]=[];
  const emitted=new WeakMap<number[],number>();
  const clip=(poly:number[][],axis:0|2|3,bound:number,sign:number)=>{
    const out:number[][]=[];
    const distance=(v:number[])=>((axis===3?v[0]+v[2]:v[axis])-bound)*sign;
    for(let i=0;i<poly.length;i++){
      const a=poly[i],b=poly[(i+1)%poly.length],da=distance(a),db=distance(b);
      if(da>=0)out.push(a);
      if((da<0&&db>0)||(da>0&&db<0)){
        const t=da/(da-db),v=new Array<number>(stride);
        for(let k=0;k<stride;k++)v[k]=a[k]+(b[k]-a[k])*t;
        out.push(v);
      }
    }
    return out;
  };
  const height=(v:number[])=>v[stride]??(v[stride]=ground(v[0],v[2])+v[1]);
  const emit=(poly:number[][])=>{
    if(poly.length<3)return;
    const xyz=poly.map(v=>[v[0],height(v),v[2]]);
    for(let i=1;i+1<poly.length;i++){
      const a=xyz[0],b=xyz[i],c=xyz[i+1],ux=b[0]-a[0],uy=b[1]-a[1],uz=b[2]-a[2],vx=c[0]-a[0],vy=c[1]-a[1],vz=c[2]-a[2];
      if(Math.hypot(uy*vz-uz*vy,uz*vx-ux*vz,ux*vy-uy*vx)<1e-8)continue;
      for(const k of [0,i,i+1]){
        const cached=emitted.get(poly[k]);if(cached!==undefined){indices.push(cached);continue;}
        const v=poly[k],n=Math.hypot(v[3],v[4],v[5])||1;
        emitted.set(v,positions.length/3);
        indices.push(positions.length/3);positions.push(...xyz[k]);
        normals.push(v[3]/n,v[4]/n,v[5]/n);colors.push(v[6],v[7],v[8]);
        if(mesh.extra)extra.push(v[9],v[10],v[11]);
      }
    }
  };
  const count=mesh.indices?.length??vertices.length;
  for(let t=0;t<count;t+=3){
    const tri=[0,1,2].map(k=>vertices[mesh.indices?.[t+k]??t+k]);
    const x0=Math.floor(Math.min(...tri.map(v=>v[0]))/cell),x1=Math.floor(Math.max(...tri.map(v=>v[0]))/cell);
    const z0=Math.floor(Math.min(...tri.map(v=>v[2]))/cell),z1=Math.floor(Math.max(...tri.map(v=>v[2]))/cell);
    const pieces:number[][][]=[];
    for(let x=x0;x<=x1;x++)for(let z=z0;z<=z1;z++){
      let poly=clip(tri,0,x*cell,1);poly=clip(poly,0,(x+1)*cell,-1);
      poly=clip(poly,2,z*cell,1);poly=clip(poly,2,(z+1)*cell,-1);
      if(poly.length<3)continue;
      const diagonal=(x+z+1)*cell;
      if(poly.some(v=>v[0]+v[2]<diagonal)&&poly.some(v=>v[0]+v[2]>diagonal))pieces.push(clip(poly,3,diagonal,1),clip(poly,3,diagonal,-1));
      else pieces.push(poly);
    }
    // Both surfaces are affine inside each clipped polygon: the largest error is
    // at one of its vertices, so this also bounds the error everywhere inside it.
    if(pieces.some(poly=>poly.some(v=>Math.abs(height(v)-v[stride-1])>.005)))for(const poly of pieces)emit(poly);
    else emit(tri);
  }
  return {positions:Float32Array.from(positions),normals:Float32Array.from(normals),colors:Float32Array.from(colors),indices:Uint32Array.from(indices),...(mesh.extra?{extra:Float32Array.from(extra)}:{})};
}
