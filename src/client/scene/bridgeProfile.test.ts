import {beforeAll,expect,test} from "bun:test";
import {Mesh,MeshBasicMaterial,Raycaster,Vector3} from "three";
import {TrackPath} from "../track";
import {ROAD_HALF} from "@shared/track";
import {ROAD_SURFACE_LIFT} from "@shared/roadProfile";
import {getBridgeSpans,sampleBridge,bridgeWeightAt,BRIDGE_PROFILE,planBridge,neighbourDecks,deckSide,stayPlanes,junctionAt,waterLevelField,PIER_SPACING,CABLE_STAYED,type DeckSegments} from "./bridgeProfile";
import {buildRoadShoulderChunks} from "./roadGeometry";
import {worldConformedHeight} from "../terrainPipeline";
import {buildBridgeGeometry} from "./Bridge";
import {AreaKind,ROUTE_WORLD_ATTRIBUTION,ROUTE_WORLD_VERSION} from "@shared/routeWorld";
import {loadMapOnce} from "../mapClient";

// Spans read the loaded route's mapped structures: load a small procedural route first.
beforeAll(async()=>{
  const fetch=globalThis.fetch,window=globalThis.window;
  Object.defineProperty(globalThis,"window",{value:{location:{search:"?map=bridge_fixture"}},configurable:true,writable:true});
  globalThis.fetch=Object.assign(async()=>Response.json({ok:true,map:{length:300,closed:false,controlPoints:[{x:0,y:0,z:0},{x:0,y:0,z:300}],meta:{name:"Bridge fixture",seed:1,biome:"alpine",weather:"sunny",world:"alpine"}}}),{preconnect:fetch.preconnect}) as typeof globalThis.fetch;
  try{await loadMapOnce();}finally{globalThis.fetch=fetch;if(window)globalThis.window=window;else Reflect.deleteProperty(globalThis,"window");}
});

test("open-route crossing has one shared approach and a gradual shoulder/deck join",()=>{
  const track=new TrackPath([{x:0,y:10,z:0},{x:0,y:10,z:100},{x:0,y:10,z:200},{x:0,y:10,z:300}],300,false);
  const lake={x:0,z:150,radius:30,waterY:6,bedDepth:8};
  const spans=getBridgeSpans(track,[lake],[]);expect(spans.length).toBe(1);
  expect(spans[0].start).toBeCloseTo(104,1);expect(spans[0].end).toBeCloseTo(196,1);
  const samples=sampleBridge(track,spans[0]);
  expect(samples[0].railHeight).toBeCloseTo(.28);expect(samples.at(-1)!.railHeight).toBeCloseTo(.28);
  expect(samples[Math.floor(samples.length/2)].deckHalf).toBeCloseTo(BRIDGE_PROFILE.deckHalf);
  expect(samples[0].deckLift).toBeLessThan(-.08);
  // The structure stays within the deck's width (widest at the approaches, where it meets the
  // verges), and nothing stands over the ridden lanes up to well above the chase camera.
  const none:DeckSegments={ax:[],az:[],bx:[],bz:[],half:[],traffic:[],road:[]};
  const plan=planBridge(spans[0].core,s=>s>120&&s<180?6:undefined);
  const g=buildBridgeGeometry({track,span:spans[0],plan,decks:none,blockers:none,junctions:none,levelAt:(x,z)=>Math.hypot(x,z-150)<30?6:undefined}),p=g.attributes.position.array;
  expect([...p].every(Number.isFinite)).toBe(true);
  for(let i=0;i<p.length;i+=3){
    expect(Math.abs(p[i])).toBeLessThanOrEqual(ROAD_HALF+2.4+1e-4);
    if(p[i+1]>10+1.3)expect(Math.abs(p[i])).toBeGreaterThan(ROAD_HALF);
  }
  g.dispose();
  for(const edge of [spans[0].start,spans[0].end])expect(Math.abs(bridgeWeightAt(edge-.001,spans,300,false)-bridgeWeightAt(edge+.001,spans,300,false))).toBeLessThan(.0001);
  const geometries=buildRoadShoulderChunks(track,.02,spans),geometry=geometries[1];
  expect([...geometry.attributes.position.array].every(Number.isFinite)).toBe(true);
  for(let i=0;i<geometry.attributes.position.count/2-3;i+=3){
    const a=new Vector3().fromBufferAttribute(geometry.attributes.position,i+2),b=new Vector3().fromBufferAttribute(geometry.attributes.position,i+5);
    expect(Math.abs(a.x-b.x)).toBeLessThan(.4);expect(Math.abs(a.y-b.y)).toBeLessThan(.03);
  }
  geometries.forEach(g=>g.dispose());
});
test("a loop-seam bridge remains one continuous span without a false approach at S=0",()=>{
  const track=new TrackPath([{x:0,y:0,z:0},{x:100,y:0,z:0},{x:100,y:0,z:100},{x:0,y:0,z:100}],420);
  const spans=getBridgeSpans(track,[{x:0,z:0,radius:20,waterY:-3,bedDepth:8}],[]);
  expect(spans.length).toBe(1);expect(spans[0].end).toBeGreaterThan(track.length);
  expect(bridgeWeightAt(0,spans,track.length)).toBe(1);
  const points=sampleBridge(track,spans[0]);
  expect(points.every((p,i)=>!i || p.pos.distanceTo(points[i-1].pos)<3)).toBe(true);
});
test("lake approaches stay supported and ravines feather at their longitudinal ends",()=>{
  const lake={x:0,z:0,radius:100,waterY:-3,bedDepth:8};
  expect(worldConformedHeight(0,118,0,0,0,[lake],[])).toBeCloseTo(-.08,4);
  expect(worldConformedHeight(0,108,0,0,0,[lake],[])).toBeCloseTo(-.08,4);
  const r={x:0,z:0,nx:1,nz:0,halfWidth:30,y:0,depth:40};
  const a=worldConformedHeight(0,79.999,0,0,0,[],[r]),b=worldConformedHeight(0,80.001,0,0,0,[],[r]);
  expect(Math.abs(a-b)).toBeLessThan(.001);
});

test("a long crossing over wide water is cable-stayed, a shorter one a beam bridge with piers in the water",()=>{
  // Most slobode on the ride: 1064 m of structure, 476 m of Danube from 400 m.
  const liberty=planBridge({start:0,end:1064},s=>s>=400&&s<=876?-8:undefined);
  expect(liberty.cable).toBe(true);expect(liberty.balustrade).toBe(false);
  expect(liberty.main).toBeGreaterThan(340);expect(liberty.main).toBeLessThan(360);
  expect(liberty.pylons.every(s=>s>400&&s<876)).toBe(true);
  expect(liberty.piers.some(s=>s>liberty.pylons[0]&&s<liberty.pylons[1])).toBe(false);
  for(let i=1;i<liberty.piers.length;i++)if(liberty.piers[i-1]>liberty.pylons[1]||liberty.piers[i]<liberty.pylons[0])expect(liberty.piers[i]-liberty.piers[i-1]).toBeLessThanOrEqual(PIER_SPACING.water+1);
  expect(liberty.piers.filter(s=>s<400).length).toBeGreaterThan(8);                 // the viaduct over the bank
  expect(Math.min(...liberty.piers)).toBeGreaterThanOrEqual(PIER_SPACING.clear);
  // Varadinski most: 360 m, ~300 m of water. Beam; piers stand in the river at most 80 m apart.
  const varadin=planBridge({start:0,end:360},s=>s<300?-8:undefined);
  expect(varadin.cable).toBe(false);expect(varadin.pylons).toEqual([]);
  const wet=varadin.piers.filter(s=>s<300);expect(wet.length).toBeGreaterThanOrEqual(3);
  for(let i=1;i<wet.length;i++)expect(wet[i]-wet[i-1]).toBeLessThanOrEqual(PIER_SPACING.water+1);
  // A short town bridge carries a stone balustrade; in the country, a steel railing.
  expect(planBridge({start:0,end:14},()=>undefined,.4)).toMatchObject({balustrade:true,piers:[]});
  expect(planBridge({start:0,end:31},()=>undefined,0)).toMatchObject({balustrade:false});
});

test("Most slobode's cross-section: a barrier toward the carriageway, stays in the median; a lone deck gets an H pylon",()=>{
  // The ride follows the footway on the deck's edge (heading +z, side vector +x): carriageways
  // 5.7 and 15.9 m to one side, the far footway at 22.7 m.
  const road=(x:number,half:number,traffic:boolean,k:number):DeckSegments=>({ax:[x],az:[0],bx:[x],bz:[400],half:[half],traffic:[traffic],road:[k]});
  const merge=(...d:DeckSegments[]):DeckSegments=>({ax:d.flatMap(v=>v.ax),az:d.flatMap(v=>v.az),bx:d.flatMap(v=>v.bx),bz:d.flatMap(v=>v.bz),half:d.flatMap(v=>v.half),traffic:d.flatMap(v=>v.traffic),road:d.flatMap(v=>v.road)});
  const decks=merge(road(5.7,5,true,0),road(15.9,5,true,1),road(22.7,.9,false,2),road(.4,1,false,3));
  const n=neighbourDecks(decks,0,200,0,1);
  expect(n.map(d=>Math.round(d.offset*10)/10)).toEqual([5.7,15.9,22.7]);          // the ride's own line (0.4 m) is not a neighbour
  expect(deckSide(n,1,4.7)).toBe("traffic");expect(deckSide(n,-1,4.7)).toBe("free");
  expect(deckSide([{offset:-5,half:.9,traffic:false}],-1,4.3)).toBe("path");
  const planes=stayPlanes(3.8,4.85,n);expect(planes.length).toBe(1);
  expect(planes[0]).toBeCloseTo(10.8,1);expect(planes[0]).toBeGreaterThan(3.8+CABLE_STAYED.medianClear);
  const alone=stayPlanes(3.5,4.55,[]);expect(alone.length).toBe(2);
  expect(Math.min(...alone.map(Math.abs))).toBeGreaterThan(4.55+1);
  // Parapets (at 4.7 m on a deck along z at x = 0) stop where a street joins at grade; not for a
  // street passing under the deck, nor for a road alongside.
  const cross:DeckSegments={ax:[-20],az:[200],bx:[20],bz:[200],half:[3],traffic:[true],road:[0]};
  expect(junctionAt(cross,4.7,201,0,1)).toBe(true);
  expect(junctionAt(cross,4.7,201,0,1,()=>false)).toBe(false);
  expect(junctionAt(road(9,3.5,true,0),4.7,200,0,1)).toBe(false);
});

test("mapped water levels come from the water areas",()=>{
  const level=waterLevelField({version:ROUTE_WORLD_VERSION,attribution:ROUTE_WORLD_ATTRIBUTION,bounds:{minX:0,minZ:0,maxX:100,maxZ:100},roads:[],rails:[],waterways:[],areas:[],buildings:[],
    water:[{kind:AreaKind.Water,seed:1,rings:[[0,0,100,0,100,100,0,100],[40,40,60,40,60,60,40,60]],level:-8}]});
  expect(level(10,10)).toBe(-8);expect(level(50,50)).toBeUndefined();expect(level(150,50)).toBeUndefined();
});

test("pylons and stays keep clear of the ridden lanes and the chase camera, with or without a median",()=>{
  const track=new TrackPath([{x:0,y:10,z:0},{x:0,y:10,z:700},{x:0,y:10,z:1400}],1400,false),half=track.halfWidthAt(700);
  const span={start:100,end:1300,floorY:-20,core:{start:116,end:1284}},levelAt=(x:number,z:number)=>z>=500&&z<=976?-8:undefined;
  const plan=planBridge(span.core,s=>levelAt(0,s));expect(plan.cable).toBe(true);
  const none:DeckSegments={ax:[],az:[],bx:[],bz:[],half:[],traffic:[],road:[]};
  const twins:DeckSegments={ax:[5.7,15.9],az:[0,0],bx:[5.7,15.9],bz:[1400,1400],half:[5,5],traffic:[true,true],road:[0,1]};
  for(const decks of [none,twins]){
    const g=buildBridgeGeometry({track,span,plan,decks,blockers:none,junctions:none,levelAt}),p=g.attributes.position.array;
    let tall=0,zone=0;
    // The camera rides 3–5 m above the road over the ridden lanes: no face reaches into that zone.
    for(let i=0;i<p.length;i+=9){
      const lo=Math.min(p[i+1],p[i+4],p[i+7]),hi=Math.max(p[i+1],p[i+4],p[i+7]);
      if(hi>10+30)tall++;
      if(hi>10+1.3 && lo<10+9){zone++;expect(Math.min(Math.abs(p[i]),Math.abs(p[i+3]),Math.abs(p[i+6]))).toBeGreaterThan(half+1);}
    }
    expect(zone).toBeGreaterThan(0);
    expect(tall).toBeGreaterThan(0);                       // pylons stand tall
    g.dispose();
  }
});

test("the deck never rises through the ridden asphalt, even on a sag curve",()=>{
  // A bridge dipping 4 m over the water and climbing out again (a 47 m vertical radius): the
  // deck top lies 15 mm under the asphalt, so its chords must stay as short as the road's.
  const track=new TrackPath([{x:0,y:10,z:0},{x:0,y:10,z:80},{x:0,y:6,z:110},{x:0,y:10,z:140},{x:0,y:10,z:220}],220,false);
  const span={start:40,end:180,floorY:-10,core:{start:56,end:164}},levelAt=(x:number,z:number)=>z>70&&z<150?0:undefined;
  const none:DeckSegments={ax:[],az:[],bx:[],bz:[],half:[],traffic:[],road:[]};
  const g=buildBridgeGeometry({track,span,plan:planBridge(span.core,s=>s>70&&s<150?0:undefined),decks:none,blockers:none,junctions:none,levelAt});
  const mesh=new Mesh(g,new MeshBasicMaterial()),ray=new Raycaster(),down=new Vector3(0,-1,0),p=new Vector3();
  let checked=0;
  for(let s=60;s<160;s+=.5){
    track.positionAt(p,s);ray.set(new Vector3(p.x,p.y+.5,p.z),down);
    const hit=ray.intersectObject(mesh)[0];if(!hit)continue;
    checked++;expect(hit.point.y).toBeLessThan(p.y+ROAD_SURFACE_LIFT);
  }
  expect(checked).toBeGreaterThan(150);
  g.dispose();
});

test("a low deck over a river stands on piers wherever their tops clear the footings",()=>{
  // A 128 m deck 3 m over the water (the clearance's small class): under its 1.5 m girder the pier's
  // top is 1.5 m up, and the 2.5 m of cap and column a pier needs on land left the river with none.
  // Its footing reaches 2 m into the water; a deck whose girder is under the footing's top has none.
  const span={start:100,end:260,floorY:-20,core:{start:116,end:244}},levelAt=(_x:number,z:number)=>z>126&&z<234?0:undefined;
  const none:DeckSegments={ax:[],az:[],bx:[],bz:[],half:[],traffic:[],road:[]},plan=planBridge(span.core,s=>levelAt(0,s));
  expect(plan.piers.length).toBeGreaterThan(0);
  for(const [deck,piers] of [[3,true],[2,false]] as const){
    const track=new TrackPath([{x:0,y:deck,z:0},{x:0,y:deck,z:180},{x:0,y:deck,z:360}],360,false);
    const g=buildBridgeGeometry({track,span,plan,decks:none,blockers:none,junctions:none,levelAt}),p=g.attributes.position.array;
    for(const s of plan.piers){
      let footing=0;for(let i=0;i<p.length;i+=3)if(Math.abs(p[i+2]-s)<4 && Math.abs(p[i+1]+2)<1e-6)footing++;
      expect(footing>0).toBe(piers);
    }
    g.dispose();
  }
});
