import {expect,test} from "bun:test";
import {resolveRideEffort,trainerMessage} from "./rideEffort";
import {CyclingAnimationClock} from "./scene/cyclistAnimation";
const base={mode:"keyboard" as const,pedal:1,override:null,now:1000};
test("keyboard effort animates immediately without waiting for a server snapshot",()=>{
  const clock=new CyclingAnimationClock();
  for(let i=0;i<30;i++){const effort=resolveRideEffort(base);clock.update(1/60,{speedMps:0,powerW:effort.powerW});}
  expect(clock.phase).toBeGreaterThan(.2);expect(clock.cadenceRpm).toBeGreaterThan(70);
  expect(resolveRideEffort({...base,override:0}).powerW).toBe(220);
});
test("measured cadence, including zero, is distinct from trainer power",()=>{
  const input={...base,mode:"trainer" as const,power:{value:0,ts:1000},cadence:{value:90,ts:1000},cadenceConnected:true};
  expect(resolveRideEffort(input)).toMatchObject({powerW:0,cadenceRpm:90});
  expect(resolveRideEffort({...input,cadence:{value:0,ts:1000}}).cadenceRpm).toBe(0);
  expect(resolveRideEffort({...input,now:5000})).toMatchObject({powerW:0,cadenceRpm:0,signal:"stale"});
});

test("measured power fades out over a dropout instead of holding the last watts",()=>{
  const input={...base,mode:"trainer" as const,power:{value:400,ts:1000}};
  expect(resolveRideEffort({...input,now:2400}).powerW).toBe(400);
  expect(resolveRideEffort({...input,now:3250}).powerW).toBeCloseTo(200,5);
  expect(resolveRideEffort({...input,now:3625}).powerW).toBeCloseTo(100,5);
  expect(resolveRideEffort({...input,now:4100})).toMatchObject({powerW:0,signal:"stale"});
});

// The room is told a trainer's reading as the sensor gave it, and nothing once the signal has gone:
// capped at 2500 W a 4000 W glitch passed the room's spike check as real push; sent as 0 W, a rider
// whose power had dropped kept their race at the gun, a segment time and a route badge's metres.
test("the room hears the trainer's reading as it was, and none without one",()=>{
  const input={...base,mode:"trainer" as const,power:{value:4000,ts:1000},cadence:{value:95,ts:1000}};
  const glitch=resolveRideEffort(input);
  expect(glitch.powerW).toBe(2500);
  expect(trainerMessage(glitch,false,false)).toEqual({power:4000,cadence:95});
  const gone=resolveRideEffort({...input,now:5000});
  expect(gone.signal).toBe("stale");
  expect(trainerMessage(gone,false,false)).toEqual({cadence:0});
  expect(trainerMessage(resolveRideEffort({...input,power:{value:230,ts:1000}}),true,true)).toEqual({power:0,cadence:95,est:1});
  expect(trainerMessage(resolveRideEffort(base),false,false)).toBeUndefined();
});
