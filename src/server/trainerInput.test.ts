import {expect,test} from "bun:test";
import {Room} from "./room";
import type {MapData} from "@shared/mapFormat";
function setup(){
  const room=new Room({length:400,controlPoints:[{x:0,y:0,z:0},{x:100,y:0,z:0},{x:100,y:0,z:100},{x:0,y:0,z:100}],meta:{weather:"sunny"}} as MapData);
  const messages:any[]=[];const ws={data:{id:"trainer"},send:(raw:string)=>messages.push(JSON.parse(raw))} as unknown as Parameters<Room["add"]>[0];
  return {room,rider:room.add(ws,"Trainer"),messages,step:()=>((room as unknown as {step():void}).step())};
}
test("trainer watts remain measured watts and measured cadence reaches peers",()=>{
  const {room,rider,messages,step}=setup();
  room.handle(rider,{t:"wattOverride",w:800});room.handle(rider,{t:"input",pedal:1,brake:0,seq:1,trainer:{power:240,cadence:92}});step();
  expect(rider.power).toBe(240);expect(messages.at(-1).riders[0].cadence).toBe(92);
  room.handle(rider,{t:"input",pedal:0,brake:0,seq:2,trainer:{power:0,cadence:90}});step();expect(rider.power).toBe(0);expect(messages.at(-1).riders[0].cadence).toBe(90);
  room.handle(rider,{t:"input",pedal:0,brake:0,seq:3,trainer:{power:2500,cadence:220}});rider.inputAt=Date.now()-2100;step();expect(rider.power).toBe(0);expect(messages.at(-1).riders[0].cadence).toBe(0);
});
test("invalid sensor values cannot poison physics and keyboard remains compatible",()=>{
  const {room,rider,step}=setup();
  room.handle(rider,{t:"input",pedal:1,brake:0,seq:1,trainer:{power:NaN,cadence:Infinity}});step();expect(rider.power).toBe(0);expect(Number.isFinite(rider.s)).toBe(true);
  room.handle(rider,{t:"input",pedal:1,brake:0,seq:2});step();expect(rider.power).toBeGreaterThan(0);expect(rider.cadence).toBeUndefined();
});

test("trainer null is the keyboard, as the Go room reads it (not a 0 W trainer kept in a race)", () => {
  const room = new Room({ length: 400, controlPoints: [{ x: 0, y: 0, z: 0 }, { x: 100, y: 0, z: 0 }, { x: 100, y: 0, z: 100 }, { x: 0, y: 0, z: 100 }], meta: { weather: "sunny" } } as never);
  const rider = room.add({ data: { id: "a" }, send: () => {} } as never, "A");
  room.handle(rider, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: null } as never);
  expect(rider.trainerPower).toBeNull();
  room.handle(rider, { t: "input", pedal: 0, brake: 0, seq: 2, trainer: {} } as never);
  expect(rider.trainerPower).toBe(0);
});
