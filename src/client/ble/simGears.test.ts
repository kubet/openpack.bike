import {expect,test} from "bun:test";
import {RealGear} from "./virtualGears";

test("the real gear is learned from the trainer's speed against steady pedalling; a speed that doesn't follow the legs never stands in",()=>{
  const g=new RealGear(),gear=2.94,speed=(rpm:number)=>rpm/60*gear*2.105;
  for(let t=0;t<6000;t+=500)g.sample(t,speed(88+Math.sin(t)*3),88+Math.sin(t)*3);
  expect(g.ratio).toBeCloseTo(gear,2);
  // The flywheel stands in for the legs: 95 rpm's worth of wheel speed reads 95.
  expect(g.legs(speed(95))).toBeCloseTo(95,6);
  // A trainer that makes its speed from power: the speed wanders against the legs.
  const p=new RealGear();
  for(let t=0;t<10000;t+=500)p.sample(t,7+((t/500)%5),88);
  expect(p.ratio).toBeNull();
  expect(p.legs(9)).toBeUndefined();
});
