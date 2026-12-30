import {expect,test} from 'bun:test';
import {startOfflineWorker} from '../server/chunkBench';
import {RoadKind,ROUTE_WORLD_ATTRIBUTION,ROUTE_WORLD_VERSION} from '@shared/routeWorld';
import type {TerrainWorkerInit} from './terrainWorker';

test('a bridge abutment cannot lift the crossing street or the lower ridden pass',async()=>{
  const points:{x:number;y:number;z:number}[]=[],bridge:number[]=[];
  const run=(ax:number,az:number,bx:number,bz:number,y:number,deck=false)=>{
    const n=Math.ceil(Math.hypot(bx-ax,bz-az)/4);
    for(let i=0;i<=n;i++){points.push({x:ax+(bx-ax)*i/n,y,z:az+(bz-az)*i/n});bridge.push(deck?1:0);}
  };
  run(176,-100,176,600,0);run(176,600,-400,600,0);
  run(-400,600,-400,256,10);run(-400,256,152,256,10);
  run(156,256,500,256,10,true);run(504,256,700,256,10);
  const bounds={minX:-1000,minZ:-1000,maxX:1000,maxZ:1000};
  const init:TerrainWorkerInit={type:'init',terrainOptions:{chunkSize:256,resolution:32},trackPoints:points,trackBridge:Float32Array.from(bridge),trackHalf:new Float32Array(points.length).fill(3),lakes:[],ravines:[],heightOffset:0,
    surfaceJoins:[{x:135.5,z:256,y:10.02,tx:-1,tz:0,grade:0,half:3},{x:516.5,z:256,y:10.02,tx:1,tz:0,grade:0,half:3}],
    realTerrain:{reference:{latitude:0,longitude:0,projectionLatitude:0,elevationOrigin:0},manifest:{version:1,provider:'mapzen-terrarium',zoom:6,datum:0,metresPerPixel:2446,tiles:[],bounds,ground:'dtm1'},tiles:[31,32].flatMap(x=>[31,32].map(y=>({x,y,heights:new Float32Array(65536).fill(-3)})))},
    routeWorld:{version:ROUTE_WORLD_VERSION,attribution:ROUTE_WORLD_ATTRIBUTION,bounds,roads:[
      {kind:RoadKind.Minor,width:7,pts:[160,-100,160,600]},
      {kind:RoadKind.Cycleway,width:3,ride:1,pts:[176,-100,176,600]},
      {kind:RoadKind.Minor,width:7,ride:1,pts:[-400,256,152,256]},
      {kind:RoadKind.Minor,width:7,ride:1,bridge:1,pts:[152,256,500,256]},
    ],rails:[],waterways:[],water:[],areas:[],buildings:[]}};
  const worker=startOfflineWorker(init);
  try{
    const {data:a}=await worker.chunk(0,0),{data:b}=await worker.chunk(0,1);
    for(const chunk of [a,b])for(let i=0;i<chunk.heights.length;i++){
      expect(Number.isFinite(chunk.heights[i]),`terrain vertex ${i}`).toBe(true);
      const x=chunk.positions[i*3],z=chunk.positions[i*3+2];
      if((x===160||x===168||x===176)&&Math.abs(z-256)<=48)expect(Math.abs(chunk.heights[i]),`lower street ${x},${z}`).toBeLessThan(.2);
      if(x===128&&z===256)expect(chunk.heights[i]).toBeGreaterThan(9.8);
    }
    // Chunk borders use the same ground function as interior vertices and normals.
    for(let i=0;i<=32;i++){
      expect(a.heights[32*33+i]).toBe(b.heights[i]);
      for(let axis=0;axis<3;axis++)expect(a.normals[(32*33+i)*3+axis]).toBeCloseTo(b.normals[i*3+axis],5);
    }
  }finally{worker.stop();}
},20000);
