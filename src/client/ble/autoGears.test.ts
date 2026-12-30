import {expect,test} from "bun:test";
import {AutoGears} from "./autoGears";
import {coachHeadwind,requiredCadence,virtualGearPower} from "./virtualGears";
import {roadLoadForce,DRIVETRAIN_EFFICIENCY} from "@shared/ridePhysics";

function sample(auto:AutoGears,gear:number,rpm:number,now:number,grade=0,speedMps=25/3.6){
  return auto.update({gear,cadence:{value:rpm,ts:now},power:{value:180,ts:now},grade,environment:{speedMps},now});
}
test("Auto starts a new ride in a usable ratio instead of a saved spin-out gear",()=>{
  const auto=new AutoGears();
  expect(sample(auto,1,0,0)).toBe(1);
  const gear=sample(auto,1,85,500,0,0);
  expect(requiredCadence(25/3.6,gear)).toBeLessThan(98);
  auto.reset();const moving=sample(auto,1,85,1000,0,40/3.6);
  expect(requiredCadence(40/3.6,moving)).toBeGreaterThan(80);
  expect(requiredCadence(40/3.6,moving)).toBeLessThan(90);
});
test("25 km/h spin-out recovers from about 150 rpm to comfortable cadence without buttons",()=>{
  const auto=new AutoGears();auto.manualShift(-10001);let gear=3,shifts=0;
  expect(requiredCadence(25/3.6,gear)).toBeGreaterThan(145);
  for(let now=0;now<=15000;now+=500){
    const next=sample(auto,gear,requiredCadence(25/3.6,gear),now);
    if(next!==gear){expect(next-gear).toBeLessThanOrEqual(3);shifts++;}gear=next;
  }
  expect(requiredCadence(25/3.6,gear)).toBeLessThanOrEqual(98);
  expect(requiredCadence(25/3.6,gear)).toBeGreaterThanOrEqual(74);
  expect(shifts).toBeGreaterThan(0);expect(shifts).toBeLessThan(8);
});
test("cadence jitter and a single repeated notification cannot cause shifts",()=>{
  const auto=new AutoGears();let gear=sample(auto,12,85,0);
  for(let now=500;now<=15000;now+=500)expect(sample(auto,gear,[77,84,90,96][now/500%4],now)).toBe(gear);
  auto.reset();gear=sample(auto,12,85,0);
  for(let now=500;now<=4000;now+=500)expect(auto.update({gear,cadence:{value:150,ts:500},power:{value:200,ts:now},grade:0,environment:{},now})).toBe(gear);
});
test("valid two-second cadence notifications can shift without reusing an old sample",()=>{
  const auto=new AutoGears();let gear=sample(auto,12,85,0);
  for(let now=2000;now<=8000;now+=2000)gear=sample(auto,gear,105,now);
  expect(gear).toBeGreaterThan(12);
});
test("manual shifts get ten seconds of priority; stopping and stale power cancel pending shifts",()=>{
  const auto=new AutoGears();auto.manualShift(0);
  for(let now=0;now<10000;now+=500)expect(sample(auto,10,140,now)).toBe(10);
  expect(sample(auto,10,140,10000)).toBe(10);expect(sample(auto,10,140,10500)).toBe(10);
  // Far over the cadence band: two or three gears at once, towards the gear for the effort.
  const after=sample(auto,10,140,11000);expect(after).toBeGreaterThanOrEqual(12);expect(after).toBeLessThanOrEqual(13);
  sample(auto,12,150,11500);expect(sample(auto,12,0,12000)).toBe(12);
  expect(sample(auto,12,150,12500)).toBe(12);
  expect(auto.update({gear:12,cadence:{value:150,ts:13000},power:{value:200,ts:0},grade:0,environment:{},now:13000})).toBe(12);
  expect(sample(auto,12,150,13500)).toBe(12);
});
test("Auto downshifts a sustained grind but does not shift while barely pedalling",()=>{
  const auto=new AutoGears();auto.manualShift(-10001);let gear=18;
  for(let now=0;now<5000;now+=500)expect(auto.update({gear,cadence:{value:20,ts:now},power:{value:0,ts:now},grade:.06,environment:{speedMps:4},now})).toBe(gear);
  for(let now=5000;now<=9000;now+=500)gear=sample(auto,gear,30,now,.06,4);
  expect(gear).toBeLessThan(18);expect(gear).toBeGreaterThan(10);
});
test("mild descent spin-out catches the wheel, while a gravity-driven descent stays unloaded",()=>{
  const auto=new AutoGears();auto.manualShift(-10001);let gear=12;
  for(let now=0;now<=14000;now+=500)gear=sample(auto,gear,90,now,-.02,50/3.6);
  expect(virtualGearPower(90,gear,-.02,{speedMps:50/3.6})).toBeGreaterThan(0);
  expect(gear).toBeLessThanOrEqual(24);
  // A steep descent at 65 km/h: at 100 rpm even the top gear can't keep up with gravity; no shifting.
  for(let now=14500;now<=30000;now+=500)expect(sample(auto,gear,100,now,-.12,65/3.6)).toBe(gear);
});
test("closed-loop rider/trainer settles above 25 km/h at normal cadence, and shifts for hills",()=>{
  // Independent crank-energy and road-speed integration, with trainer lag and
  // the production 50 W / 500 ms command ramp. Speed is never derived from RPM.
  for(const riderWatts of [150,250]){
    const auto=new AutoGears(),dt=.05;let gear=3,rpm=85,speed=3,command=0,load=0,shifts=0;
    const settled:Array<{rpm:number;speed:number;gear:number}>=[];
    for(let i=0;i<5400;i++){
      const t=i*dt,grade=t<90?0:t<180?.04:0;
      if(i%10===0){
        const next=sample(auto,gear,rpm,t*1000,grade,speed);if(next!==gear)shifts++;gear=next;
        const target=virtualGearPower(rpm,gear,grade,{speedMps:speed});
        command=target===0?0:Math.max(command-50,Math.min(command+50,target));
      }
      load+=(command-load)*(1-Math.exp(-dt/.65));
      const energy=.5*15*(rpm*Math.PI/30)**2+(riderWatts-load)*dt;
      rpm=Math.sqrt(Math.max(.5*15*(35*Math.PI/30)**2,energy)*2/15)*30/Math.PI;
      speed=Math.max(.5,speed+(riderWatts*DRIVETRAIN_EFFICIENCY/Math.max(.5,speed)-roadLoadForce(speed,grade,85,.32))/85*dt);
      if(i===1799||i===3599||i===5399)settled.push({rpm,speed,gear});
    }
    for(const s of settled){expect(s.rpm).toBeGreaterThan(75);expect(s.rpm).toBeLessThan(100);}
    expect(settled[0].speed*3.6).toBeGreaterThan(25);expect(settled[2].speed*3.6).toBeGreaterThan(25);
    expect(settled[1].gear).toBeLessThan(settled[0].gear);expect(shifts).toBeLessThan(35);
  }
});
test("a steep climb keeps its load at a slow, heavy cadence, and the easiest gear turns 12 % at a normal one",()=>{
  // The force at the pedals is the climb's, however slowly they turn: watts in step with cadence.
  const at=(rpm:number)=>virtualGearPower(rpm,4,.12,{speedMps:2})/rpm;
  expect(at(30)/at(80)).toBeGreaterThan(.97);
  // An average rider (85 kg with the bike) up 12 % in the easiest gear at 70 rpm: within reach.
  expect(virtualGearPower(70,1,.12,{})).toBeLessThan(260);
});
test("into a climb, auto gears shift at once, as many gears as it takes, and the legs never stall",()=>{
  // The closed loop of the last test: a 200 W rider, flat for a minute, then 10 %.
  const auto=new AutoGears(),dt=.05;let gear=12,rpm=85,speed=8,command=0,load=0,minRpm=Infinity,firstShift=Infinity,unloaded=0;
  for(let i=0;i<3600;i++){
    const t=i*dt,grade=t<60?0:.1;
    if(i%10===0){
      const next=auto.update({gear,cadence:{value:rpm,ts:t*1000},power:{value:load,ts:t*1000},grade,environment:{speedMps:speed},now:t*1000});
      if(t>=60&&next<gear&&firstShift===Infinity)firstShift=t-60;
      const target=virtualGearPower(rpm,next,grade,{speedMps:speed});if(t>=60&&target===0)unloaded++;
      // The production command: a shift lands at once, anything else ramps 50 W a write.
      command=target===0?0:next!==gear?target:Math.max(command-50,Math.min(command+50,target));gear=next;
    }
    load+=(command-load)*(1-Math.exp(-dt/.65));
    const energy=.5*15*(rpm*Math.PI/30)**2+(200-load)*dt;
    rpm=Math.sqrt(Math.max(.5*15*(20*Math.PI/30)**2,energy)*2/15)*30/Math.PI;
    speed=Math.max(.5,speed+(200*DRIVETRAIN_EFFICIENCY/Math.max(.5,speed)-roadLoadForce(speed,grade,85,.32))/85*dt);
    if(t>=62)minRpm=Math.min(minRpm,rpm);
  }
  expect(firstShift).toBeLessThan(1.5);
  expect(minRpm).toBeGreaterThan(60);
  expect(unloaded).toBe(0);
  // 200 W up 10 % at 85 kg is 8 km/h: the easiest gear at about 74 rpm.
  expect(gear).toBe(1);expect(rpm).toBeGreaterThan(68);expect(rpm).toBeLessThan(98);
});
test("the coach's wind makes a gear at the rider's cadence cost the coach's watts, on any road",()=>{
  for(const [grade,gear,watts] of [[0,14,250],[.04,8,280],[-.03,20,180],[0,10,120]] as const){
    const wind=coachHeadwind(watts,88,gear,grade,{});
    expect(virtualGearPower(88,gear,grade,{headwindMps:wind})).toBeCloseTo(watts,0);
  }
  // Spinning faster than the cadence it was set for costs more, as on a road.
  const wind=coachHeadwind(250,88,14,0,{});
  expect(virtualGearPower(100,14,0,{headwindMps:wind})).toBeGreaterThan(280);
});
test("auto gears ride the cadence the rider sets (SRAM's pedal speed setpoint): a spinner at 95, a grinder at 75",()=>{
  // The closed loop of the climbing test, a 200 W rider on the flat for two minutes.
  const settle=(targetRpm:number)=>{
    const auto=new AutoGears(),dt=.05;let gear=12,rpm=85,speed=8,command=0,load=0;
    for(let i=0;i<2400;i++){
      const t=i*dt;
      if(i%10===0){
        const next=auto.update({gear,cadence:{value:rpm,ts:t*1000},power:{value:load,ts:t*1000},grade:0,environment:{speedMps:speed},now:t*1000,targetRpm});
        const target=virtualGearPower(rpm,next,0,{speedMps:speed});
        command=target===0?0:next!==gear?target:Math.max(command-50,Math.min(command+50,target));gear=next;
      }
      load+=(command-load)*(1-Math.exp(-dt/.65));
      const energy=.5*15*(rpm*Math.PI/30)**2+(200-load)*dt;
      rpm=Math.sqrt(Math.max(.5*15*(20*Math.PI/30)**2,energy)*2/15)*30/Math.PI;
      speed=Math.max(.5,speed+(200*DRIVETRAIN_EFFICIENCY/Math.max(.5,speed)-roadLoadForce(speed,0,85,.32))/85*dt);
    }
    return {rpm,gear};
  };
  const spin=settle(95),grind=settle(75);
  expect(spin.rpm).toBeGreaterThan(84);expect(spin.rpm).toBeLessThan(108);
  expect(grind.rpm).toBeGreaterThan(64);expect(grind.rpm).toBeLessThan(88);
  expect(grind.gear).toBeGreaterThan(spin.gear);
});

// The road under the legs, as a bike's (the ride-feel review, 2026-10-07).
test("virtual gears: the full draft (52 %), roads to 20 %, the freehub's slack on descents too, and a flat run-out lets go",()=>{
  const env={massKg:83,cdA:.32};
  // A pack's draft takes up to 52 % of the air off, as the ride's own physics does (it stopped at 40 %).
  const pack=virtualGearPower(90,20,0,{...env,speedMps:12,draftReduction:.52}),still=virtualGearPower(90,20,0,{...env,speedMps:12});
  const speed=90/60*4.24*2.105,air=(cdA:number)=>.5*1.225*cdA*speed*speed;
  expect(still-pack).toBeCloseTo((air(.32)-air(.32*.48))*speed/DRIVETRAIN_EFFICIENCY,0);
  // A 20 % wall loads as 20 % (it stopped at 15 %).
  expect(virtualGearPower(60,1,.2,{...env,speedMps:1.2})).toBeGreaterThan(virtualGearPower(60,1,.15,{...env,speedMps:1.2})*1.25);
  // 60 km/h down −5 %, top gear 8 rpm slower than the wheel (within the signals' slack): the load at
  // the legs' own speed, not nothing (it swung between nothing and the wheel's).
  const need=requiredCadence(16.7,24),eased=virtualGearPower(need-8,24,-.05,{...env,speedMps:16.7}),full=virtualGearPower(need+1,24,-.05,{...env,speedMps:16.7});
  expect(eased).toBeGreaterThan(0);expect(eased).toBeLessThan(full);
  // A flat run-out after a descent: the wheel 30 % ahead of the legs turns freely (it was a wall).
  expect(virtualGearPower(70,24,0,{...env,speedMps:16.7})).toBe(0);
  // ...while legs a few per cent behind the ride's speed (independent signals) stay engaged.
  expect(virtualGearPower(85,20,0,{...env,speedMps:requiredCadence(1,20)>0?85/60*4.24*2.105*1.05:0})).toBeGreaterThan(200);
});
test("over a crest Automatic goes to the effort's gear on the descent at once; on a descent too steep for any gear it stays",()=>{
  const auto=new AutoGears();auto.manualShift(-10001);let gear=8;
  // Climbing 8 % at 250 W for a while (the effort known).
  for(let now=0;now<=8000;now+=500)gear=auto.update({gear,cadence:{value:85,ts:now},power:{value:250,ts:now},grade:.08,environment:{speedMps:3.2,massKg:83,cdA:.32},now});
  const climbing=gear;
  // Over the top onto −4 % at the crest's speed: a big gear, engaged, at once.
  gear=auto.update({gear,cadence:{value:85,ts:8500},power:{value:250,ts:8500},grade:-.04,environment:{speedMps:4,massKg:83,cdA:.32},now:8500});
  expect(gear).toBeGreaterThan(climbing+8);
  expect(virtualGearPower(85,gear,-.04,{speedMps:4,massKg:83,cdA:.32})).toBeGreaterThan(125);
});
test("the coach's wind makes its watts on any road the gears load, a 20 % wall included (it read 15 %: 292 W for 200)",()=>{
  const env={massKg:83,cdA:.32};
  for(const [watts,gear,grade] of [[200,1,.18],[200,1,.2],[150,24,-.18]] as const){
    const wind=coachHeadwind(watts,85,gear,grade,env);
    expect(Math.abs(virtualGearPower(85,gear,grade,{...env,headwindMps:wind})-watts)).toBeLessThan(3);
  }
});

// Shifted easier by hand to spin 100+, the rider was shifted back toward 85 rpm ten seconds later,
// again and again (the owner: "auto gear … i need to go 100rpm +").
test("a rider who shifts by hand is taken at their word: auto gears ride the cadence they settle at",()=>{
  const auto=new AutoGears();let gear=sample(auto,12,85,0);
  for(let now=500;now<=5000;now+=500)sample(auto,gear,85,now);
  auto.manualShift(5500);gear=Math.max(1,gear-2);
  for(let now=5500;now<=15500;now+=500)expect(sample(auto,gear,105,now)).toBe(gear);
  // Half the way from 85 to the 105 ridden: 95, whose band holds 105 (no shift back up).
  for(let now=16000;now<=35000;now+=500)expect(sample(auto,gear,105,now)).toBe(gear);
  expect(auto.takeLearned()).toBe(95);
  expect(auto.takeLearned()).toBeNull();
  // Stopping in the hold (no pedalling to learn from) teaches nothing.
  const still=new AutoGears();sample(still,12,85,0);still.manualShift(1000);
  for(let now=1000;now<=12000;now+=500)sample(still,12,0,now);
  expect(still.takeLearned()).toBeNull();
});

// A shift for a climb (its grind taught 65: the flats after rode at 63 rpm), a sprint (taught 120),
// a workout's block: none is the rider's cadence. A sensor that reads every 2 s still teaches.
test("only a shift on the flat, at the rider's usual effort, outside a workout, teaches the cadence",()=>{
  // (`learnFrom`: the workout's end, ms; before it no learning.)
  const ride=(opts:{grade?:number;watts?:number;learn?:boolean;every?:number;learnFrom?:number})=>{
    const auto=new AutoGears(),every=opts.every??500,learnAt=(now:number)=>opts.learnFrom===undefined?opts.learn:now>=opts.learnFrom;let gear=sample(auto,12,85,0);
    for(let now=every;now<=6000;now+=every)gear=auto.update({gear,cadence:{value:85,ts:now},power:{value:200,ts:now},grade:0,environment:{speedMps:25/3.6},now});
    auto.manualShift(6000,learnAt(6000)??true);
    for(let now=6000;now<=20000;now+=every)auto.update({gear,cadence:{value:66,ts:now},power:{value:opts.watts??200,ts:now},grade:opts.grade??0,environment:{speedMps:25/3.6},now,learn:learnAt(now)});
    return auto.takeLearned();
  };
  expect(ride({})).toBe(75);
  expect(ride({grade:.08})).toBeNull();
  expect(ride({watts:600})).toBeNull();
  expect(ride({learn:false})).toBeNull();
  expect(ride({every:2000})).toBe(75);
  // Shifted in a workout's last seconds: what follows its end teaches nothing either.
  expect(ride({learnFrom:12000})).toBeNull();
  expect(ride({learnFrom:7000})).toBeNull();
});

// A 110 rpm rider (the owner's ask: 100 and over): a sensor's few rpm of noise on a descent is no
// spin-out (by 2 rpm it shifted up and back five times in 3 minutes), and an upshift a little over
// the band is one gear, not two.
test("at a 110 rpm target: no upshift for noise on a descent, one gear at a time just over the band",()=>{
  const descent=new AutoGears(),g=12,speed=112/requiredCadence(1,g);let gear=g;
  for(let now=0;now<=12000;now+=500)gear=descent.update({gear,cadence:{value:108,ts:now},power:{value:180,ts:now},grade:-.03,environment:{speedMps:speed},now,targetRpm:110});
  expect(gear).toBe(g);
  const flat=new AutoGears(),sp=125/requiredCadence(1,10);flat.manualShift(-10001);gear=10;const seen:number[]=[];
  for(let now=0;now<=6000;now+=500){gear=flat.update({gear,cadence:{value:requiredCadence(sp,gear),ts:now},power:{value:220,ts:now},grade:0,environment:{speedMps:sp},now,targetRpm:110});seen.push(gear);}
  expect(Math.max(...seen.map((x,i)=>i?x-seen[i-1]:0))).toBe(1);
});

test("a soft-pedalled descent's run-out shifts to the effort's gear: no wall of load, and not gear 1's dead legs",()=>{
  for(const [target,kmh,from] of [[85,58,-.06],[110,58,-.06],[120,60,-.06],[85,65,-.08]] as const){
    const auto=new AutoGears(),v=kmh/3.6,environment={speedMps:v,massKg:83,cdA:.32,ceiling:600},at=(now:number,grade:number,g:number)=>auto.update({gear:g,cadence:{value:target,ts:now},power:{value:30,ts:now},grade,environment,now,targetRpm:target});
    // Down the descent at 30 W in the gear that turns the target at its speed, then onto −1 %.
    let gear=1;for(let g=1;g<=24;g++)if(Math.abs(requiredCadence(v,g)-target)<Math.abs(requiredCadence(v,gear)-target))gear=g;
    auto.manualShift(0);for(let now=0;now<=20000;now+=500)gear=at(now,from,gear);
    gear=at(20500,-.01,gear);
    // (Gear 1 turned free down to 8 km/h; the gear that caught the wheel at once loaded 535 W. The
    // effort's gear turns free to about 24 km/h, then takes the rider's 30 W.)
    expect(virtualGearPower(target,gear,-.01,environment)).toBeLessThan(160);
    expect(v*target/requiredCadence(v,gear)*3.6).toBeGreaterThan(22);
  }
});
