import {expect,test} from "bun:test";
import {CrankCadence,WheelSpeed,parseCyclingPower,parseCyclingSpeedCadence,parseIndoorBikeData} from "./decoders";
import {parseHrMeasurement} from "./heartRate";
const view=(values:number[])=>new DataView(Uint8Array.from(values).buffer);
test("FTMS optional fields keep power/cadence/heart-rate offsets and units correct",()=>{
  const buffer=new ArrayBuffer(30),v=new DataView(buffer);let o=0;
  const u16=(n:number)=>{v.setUint16(o,n,true);o+=2;};
  u16(0x1ffe);u16(3000);u16(2800);u16(184);u16(180);o+=3;u16(15);u16(235);u16(220);o+=5;v.setUint8(o++,147);v.setUint8(o++,80);u16(120);u16(400);
  const data=parseIndoorBikeData(new DataView(buffer,0,o));
  expect(data.power).toBe(235);expect(data.cadence).toBe(92);expect(data.hr).toBe(147);expect(data.speed).toBeCloseTo(30/3.6);
  expect(parseIndoorBikeData(view([0x45,0,180,0,0,0]))).toMatchObject({cadence:90,power:0}); // More Data: no speed field
  expect(()=>parseIndoorBikeData(view([0x44,0,0,0,180]))).toThrow("Truncated");
  expect(parseIndoorBikeData(view([0x45,0,255,255,255,127])).cadence).toBeUndefined();
});
test("cycling power and CSC derive cadence across 16-bit counter/time rollover",()=>{
  const data=parseCyclingPower(view([0x35,0,250,0,50,0,0,1,0,0,0,0,0,255,255,250,255]));
  expect(data.power).toBe(250);expect(data.crank).toEqual({revolutions:65535,eventTime:65530});
  const clock=new CrankCadence();expect(clock.update(data.crank!,100)).toBeUndefined();
  expect(clock.update({revolutions:0,eventTime:677},800)).toBeCloseTo(90,0);
  expect(clock.update({revolutions:0,eventTime:677},2000)).toBeCloseTo(90,0);
  expect(clock.update({revolutions:0,eventTime:677},3400)).toBe(0);
  expect(parseCyclingSpeedCadence(view([3,1,0,0,0,2,0,7,0,8,0])).crank).toEqual({revolutions:7,eventTime:8});
  expect(()=>parseCyclingPower(view([32,0,100,0,1]))).toThrow();
});
test("HR supports 8/16-bit values, contact flags and rejects truncated optional fields",()=>{
  expect(parseHrMeasurement(view([0,145])).hr).toBe(145);
  expect(parseHrMeasurement(view([7,190,0]))).toMatchObject({hr:190,contact:true});
  expect(()=>parseHrMeasurement(view([1,190]))).toThrow();
  expect(()=>parseHrMeasurement(view([8,145,1]))).toThrow();
});
test("CSC wheel data reads 32-bit revolutions and gives wheel speed across the event-time wrap",()=>{
  const data=parseCyclingSpeedCadence(view([3,0x10,0x27,0,0,0x00,0xfc,7,0,8,0]));
  expect(data.wheel).toEqual({revolutions:10000,eventTime:0xfc00});expect(data.crank).toEqual({revolutions:7,eventTime:8});
  expect(parseCyclingSpeedCadence(view([1,1,0,0,0,2,0])).crank).toBeUndefined();
  expect(()=>parseCyclingSpeedCadence(view([1,1,0,0]))).toThrow();
  const wheel=new WheelSpeed(2.105);expect(wheel.update(data.wheel!,0)).toBeUndefined();
  // 4 turns in one second (1024 ticks, across the 16-bit wrap): 8.42 m/s.
  expect(wheel.update({revolutions:10004,eventTime:(0xfc00+1024)%65536},1000)).toBeCloseTo(8.42,2);
  expect(wheel.update({revolutions:10004,eventTime:(0xfc00+1024)%65536},2500)).toBeCloseTo(8.42,2);
  expect(wheel.update({revolutions:10004,eventTime:(0xfc00+1024)%65536},4100)).toBe(0);
  expect(wheel.update({revolutions:3,eventTime:100},5000)).toBeUndefined(); // the sensor restarted
});
