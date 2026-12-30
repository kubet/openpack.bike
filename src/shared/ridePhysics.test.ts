import {expect,test} from "bun:test";
import {aerodynamicForce,roadLoadForce,headwindForHeading,windForWeather,DRIVETRAIN_EFFICIENCY} from "./ridePhysics";
import { onOwnLegs, rise, towedAlong } from "./ridePhysics";
import {requiredCadence,virtualGearState,virtualGearPower} from "../client/ble/virtualGears";
test("road load matches SI force reference and distinguishes headwind, tailwind and grade",()=>{
  // 85 kg, CdA .32, Crr .004, rho 1.225 at 10 m/s: 19.6 N aero + 3.334261 N rolling.
  expect(roadLoadForce(10,0,85,.32)).toBeCloseTo(22.934261,6);
  expect(roadLoadForce(10,0,85,.32)*10/DRIVETRAIN_EFFICIENCY).toBeCloseTo(236.4356804,5);
  expect(roadLoadForce(10,0,85,.32,5)).toBeGreaterThan(roadLoadForce(10,0,85,.32,0));
  expect(roadLoadForce(10,0,85,.32,-5)).toBeLessThan(roadLoadForce(10,0,85,.32,0));
  expect(roadLoadForce(10,.06,85,.32)).toBeGreaterThan(roadLoadForce(10,0,85,.32));
  expect(roadLoadForce(10,-.08,85,.32)).toBeLessThan(0);
  expect(aerodynamicForce(3,-8,.32)).toBeLessThan(0);
});
test("wind direction projects onto rider heading consistently",()=>{
  const wind={direction:0,speed:5,gust:0};
  expect(headwindForHeading(wind,-1,0)).toBe(5);expect(headwindForHeading(wind,1,0)).toBe(-5);expect(headwindForHeading(wind,0,1)).toBeCloseTo(0);
  expect(windForWeather("windy")).toEqual(windForWeather("wind"));
});
test("50 km/h coasting depends on gearing and cadence, not an arbitrary speed cutoff",()=>{
  const speed=50/3.6;
  expect(requiredCadence(speed,24)).toBeCloseTo(72.1098030,4);
  expect(requiredCadence(speed,12)).toBeGreaterThan(160);
  expect(virtualGearState(90,12,-.02,{speedMps:speed}).watts).toBe(0);
  expect(virtualGearState(90,12,-.02,{speedMps:speed}).coasting).toBe(true);
  expect(virtualGearPower(90,24,-.02,{speedMps:speed})).toBeGreaterThan(0);
  expect(virtualGearPower(90,24,-.12,{speedMps:speed})).toBe(0);
  expect(virtualGearPower(0,24,.1,{speedMps:speed})).toBe(0);
});
test("wind, hills and drafting affect smart-gear watts while output remains bounded",()=>{
  const base=virtualGearPower(90,12,0);
  expect(virtualGearPower(90,12,.03)).toBeGreaterThan(base);
  expect(virtualGearPower(90,12,0,{headwindMps:5})).toBeGreaterThan(base);
  expect(virtualGearPower(90,12,0,{headwindMps:-5})).toBeLessThan(base);
  expect(virtualGearPower(90,12,0,{draftReduction:.4})).toBeLessThan(base);
  expect(virtualGearPower(220,24,.15,{headwindMps:20,massKg:120})).toBe(600);
});
test("2.5–3.2% climbs increase load continuously across the former freehub threshold",()=>{
  for(const rpm of [85,89,90]){
    let previous=0;
    for(const grade of [.025,.027,.029,.03,.032]){
      const load=virtualGearState(rpm,12,grade,{speedMps:7.25});
      expect(load.coasting).toBe(false);expect(load.watts).toBeGreaterThan(200);
      expect(load.watts).toBeGreaterThan(previous);previous=load.watts;
      // Crossing the independently simulated wheel speed must not unload a climb.
      for(const speedMps of [6,7.8,8.5])expect(virtualGearPower(rpm,12,grade,{speedMps})).toBeCloseTo(load.watts,8);
    }
  }
});
test("small cadence changes on a steady climb cannot switch hundreds of watts on/off",()=>{
  const loads=[85,86,87,88,89].map(rpm=>virtualGearPower(rpm,12,.02,{speedMps:7.25,headwindMps:2}));
  // Previously 17 W at 85 rpm and 282 W at 89 rpm on this exact steady road.
  expect(Math.min(...loads)).toBeGreaterThan(250);
  expect(Math.max(...loads)-Math.min(...loads)).toBeLessThan(25);
});

test("towed in a group, a rider pushing half what the road takes or as hard as the group pulls is on their own legs; one carried isn't", () => {
  expect(onOwnLegs(0, 0, 20)).toBe(true);
  expect(onOwnLegs(-8, 0, 20)).toBe(true);
  expect(onOwnLegs(8, 12, 20)).toBe(true);
  // Into a climb: 16 N of legs against 72 N of road and the group's 10 N; the speed carried pays the rest.
  expect(onOwnLegs(10, 16, 72)).toBe(true);
  // Pulled back up to speed after a pause: the group's 40 N, the legs' 30 N, the road's 20 N.
  expect(onOwnLegs(40, 30, 20)).toBe(true);
  expect(onOwnLegs(20, 9, 30)).toBe(false);
  expect(onOwnLegs(20, 0, 20)).toBe(false);
});

test("the height gained along a road is the slope's rise: 100 m of road at 10 % rises 9.95 m, not 10", () => {
  expect(rise(.1, 100)).toBeCloseTo(9.950, 3);
  expect(rise(0, 100)).toBe(0);
  expect(rise(-.05, 100)).toBeLessThan(0);
});

test("kept together on smart gears, the trainer's load holds while the group pulls (no freehub flicker)",()=>{
  // The room's tow (a ±3 m band, 4 N/m, 30 N per m/s, ±40 N), the 500 ms gear writes, a trainer that
  // takes 2 s to reach its target: a rider in gear 10 at 90 rpm (6.44 m/s) with a group at 7.7 m/s.
  const run=(towed:(towN:number,driveN:number,resistanceN:number)=>boolean)=>{
    const mass=85,cdA=.32,group=7.7,dt=1/60;let s=-6,v=group,sg=0,p=0,target=0,towN=0,drive=0,res=0,flips=0,was:boolean|null=null,lastWrite=-1;const loads:number[]=[];
    for(let t=0;t<30;t+=dt){
      if(t-lastWrite>=.5){lastWrite=t;const now=towed(towN,drive,res);if(was!==null&&was!==now)flips++;was=now;
        target=virtualGearState(90,10,0,{massKg:mass,cdA,headwindMps:0,speedMps:now?undefined:v}).watts;if(t>10)loads.push(target);}
      p+=(target-p)*Math.min(1,dt/2);sg+=group*dt;
      const gap=s-sg,past=gap>3?gap-3:gap<-3?gap+3:0;towN=past===0?0:Math.max(-40,Math.min(40,-4*past-30*(v-group)));
      res=roadLoadForce(v,0,mass,cdA);drive=p*DRIVETRAIN_EFFICIENCY/Math.max(v,.5);
      v=Math.max(0,v+(drive-res+towN)/mass*dt);s+=v*dt;
    }
    return {flips,low:Math.min(...loads),high:Math.max(...loads)};
  };
  const held=run(towN=>towedAlong(towN));
  expect(held.flips).toBeLessThanOrEqual(1);
  expect(held.high-held.low).toBeLessThan(1);
  expect(held.low).toBeGreaterThan(50);
  // (The legs' share as the flag fed itself: the load flickered between its watts and nothing.)
  const fed=run((towN,driveN,resistanceN)=>!onOwnLegs(towN,driveN,resistanceN));
  expect(fed.flips).toBeGreaterThan(10);
});
