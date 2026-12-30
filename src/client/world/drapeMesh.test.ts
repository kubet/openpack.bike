import {expect,test} from 'bun:test';
import {TerrainGen} from '../../terrain/TerrainGen';
import {scatterSurface} from '../../terrain/scatter/worldScatter';
import {drapeMesh} from './drapeMesh';
import {MeshBuilder} from './worldField';

test('paving keeps its kerb height over every terrain triangle, including negative cells',()=>{
  const gen=new TerrainGen({resolution:4,chunkSize:32},(x,z)=>3*Math.cos(x*.2)+2*Math.sin(z*.3));
  for(const cx of [-1,0]){
    const data=gen.generateChunk(cx,0),ground=(x:number,z:number)=>scatterSurface(data,x,z).y;
    const b=new MeshBuilder(true),x=cx*32;
    for(const [dx,z] of [[1,1],[29,1],[1,29]])b.vertex(x+dx,ground(x+dx,z)+.15,z,0,1,0,.3,.4,.5,dx,z,2);
    b.tri(0,2,1);
    const mesh=drapeMesh(b.build()!,ground,8),p=mesh.positions;
    expect(mesh.indices!.length).toBeGreaterThan(3);
    for(let t=0;t<mesh.indices!.length;t+=3){
      const a=mesh.indices![t]*3,c=mesh.indices![t+1]*3,d=mesh.indices![t+2]*3;
      for(const [u,v,w] of [[1/3,1/3,1/3],[.8,.1,.1],[.1,.8,.1],[.1,.1,.8]]){
        const px=p[a]*u+p[c]*v+p[d]*w,pz=p[a+2]*u+p[c+2]*v+p[d+2]*w,y=p[a+1]*u+p[c+1]*v+p[d+1]*w;
        expect(y-ground(px,pz)).toBeCloseTo(.15,5);
      }
      expect(mesh.extra![a+2]).toBe(2);
    }
  }
});

test('planar ground keeps the original triangle budget',()=>{
  const ground=(x:number,z:number)=>x*.03+z*.01,b=new MeshBuilder();
  for(const [x,z] of [[-12,-3],[19,-3],[-12,27]])b.vertex(x,ground(x,z)+.15,z,0,1,0,1,1,1);
  b.tri(0,2,1);
  expect(drapeMesh(b.build()!,ground,8).indices!.length).toBe(3);
});
