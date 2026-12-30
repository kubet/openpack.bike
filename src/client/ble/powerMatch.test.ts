import {expect,test} from "bun:test";
import {MATCH_WINDOW_MS,PowerMatch} from "./powerMatch";

const ride=(m:PowerMatch,meter:number,trainer:number,from:number,seconds:number)=>{for(let t=0;t<seconds*1000;t+=500)m.sample(meter,trainer,from+t);return from+seconds*1000;};

test("learns the trainer/meter ratio over whole windows and maps meter watts to the trainer's",()=>{
  const m=new PowerMatch("a|b");
  let t=ride(m,210,200,0,MATCH_WINDOW_MS/1000);
  expect(m.active).toBe(false); // the first window closes with the next sample
  t=ride(m,210,200,t,1);
  expect(m.windows).toBe(1);expect(m.ratio).toBeCloseTo(200/210,4);
  expect(Math.round(m.trainerWatts(200))).toBe(190);
});
test("coasting, short windows and implausible ratios leave the match alone",()=>{
  const m=new PowerMatch("a|b");
  let t=ride(m,30,25,0,11); // below the floor: no samples
  t=ride(m,300,120,t,11);   // 0.4: a dropout, not calibration
  expect(m.windows).toBe(0);expect(m.ratio).toBe(1);
  for(let i=0;i<5;i++)m.sample(250,240,t+i*500); // 5 pairs then a gap
  m.sample(250,240,t+30_000);
  expect(m.windows).toBe(0);
});
test("moves slowly after the first windows and is not applied beyond believable limits",()=>{
  const m=new PowerMatch("a|b");
  let t=0;for(let i=0;i<6;i++)t=ride(m,200,196,t,10);
  expect(m.ratio).toBeCloseTo(.98,3);
  t=ride(m,200,180,t,10);t=ride(m,200,180,t,1);
  expect(m.ratio).toBeCloseTo(.964,3); // a fifth of the way from 0.98 toward 0.9
  const off=new PowerMatch("a|b",1.3,3);
  expect(off.active).toBe(false);expect(off.trainerWatts(200)).toBe(200);
});
test("a step in effort doesn't move the match: pairs count once the meter has held steady 3 s",()=>{
  // Converged at 1.0; then 150→300 W with the trainer 2 s behind (reading 150 for those 2 s).
  const m=new PowerMatch("a|b",1,5);
  let t=ride(m,150,150,0,20);
  for(let i=0;i<40;i++){const now=t+i*500;m.sample(300,i<4?150:300,now);}
  t+=20_000;t=ride(m,300,300,t,1);
  expect(m.ratio).toBeCloseTo(1,3);
});
