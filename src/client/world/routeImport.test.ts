import { expect,test } from "bun:test";
import { Vector3 } from "three";
import { routeFromPoints,joinGpxSegments,importRouteFile,madeUpTimes } from "./routeImport";
import { encodeFitActivity } from "./fitExport";
import { fitCrc,parseFit,readFit } from "./fitImport";
import { createRouteCurve,routeDelta,routeGradeSamples } from "@shared/routeCurve";
import { validateImportedRoute } from "@shared/importedRoute";
import { riddenRoute } from "@shared/routeHooks";
import { TrackPath } from "../track";
import { Room } from "../../server/room";

/** Independent record encoder: exercises both FIT endiannesses, extra fields and compressed timestamps. */
export function fitFixture(little=true):ArrayBuffer {
  const records:number[]=[0x60,0,little?0:1,...(little?[20,0]:[0,20]),5,253,4,0x86,0,4,0x85,1,4,0x85,2,2,0x84,78,4,0x86,1,1,3,0];
  for(let i=0;i<8;i++) {
    const compressed=i>0,buf=new ArrayBuffer(compressed?17:21),v=new DataView(buf);let o=0;
    if(!compressed){v.setUint32(o,1000,little);o+=4;}
    v.setInt32(o,Math.round((45+i*.0005)*2147483648/180),little);o+=4;
    v.setInt32(o,Math.round((19+i*.0005)*2147483648/180),little);o+=4;
    v.setUint16(o,3000+i*10,little);o+=2;v.setUint32(o,3500+i*10,little);o+=4;
    records.push(compressed?0x80|((1000+i)&31):0,...new Uint8Array(buf));
  }
  const bytes=new Uint8Array(14+records.length+2),view=new DataView(bytes.buffer);
  bytes[0]=14;bytes[1]=0x20;view.setUint16(2,2100,true);view.setUint32(4,records.length,true);bytes.set([46,70,73,84],8);
  view.setUint16(12,fitCrc(bytes,0,12),true);bytes.set(records,14);view.setUint16(bytes.length-2,fitCrc(bytes,0,bytes.length-2),true);
  return bytes.buffer;
}
test("FIT position decoder handles compressed/developer records, endian and enhanced altitude",()=>{
  expect(fitCrc(new TextEncoder().encode("123456789"))).toBe(0xbb3d);
  for(const little of [true,false]){
    const buffer=fitFixture(little),points=parseFit(buffer);
    expect(points.length).toBe(8);expect(points[7].lat).toBeCloseTo(45.0035,6);expect(points[7].ele).toBe(214);
    const broken=buffer.slice(0);new Uint8Array(broken)[35]^=1;
    expect(()=>parseFit(broken)).toThrow("checksum");
    expect(()=>parseFit(buffer.slice(0,-1))).toThrow("truncated");
  }
});
test("open GPS routes retain endpoints, unwrap the dateline and interpolate missing altitude",()=>{
  const points=Array.from({length:50},(_,i)=>({lat:45+i*.0001,lon:((179.999+i*.0001+180)%360)-180,ele:i%3===0?100+i:undefined}));
  const {map,warnings}=routeFromPoints("Coastal ride",points,"gpx");
  expect(map.closed).toBe(false);expect(map.length).toBeGreaterThan(500);expect(map.length).toBeLessThan(1000);
  expect(warnings.some(w=>w.includes("interpolated"))).toBe(true);
  const track=new TrackPath(map.controlPoints,map.length,false),start=track.positionAt(new Vector3(),0),end=track.positionAt(new Vector3(),map.length);
  expect(start.distanceTo(end)).toBeGreaterThan(500);
  expect(track.positionAt(new Vector3(),map.length+100).distanceTo(end)).toBeLessThan(1e-6);
  expect(track.positionAt(new Vector3(),-10).distanceTo(start)).toBeLessThan(1e-6);
  expect(routeDelta(map.length,0,map.length,false)).toBe(map.length);
  const ribbon=track.buildRibbon({halfWidth:4.5,segs:30});
  expect(new Vector3().fromBufferAttribute(ribbon.attributes.position,0).distanceTo(new Vector3().fromBufferAttribute(ribbon.attributes.position,60))).toBeGreaterThan(500);ribbon.dispose();
  expect(validateImportedRoute({...map,length:1}).length).toBeCloseTo(map.length,6);
});
test("closed GPS routes remain circuits and malformed/geographically broken tracks fail clearly",()=>{
  const points=Array.from({length:101},(_,i)=>({lat:45+Math.sin(i/100*Math.PI*2)*.005,lon:19+Math.cos(i/100*Math.PI*2)*.005,ele:100}));
  const {map}=routeFromPoints("Circuit",points,"gpx");expect(map.closed).toBe(true);
  expect(createRouteCurve(map.controlPoints,true).getPointAt(1).distanceTo(createRouteCurve(map.controlPoints,true).getPointAt(0))).toBeLessThan(1e-5);
  expect(()=>routeFromPoints("Bad",[{lat:NaN,lon:0},...points],"gpx")).toThrow("invalid");
  expect(()=>routeFromPoints("Gap",[{lat:20,lon:30},...points],"gpx")).toThrow("gap");
  expect(()=>validateImportedRoute({...map,controlPoints:map.controlPoints.map(p=>({...p,x:Infinity}))})).toThrow("coordinate");
});
test("server grades follow the rendered spline and point-to-point riders finish without wrapping",()=>{
  const {map}=routeFromPoints("FIT course",parseFit(fitFixture()),"fit");
  const track=new TrackPath(map.controlPoints,map.length,false),grades=routeGradeSamples(map),tan=new Vector3();
  for(let i=0;i<grades.length;i+=17){track.tangentAt(tan,i/(grades.length-1)*map.length);expect(grades[i]).toBeCloseTo(tan.y/Math.hypot(tan.x,tan.z),6);}
  const room=new Room(map),socket={data:{id:"test"},send:()=>{}} as unknown as Parameters<Room["add"]>[0];
  room.devTools=true;const rider=room.add(socket,"test");room.handle(rider,{t:"teleport",s:map.length+30});
  (room as unknown as {step():void}).step();
  expect(rider.s).toBe(map.length);expect(rider.v).toBe(0);expect(rider.lap).toBe(1);
  room.handle(rider,{t:"teleport",s:0});expect(rider.lap).toBe(0);expect(rider.s).toBe(0);
});

test("nearby ordered pauses reconnect while distinct tracks and large gaps stay selectable",()=>{
  const section=(lat:number,time:number)=>Array.from({length:30},(_,i)=>({lat:lat+i*.0001,lon:19,ele:100,time:time+i*1000}));
  const a=section(45,0),b=section(45.003,31000),c=section(46,100000);
  const joined=joinGpxSegments([a,b,c]);expect(joined.points.length).toBe(60);expect(joined.parts.length).toBe(2);expect(joined.warnings[0]).toContain("Reconnected");
  expect(joinGpxSegments([a,b],["track-a","track-b"]).parts.length).toBe(2);
  expect(joinGpxSegments([a,section(45.003,-40000)]).parts.length).toBe(2);
});

test("a ride keeps its start time through import and server validation", () => {
  const start = Date.UTC(2026, 4, 14, 15, 19, 30);
  const points = Array.from({ length: 80 }, (_, i) => ({ lat: 45.25 + i * .0001, lon: 19.84 + i * .00012, ele: 80, time: start + i * 2000 }));
  const { map } = routeFromPoints("Evening", points, "fit");
  expect(map.meta.imported?.recordedAt).toBe(new Date(start).toISOString());
  expect(validateImportedRoute(map).meta.imported?.recordedAt).toBe(new Date(start).toISOString());
  expect(validateImportedRoute({ ...map, meta: { ...map.meta, imported: { ...map.meta.imported!, recordedAt: "not a date" } } }).meta.imported?.recordedAt).toBeUndefined();
});

test("a ride recorded in Zwift or MyWhoosh is off the map: it rides Stylized, its distance and climbs as ridden, and says why", async () => {
  const T0 = Date.UTC(2026, 9, 1, 18, 0, 0);
  const samples = (lat: number, lon: number) => Array.from({ length: 200 }, (_, i) => ({ t: T0 + i * 1000, d: i * 9, alt: 20 + i * .3, v: 9, p: 220, lat: lat + i * 8e-5, lon }));
  const fitOf = (s: ReturnType<typeof samples>, manufacturer?: number) => {
    const bytes = encodeFitActivity({ samples: s, events: [{ t: T0, kind: "start" }], totals: { distance: 1791, time: 199, climb: 60, energy: 199 * 220, maxSpeed: 9 } });
    // file_id is the first message: its manufacturer (uint16) right after the data header and type.
    if (manufacturer !== undefined) { const view = new DataView(bytes.buffer); expect(view.getUint16(37, true)).toBe(255); view.setUint16(37, manufacturer, true); view.setUint16(bytes.length - 2, fitCrc(bytes, 0, bytes.length - 2), true); }
    return new File([bytes], "ride.fit");
  };
  // Zwift's FIT (its maker, 260), here on London's coordinates: still Zwift's roads.
  expect(readFit(await fitOf(samples(51.5, -.12), 260).arrayBuffer()).manufacturer).toBe(260);
  const zwift = await importRouteFile(fitOf(samples(51.5, -.12), 260));
  expect(zwift.map.meta.geoReference).toBeUndefined();
  expect(zwift.warnings[0]).toMatch(/^Recorded in Zwift/);
  expect(zwift.map.length).toBeGreaterThan(1700);
  // MyWhoosh's (its maker, 331) on Zurich's coordinates: MyWhoosh's roads and climbs, not Zurich's ground.
  const whoosh = await importRouteFile(fitOf(samples(47.33, 8.52), 331));
  expect(whoosh.map.meta.geoReference).toBeUndefined();
  expect(whoosh.warnings[0]).toMatch(/^Recorded in MyWhoosh: its roads are MyWhoosh's own/);
  const ys = whoosh.map.controlPoints.map(p => p.y);
  expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(55);
  // Watopia's made-up Pacific coordinates, whatever recorded them; a real ride stays on the map.
  expect((await importRouteFile(fitOf(samples(-11.64, 166.95)))).map.meta.geoReference).toBeUndefined();
  const real = await importRouteFile(fitOf(samples(45.25, 19.84)));
  expect(real.map.meta.geoReference).toBeDefined();
  expect(real.warnings.some(w => /Zwift/.test(w))).toBe(false);
});

// Recorded tracks as they come off devices (2026-10-05 review): a loop 800 m across, a point a
// second at 5 m, with the faults GPS gives.
const LAT=45.25,LON=19.84;
const at=(e:number,n:number)=>({lat:LAT+n/111320,lon:LON+e/(111320*Math.cos(LAT*Math.PI/180))});
const loop=(ele=(t:number)=>100+30*Math.sin(2*t),timed=true)=>{const R=800,n=Math.round(2*Math.PI*R/5);return Array.from({length:n+1},(_,i)=>{const t=i/n*2*Math.PI;return {...at(R*Math.sin(t),-R+R*Math.cos(t)),ele:ele(t),...(timed?{time:Date.UTC(2026,5,1)+i*1000}:{})};});};
const flatRoad=(len:number,ele:(i:number)=>number)=>Array.from({length:len/5+1},(_,i)=>({...at(i*5,0),ele:ele(i),time:Date.UTC(2026,5,1)+i*1000}));
let seed=7;const noise=()=>{seed=(seed*1103515245+12345)&0x7fffffff;return seed/0x7fffffff-.5;};
const maxGrade=(map:Parameters<typeof routeGradeSamples>[0])=>Math.max(...routeGradeSamples(map).map(Math.abs));

test("a recording's GPS position spikes aren't road; a planned route's points all are",()=>{
  const clean=routeFromPoints("Loop",loop(),"gpx").map.length;
  const spiked=loop().map((p,i)=>i%200===100?{...p,...at(250,250)}:p);
  const r=routeFromPoints("Loop",spiked,"gpx");
  expect(Math.abs(r.map.length-clean)).toBeLessThan(clean*.01);
  expect(r.warnings.some(w=>w.includes("spike"))).toBe(true);
  // Without times (a planned route), or made-up ones (a course's, a second apart however far): kept.
  expect(routeFromPoints("Plan",spiked.map(({time:_,...p})=>p),"gpx").map.length).toBeGreaterThan(clean*1.3);
});

test("a bad elevation sample takes its neighbours' height; a noisy GPS altitude is smoothed, a barometer's kept",()=>{
  const spiked=loop();spiked[300]={...spiked[300],ele:4000};
  expect(maxGrade(routeFromPoints("Loop",spiked,"gpx").map)).toBeLessThan(.09);
  const noisy=routeFromPoints("Road",flatRoad(5000,i=>100+i*5*.02+noise()*16),"gpx");
  expect(maxGrade(noisy.map)).toBeLessThan(.08);
  expect(noisy.warnings.some(w=>w.includes("smoothed over 200 m"))).toBe(true);
  // A barometer's 8 % ramp of 150 m in a flat road: as recorded, no smoothing.
  const ramp=routeFromPoints("Ramp",flatRoad(3000,i=>100+Math.max(0,Math.min(150,i*5-1000))*.08),"gpx");
  expect(maxGrade(ramp.map)).toBeGreaterThan(.07);
  expect(ramp.warnings.some(w=>w.includes("smoothed over 200 m"))).toBe(false);
  // A planned route, a point every 250 m with its hills (60 m up and down): its hills, not noise.
  const planned=Array.from({length:41},(_,i)=>({...at(i*250,0),ele:100+(i%4<2?60:0)}));
  expect(routeFromPoints("Planned",planned,"gpx").warnings.some(w=>w.includes("smoothed over 200 m"))).toBe(false);
});

test("a gap ridden through is a straight road; one that isn't splits the recording into parts",()=>{
  // A 3 km tunnel at 8 m/s: no fixes for 375 s.
  const road=flatRoad(4000,()=>100),tunnel=road.map((p,i)=>i>400?{...p,...at(i*5+3000,0),time:p.time!+375_000}:p);
  const r=routeFromPoints("Tunnel",tunnel,"gpx");
  expect(r.map.length).toBeGreaterThan(6900);
  expect(r.warnings.some(w=>w.includes("straight road across"))).toBe(true);
  // The same gap crossed in 2 s (a car, a jump in the file): two parts to choose from.
  const jump=road.map((p,i)=>i>400?{...p,...at(i*5+3000,0)}:p);
  const parts=joinGpxSegments([jump]);
  expect(parts.parts.length).toBe(2);
  expect(()=>routeFromPoints("Jump",jump,"gpx")).toThrow("gap");
});

/** Points along a straight east-going line from `e0` (m), `step` m and `dt` s apart. */
const east=(e0:number,count:number,step:number,t0:number,dt=1)=>Array.from({length:count},(_,i)=>({...at(e0+i*step,0),ele:100,time:t0+i*dt*1000}));
const reversals=(cp:{x:number;z:number}[])=>{let n=0;for(let i=2;i<cp.length;i++){const ax=cp[i-1].x-cp[i-2].x,az=cp[i-1].z-cp[i-2].z,bx=cp[i].x-cp[i-1].x,bz=cp[i].z-cp[i-1].z;if((ax*bx+az*bz)/(Math.hypot(ax,az)*Math.hypot(bx,bz)||1)<-.5)n++;}return n;};

// A loop recorded on 35 m past its start (stopped a little after the line): a loop that ends where it
// came back to its start; ridden whole, the overrun was a U-turn and back on every lap.
test("a loop recorded past its start ends where it came back to it", () => {
  const R=800,n=Math.round(2*Math.PI*R/5),over=7;
  const pts=Array.from({length:n+over+1},(_,i)=>{const t=i/n*2*Math.PI;return {...at(R*Math.sin(t),-R+R*Math.cos(t)),ele:100,time:Date.UTC(2026,5,1)+i*1000};});
  const {map}=routeFromPoints("Overrun",pts,"gpx");
  expect(map.closed).toBe(true);
  expect(reversals(map.controlPoints)).toBe(0);
  expect(Math.abs(map.length-2*Math.PI*R)).toBeLessThan(15);
});

// Carried by a train mid-recording (33 m/s, a fix a second): not road, and not "spikes" kept one in
// eleven: the ride is in parts either side.
test("a ride by train in the middle is left out, the ride in parts", () => {
  const t0=Date.UTC(2026,5,1),bike=east(0,601,5,t0),train=east(3005,300,33,t0+601_000),after=east(3005+300*33,601,5,t0+901_000);
  const r=joinGpxSegments([[...bike,...train,...after]]);
  expect(r.parts.length).toBe(2);
  expect(r.warnings.some(w=>/faster than a bike/.test(w))).toBe(true);
  expect(r.parts.every(p=>p.points.length<=602)).toBe(true);
});

// One fix at 0,0 split a 20 km ride in two: spikes go before the ride is cut at its gaps.
test("one bad position fix is a spike, not a break in the ride", () => {
  const ride=east(0,4001,5,Date.UTC(2026,5,1));ride[2000]={...ride[2000],lat:0,lon:0};
  const r=joinGpxSegments([ride]);
  expect(r.parts.length).toBe(1);
  expect(r.warnings.some(w=>/Removed 1 GPS position spike/.test(w))).toBe(true);
});

// A planner's route: turn points kilometres apart, no times. Its legs are its roads.
test("a planned route's long legs are its roads", () => {
  const plan=Array.from({length:7},(_,i)=>({...at(i*3000,i%2?400:0),ele:100}));
  const r=joinGpxSegments([plan]);
  expect(r.parts.length).toBe(1);
  expect(routeFromPoints("Plan",r.parts[0].points,"gpx").map.length).toBeGreaterThan(18000);
});

// A café stop without auto-pause: 30 minutes of fixes wandering round one table are one point, not a
// knot of hairpins in the road.
test("a stop without auto-pause is one point, not a knot of hairpins", () => {
  const t0=Date.UTC(2026,5,1),before=east(0,1001,5,t0),stopAt=before.at(-1)!;
  const stop=Array.from({length:1800},(_,i)=>({...at(5000+8*Math.sin(i*1.7),8*Math.cos(i*2.3)),ele:100,time:stopAt.time+(i+1)*1000}));
  const after=east(5005,1000,5,stopAt.time+1801_000);
  const {map}=routeFromPoints("Cafe",[...before,...stop,...after],"gpx");
  expect(reversals(map.controlPoints)).toBe(0);
  expect(Math.abs(map.length-10000)).toBeLessThan(40);
});

// A 600 km brevet was told it had "no continuous rideable part of at least 100 m".
test("a ride longer than a route can be says so", () => {
  const long=east(0,6001,60,Date.UTC(2026,5,1),6);
  expect(()=>joinGpxSegments([long])).toThrow("up to 300 km");
});

// A run of bad elevation readings (20 at 2,500 m on a valley loop) got past the five-sample median: a
// phantom hump, 152 m climbed for 120 and a 20 % max grade. It is the road between the good readings.
test("a run of bad elevation readings is the road between the good ones", () => {
  const clean=routeFromPoints("Loop",loop(),"gpx").map,run=loop();for(let i=300;i<320;i++)run[i]={...run[i],ele:2500};
  const r=routeFromPoints("Loop",run,"gpx");
  expect(maxGrade(r.map)).toBeLessThan(maxGrade(clean)+.005);
  expect(r.warnings.some(w=>/far off their neighbours/.test(w))).toBe(true);
});

// Two segments of one track 500 m apart after a 10-minute pause (walked on): one ride, as the same
// points in one segment are (they were two parts to choose from).
test("segments of one track, paused and walked on, join as a gap in one segment does", () => {
  const t0=Date.UTC(2026,5,1),a=east(0,2001,5,t0),b=east(10500,2001,5,t0+2601_000);
  const r=joinGpxSegments([a,b],["trk","trk"]);
  expect(r.parts.length).toBe(1);
  expect(joinGpxSegments([a,b],["trk","other"]).parts.length).toBe(2);
});

// The server holds the road's own length (its climbs, its curves) to 300 km: one previewed here at
// 299.5 km flat and 301 km as ridden was refused there. Here too, now, with its length said.
test("a route whose road is over 300 km is refused here, as the server does", () => {
  const hills=Array.from({length:5001},(_,i)=>({...at(i*59.9,0),ele:100+150*Math.sin(i*59.9/3000*Math.PI*2),time:Date.UTC(2026,5,1)+i*10_000}));
  expect(()=>routeFromPoints("Hills",hills,"gpx")).toThrow("up to 300 km");
});

// A planner's course: times made up a second a point, however far apart (5-25 m in bends, 40-120 m on
// straights). They were read as a train's: a 60 km course cut into 15 parts, 2 km offered; one with a
// point every 100 m refused. Its times say nothing of speed: one route, no ghost.
test("a course with made-up times is one planned route, not a train ride", () => {
  let r=5;const rand=()=>{r=(r*1103515245+12345)&0x7fffffff;return r/0x7fffffff;};
  const t0=Date.UTC(2026,5,1),course:{lat:number;lon:number;ele:number;time:number}[]=[];
  for(let e=0,i=0;e<60000;i++){e+=Math.floor(e/2000)%2===0?40+rand()*80:5+rand()*20;course.push({...at(e,Math.sin(e/700)*200),ele:200+Math.sin(e/3000)*80,time:t0+i*1000});}
  expect(madeUpTimes(course)).toBe(true);
  const j=joinGpxSegments([course]);
  expect(j.parts.length).toBe(1);
  expect(j.warnings.some(w=>/faster than a bike|spike/.test(w))).toBe(false);
  const m=routeFromPoints("Course",j.points,"gpx");
  expect(m.map.length).toBeGreaterThan(60000);
  expect(m.map.meta.imported?.ride).toBeUndefined();
  const sparse=east(0,251,100,t0);
  expect(routeFromPoints("Sparse",joinGpxSegments([sparse]).points,"gpx").map.length).toBeGreaterThan(24900);
});

// A recording's times are a ride's: a second a point with GPS jitter, and a descent at 112 km/h for
// 10 s (it split the ride and dropped half a kilometre).
test("a ridden recording keeps its times, a fast descent included", () => {
  let r=9;const jitter=()=>{r=(r*1103515245+12345)&0x7fffffff;return (r/0x7fffffff-.5)*3;};
  const t0=Date.UTC(2026,5,1),noisy=east(0,2001,6,t0).map(p=>({...p,...at(0,0),lat:p.lat+jitter()/111320,lon:p.lon}));
  expect(madeUpTimes(noisy)).toBe(false);
  expect(routeFromPoints("Noisy",noisy,"gpx").map.meta.imported?.ride).toBeDefined();
  const ride=[...east(0,600,8,t0),...east(4800,10,31,t0+600_000),...east(5110,600,8,t0+610_000)];
  const j=joinGpxSegments([ride]);
  expect(j.parts.length).toBe(1);
  expect(j.warnings.some(w=>/faster than a bike/.test(w))).toBe(false);
});

// Walked 600 m at 0.5 m/s inside a ride: the stops' rule thinned those points and the ghost passed
// 20 minutes of walking in 15 s. The ghost is every second of the ride; the road keeps its shape.
test("a ride walked in part races a ghost that walks it", () => {
  const t0=Date.UTC(2026,5,1),a=east(0,600,5,t0),walk=east(3000,1200,.5,t0+600_000),b=east(3600,600,5,t0+1_800_000);
  const m=routeFromPoints("Walked",[...a,...walk,...b],"gpx"),ride=m.map.meta.imported!.ride!;
  expect(ride[ride.length-3]).toBeGreaterThan(2350);
  expect(Math.abs(m.map.length-6595)).toBeLessThan(40);
});

// A planner's turn points kilometres apart were refused, then (25 km legs) bridged without a word.
test("a planned route's long straight legs are said", () => {
  const plan=Array.from({length:7},(_,i)=>({...at(i*3000,i%2?400:0),ele:100}));
  expect(routeFromPoints("Plan",plan,"gpx").warnings.some(w=>/points are up to 3\.0 km apart: those legs are straight roads/.test(w))).toBe(true);
});

// A recording's times are a ride's whatever its median: a drive home longer than the ride (70 min
// at 122 km/h after 60 at 25) and a device that repeats its last fix when it has no new one were
// taken for a planner's course: the motorway kept as 169 km of road, a spike baked in, no ghost.
test("a ride with a long drive home, or with repeated fixes, keeps its times", () => {
  const t0=Date.UTC(2026,5,1),home=[...east(0,3600,7,t0),...east(25_200,4200,34,t0+3_600_000)];
  expect(madeUpTimes(home)).toBe(false);
  const j=joinGpxSegments([home]);
  expect(j.points.length).toBeLessThan(3700);
  expect(j.warnings.some(w=>/faster than a bike/.test(w))).toBe(true);
  // 9 m/s, the position new every other second (the fix repeated between): a ride, with its ghost.
  const repeated=east(0,2400,9,t0).map((p,i)=>i%2?{...east(0,2400,9,t0)[i-1],time:p.time}:p);
  expect(madeUpTimes(repeated)).toBe(false);
  expect(routeFromPoints("Repeated",repeated,"gpx").map.meta.imported?.ride).toBeDefined();
});

// An imperial rider read the importer in km: parts, gaps, the limit.
test("the importer speaks the rider's units", async () => {
  const { useUnits } = await import("../units");
  useUnits.setState({ units: "imperial" });
  try {
    const t0=Date.UTC(2026,5,1),a=east(0,2001,5,t0),b=east(13000,2001,5,t0+2601_000);
    expect(joinGpxSegments([a,b]).parts.map(p=>p.label)).toEqual(["Part 1 · 6.21 mi","Part 2 · 6.21 mi"]);
    expect(()=>joinGpxSegments([east(0,6001,60,t0,6)])).toThrow("This ride is 224 mi: a route can be up to 186 mi.");
  } finally { useUnits.setState({ units: "metric" }); }
});

test("an out-and-back and hill repeats import whole, and the server takes them", () => {
  // 3 km north at 2 %, a point every 10 m, then back on the same points; and three times up and
  // down a 600 m climb at 8 %.
  const at = (i: number, ele: number) => ({ lat: 45.25 + i * 10 / 111195, lon: 19.84, ele });
  const out = Array.from({ length: 301 }, (_, i) => at(i, 100 + i * .2));
  const hill = Array.from({ length: 61 }, (_, i) => at(i, 100 + i * .8)), repeat = [...hill, ...hill.slice(1, -1).reverse()];
  // (Each turn's tip may fall between the 15 m samples: up to a sample short per leg; the hills turn
  // six times in 3.6 km.)
  for (const [points, metres, climb, within] of [[[...out, ...out.slice(0, -1).reverse()], 6000, 60, .005], [[...repeat, ...repeat, ...repeat, hill[0]], 3611, 144, .03]] as const) {
    const { map } = routeFromPoints("There and back", points.map((p, i) => ({ ...p, time: Date.UTC(2026, 5, 1, 8) + i * 2000 })), "gpx");
    const server = validateImportedRoute(map);
    expect(Math.abs(server.length - metres) / metres).toBeLessThan(within);
    // Ridden as previewed.
    expect(riddenRoute(server).length).toBe(server.length);
    const ys = map.controlPoints.map(p => p.y);
    let up = 0; for (let i = 1; i < ys.length; i++) up += Math.max(0, ys[i] - ys[i - 1]);
    expect(Math.abs(up - climb) / climb).toBeLessThan(.1);
  }
});

test("short repeats ride as previewed, and a route with no turn back is saved as before", () => {
  // Up and down a 90-150 m stretch two or four times, a point every 7 m with a metre of GPS noise.
  let seed = 3; const noise = () => ((seed = seed * 16807 % 2147483647) / 2147483647 - .5) * 2;
  const at = (x: number, z: number, i: number) => ({ lat: 45.25 + x / 111195, lon: 19.84 + z / 78300, ele: 100, time: Date.UTC(2026, 5, 1, 8) + i * 1000 });
  for (const leg of [90, 120, 150]) for (const laps of [2, 4]) {
    const one = Array.from({ length: Math.floor(leg / 7) + 1 }, (_, i) => i * 7), xs = [0];
    for (let lap = 0; lap < laps; lap++) xs.push(...one.slice(1), ...one.slice(0, -1).reverse());
    const { map } = routeFromPoints("Repeats", xs.map((x, i) => at(x + noise(), noise(), i)), "gpx");
    const server = validateImportedRoute(map);
    expect(riddenRoute(server).length).toBe(map.length);
    expect(server.meta.imported?.turns).toBe(true);
  }
  // A loop: nothing to mark, so its id stays the one it had (to be prepared on real streets too).
  const loop = Array.from({ length: 120 }, (_, i) => at(300 * Math.cos(i / 120 * 2 * Math.PI), 300 * Math.sin(i / 120 * 2 * Math.PI), i));
  for (const prepared of [false, true]) expect(validateImportedRoute(routeFromPoints("Loop", [...loop, loop[0]], "gpx").map, prepared).meta.imported?.turns).toBeUndefined();
});
