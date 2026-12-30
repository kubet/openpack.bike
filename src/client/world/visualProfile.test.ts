import {test,expect} from "bun:test";
import {Vector3} from "three";
import {TrackPath} from "../track";
import {VisualProfile} from "./visualProfile";

test("visual grading removes short bumps, preserves long hills and straight grades",()=>{
  const points=Array.from({length:501},(_,i)=>({x:i*4,z:0,y:i*.2+20*Math.sin(i*4*Math.PI/1000)+.6*Math.sin(i*4*Math.PI/20)}));
  const profile=new VisualProfile(points,2000,false);
  let error=0,raw=0;
  for(let i=40;i<460;i++){const p=points[i],base=i*.2+20*Math.sin(p.x*Math.PI/1000);error+=(p.y+profile.offset(p.x)-base)**2;raw+=(p.y-base)**2;}
  expect(Math.sqrt(error/420)).toBeLessThan(.16);expect(error).toBeLessThan(raw*.15);
  const slope=points.map(p=>({...p,y:10+p.x*.08})),straight=new VisualProfile(slope,2000,false);
  for(let s=0;s<=2000;s+=3.7)expect(Math.abs(straight.offset(s))).toBeLessThan(1e-9);
});

test("rendered heights change without changing route stationing or resistance grades",()=>{
  const controls=Array.from({length:101},(_,i)=>({x:i*10,z:0,y:.6*Math.sin(i*10*Math.PI/20)+i*.1}));
  const track=new TrackPath(controls,1000,false),original=new TrackPath(controls,1000,false),p=new Vector3(),q=new Vector3();
  track.gradeVisually([{start:400,end:500}],new Uint8Array(track.points.length).fill(1),()=>({y:1,weight:1}));
  expect(track.length).toBe(original.length);expect([...track.controlStations]).toEqual([...original.controlStations]);
  let changed=0;
  for(let s=0;s<=1000;s+=2.5){
    track.physicsTangentAt(p,s);original.tangentAt(q,s);expect(p.distanceTo(q)).toBeLessThan(1e-12);
    track.positionAt(p,s);original.positionAt(q,s);expect(p.x).toBe(q.x);expect(p.z).toBe(q.z);
    if(s>=410&&s<=490)expect(Math.abs(p.y-q.y)).toBeLessThan(1e-9);changed=Math.max(changed,Math.abs(p.y-q.y));
  }
  expect(changed).toBeGreaterThan(.3);
});

test("parallel urban passes share a street level while a mapped upper pass stays separate",()=>{
  // Out along one side of a boulevard, back along its parallel cycle track.
  const points=Array.from({length:201},(_,i)=>i<=100?{x:i*4,z:0,y:1}:{x:(200-i)*4,z:18,y:3});
  const town=new Uint8Array(points.length).fill(1),profile=new VisualProfile(points,800,false,[],town);
  for(let i=30;i<=70;i++){
    const j=200-i,a=points[i].y+profile.offset(i*4),b=points[j].y+profile.offset(j*4);
    expect(Math.abs(a-b)).toBeLessThan(.08);
  }
  const bridge=new VisualProfile(points,800,false,[{start:480,end:720}],town);
  for(let s=480;s<=720;s+=.73)expect(bridge.offset(s)).toBe(0);
  const hill=points.slice(0,101).map(p=>({...p,y:p.x*.08})),graded=new VisualProfile(hill,400,false,[],town);
  for(let s=0;s<=400;s+=1.31)expect(Math.abs(graded.offset(s))).toBeLessThan(1e-9);
});

test("sub-sample structure boundaries stay exact and open endpoints do not drift",()=>{
  const points=Array.from({length:126},(_,i)=>({x:i*8,z:0,y:i*.2+Math.sin(i*2)}));
  const spans=[{start:401.3,end:498.7},{start:651.1,end:652.2}],profile=new VisualProfile(points,1000,false,spans);
  for(const span of spans)for(const s of [span.start,span.start+.001,(span.start+span.end)/2,span.end-.001,span.end])expect(profile.offset(s)).toBe(0);
  for(const s of [0,1000])expect(Math.abs(profile.offset(s))).toBeLessThan(1e-9);
  for(const span of spans)for(const s of [span.start-.001,span.end+.001])expect(Math.abs(profile.offset(s))).toBeLessThan(1e-8);
});

test("closed grading is periodic with a continuous seam and stable repeated passes",()=>{
  const lap=Array.from({length:128},(_,i)=>{const a=i/128*Math.PI*2;return {x:100*Math.cos(a),z:100*Math.sin(a),y:10*Math.sin(a)+.7*Math.sin(a*32)};});
  const points=[...lap,...lap,lap[0]],profile=new VisualProfile(points,1600,true);
  for(let s=0;s<800;s+=3.7)expect(profile.offset(s+800)).toBeCloseTo(profile.offset(s),8);
  expect(profile.offset(-.001)).toBeCloseTo(profile.offset(1599.999),12);
  expect(Math.abs(profile.offset(.001)-profile.offset(-.001))).toBeLessThan(.001);
});

test("land-cover boundaries cannot switch the grading kernel into a road hump",()=>{
  const points=Array.from({length:301},(_,i)=>({x:i*4,z:0,y:2*Math.exp(-(((i*4-600)/85)**2))}));
  const town=Uint8Array.from(points,(_,i)=>i>=150?1:0),profile=new VisualProfile(points,1200,false,[],town);
  const y=(s:number)=>2*Math.exp(-(((s-600)/85)**2))+profile.offset(s);
  for(let s=500;s<700;s+=1)expect(Math.abs(y(s+1)-y(s))).toBeLessThan(.025);
});

test("nearby hillside streets cannot create a steep spike at an overlap cutoff",()=>{
  const points=Array.from({length:401},(_,i)=>i<=200?{x:i*4,z:0,y:i*.4}:{x:(400-i)*4,z:8,y:(400-i)*.44+1});
  const town=new Uint8Array(points.length).fill(1),roads=Int32Array.from(points,(_,i)=>i<=200?1:2),profile=new VisualProfile(points,1600,false,[],town,roads);
  for(let i=40;i<160;i++){
    const s=i*4;
    expect(Math.abs(profile.offset(s))).toBeLessThan(.01);
    expect(Math.abs(profile.offset(s+1)-profile.offset(s))).toBeLessThan(.005);
  }
});

test("parallel routes and paths take the same spatial grade instead of retaining recorded humps",()=>{
  const points=Array.from({length:401},(_,i)=>i<=200?{x:i*4,z:0,y:2+Math.sin(i/6)}:{x:(400-i)*4,z:18,y:4+Math.sin(i/4)});
  const ground=(x:number)=>({y:3+x*.002,weight:1}),profile=new VisualProfile(points,1600,false,[],new Uint8Array(points.length).fill(1),undefined,ground);
  for(let i=30;i<170;i++){
    const j=400-i;
    expect(points[i].y+profile.offset(i*4)).toBeCloseTo(ground(points[i].x).y,8);
    expect(points[j].y+profile.offset(j*4)).toBeCloseTo(ground(points[j].x).y,8);
  }
});
