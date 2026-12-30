import {expect,test} from "bun:test";
import {connectTrainer} from "./trainer";
import type {SensorReading} from "./types";
class Characteristic extends EventTarget {
  value?:DataView;active=false;
  async startNotifications(){this.active=true;return this;}
  async stopNotifications(){this.active=false;return this;}
  emit(bytes:number[]){this.value=new DataView(Uint8Array.from(bytes).buffer);this.dispatchEvent(new Event("characteristicvaluechanged"));}
}
function device(services:Map<number,Map<number,Characteristic>>){
  const object=new EventTarget() as EventTarget&{id:string;name:string;gatt:any};object.id="mock";object.name="VANRYSEL-HT-test";const order:number[]=[];
  object.gatt={connected:false,connect:async()=>{object.gatt.connected=true;return object.gatt;},disconnect:()=>{object.gatt.connected=false;object.dispatchEvent(new Event("gattserverdisconnected"));},
    getPrimaryService:async(id:number)=>{order.push(id);const chars=services.get(id);if(!chars)throw new Error("Missing service");return {getCharacteristic:async(id:number)=>{const c=chars.get(id);if(!c)throw new Error("Missing characteristic");return c;}};}};
  return {device:object as unknown as BluetoothDevice,order};
}
test("FTMS is preferred while Cycling Power is a usable fallback",async()=>{
  const ftms=new Characteristic(),cps=new Characteristic(),readings:SensorReading[]=[];
  const both=device(new Map([[0x1826,new Map([[0x2ad2,ftms]])],[0x1818,new Map([[0x2a63,cps]])]]));
  let lost=0;const sensor=await connectTrainer({device:both.device,onReading:r=>readings.push(r),onDisconnect:()=>lost++});
  expect(both.order[0]).toBe(0x1826);expect(sensor.protocol).toBe("FTMS");
  ftms.emit([0x44,0,0,0,180,0,240,0]);cps.emit([0,0,100,0]);
  expect(readings.filter(r=>r.kind==="power").map(r=>r.value)).toEqual([240]);
  both.device.gatt!.disconnect();const count=readings.length;ftms.emit([0x44,0,0,0,180,0,240,0]);expect(readings.length).toBe(count);expect(lost).toBe(1);
  const fallback=device(new Map([[0x1818,new Map([[0x2a63,cps]])]])),values:SensorReading[]=[];
  const second=await connectTrainer({device:fallback.device,onReading:r=>values.push(r),onDisconnect:()=>{}});
  cps.emit([0x20,0,200,0,1,0,0,0]);cps.emit([0x20,0,200,0,2,0,0,4]);
  expect(second.protocol).toBe("Cycling Power");expect(values.some(r=>r.kind==="cadence"&&r.value===60)).toBe(true);await second.disconnect();
});
