import {expect,test} from "bun:test";
import {FtmsControl} from "./ftmsControl";
class Characteristic extends EventTarget {
  value?:DataView;
  writes:Uint8Array[]=[];
  acknowledge=true;
  /** Acknowledgements lost before the next ones arrive (radio noise). */
  lose=0;
  async writeValueWithResponse(data:Uint8Array){
    this.writes.push(data.slice());
    if(this.lose>0){this.lose--;return;}
    if(this.acknowledge)setTimeout(()=>this.emit([0x80,data[0],1]),2);
  }
  emit(bytes:number[]){this.value=new DataView(Uint8Array.from(bytes).buffer);this.dispatchEvent(new Event("characteristicvaluechanged"));}
}
test("FTMS requests ownership/start and serializes acknowledged, capped grade commands",async()=>{
  const characteristic=new Characteristic(),control=new FtmsControl(characteristic as unknown as BluetoothRemoteGATTCharacteristic,100);
  expect(characteristic.writes.length).toBe(0);
  await control.enable();expect(characteristic.writes.map(x=>x[0])).toEqual([0,7,17]);
  await Promise.all([control.setGrade(.04),control.setGrade(1)]);
  expect(new DataView(characteristic.writes[3].buffer).getInt16(3,true)).toBe(400);
  expect(new DataView(characteristic.writes[4].buffer).getInt16(3,true)).toBe(1500);
  await control.disable();expect(new DataView(characteristic.writes.at(-1)!.buffer).getInt16(3,true)).toBe(0);control.dispose();
});
test("missing acknowledgements fail closed and disconnection rejects an outstanding write",async()=>{
  const characteristic=new Characteristic();characteristic.acknowledge=false;
  const control=new FtmsControl(characteristic as unknown as BluetoothRemoteGATTCharacteristic,15);
  await expect(control.enable()).rejects.toThrow("acknowledge");await expect(control.enable()).rejects.toThrow("reconnecting");control.dispose();
  const another=new FtmsControl(characteristic as unknown as BluetoothRemoteGATTCharacteristic,1000);
  const pending=another.enable().catch(error=>error.message);await Bun.sleep(1);another.dispose();expect(await pending).toContain("disconnected");
});
test("ERG respects target increments and ceiling; zero load pauses a trainer whose minimum is above zero",async()=>{
  const characteristic=new Characteristic(),control=new FtmsControl(characteristic as unknown as BluetoothRemoteGATTCharacteristic,100,{simulation:false,erg:true,powerRange:{min:20,max:900,step:7}});
  await control.enable();expect([...characteristic.writes.at(-1)!]).toEqual([8,2]);
  await control.setPower(150);expect(characteristic.writes.at(-2)![0]).toBe(7);
  expect(new DataView(characteristic.writes.at(-1)!.buffer).getInt16(1,true)).toBe(153);
  await control.setPower(999);const watts=new DataView(characteristic.writes.at(-1)!.buffer).getInt16(1,true);expect(watts).toBeLessThanOrEqual(600);expect((watts-20)%7).toBe(0);
  await control.setPower(0);expect([...characteristic.writes.at(-1)!]).toEqual([8,2]);await control.disable();control.dispose();
});
test("simulation encodes real-captured grade/wind fields and zero-power release avoids unsupported pause",async()=>{
  const characteristic=new Characteristic(),control=new FtmsControl(characteristic as unknown as BluetoothRemoteGATTCharacteristic,100,{simulation:true,erg:true,powerRange:{min:0,max:1500,step:1}});
  await control.enable();
  await control.setSimulation({grade:.01,windMps:0,rollingResistance:.005,windResistance:.2});
  expect([...characteristic.writes.at(-1)!]).toEqual([0x11,0,0,100,0,50,20]);
  await control.setSimulation({grade:0,windMps:1,rollingResistance:.005,windResistance:.2});
  expect([...characteristic.writes.at(-1)!]).toEqual([0x11,232,3,0,0,50,20]);
  await control.setSimulation({grade:-.04,windMps:-2,rollingResistance:.005,windResistance:.2});
  expect(new DataView(characteristic.writes.at(-1)!.buffer).getInt16(1,true)).toBe(-2000);
  await control.disable();expect([...characteristic.writes.at(-1)!]).toEqual([5,0,0]);expect(characteristic.writes.some(w=>w[0]===8)).toBe(false);control.dispose();
});
test("spin-down asks for control, reads the speed band from the reply and relays the trainer's statuses",async()=>{
  const characteristic=new Characteristic();characteristic.acknowledge=false;
  characteristic.writeValueWithResponse=async(data:Uint8Array)=>{characteristic.writes.push(data.slice());setTimeout(()=>characteristic.emit(data[0]===0x13?[0x80,0x13,1,0xa0,0x0f,0x28,0x23]:[0x80,data[0],1]),1);};
  const plain=new FtmsControl(characteristic as unknown as BluetoothRemoteGATTCharacteristic,100);
  expect(plain.startSpinDown).toBeUndefined();
  const control=new FtmsControl(characteristic as unknown as BluetoothRemoteGATTCharacteristic,100,{simulation:true,erg:true,powerRange:{min:0,max:600,step:1},spinDown:true});
  const statuses:number[]=[];
  expect(await control.startSpinDown!(s=>statuses.push(s))).toEqual({low:40,high:90});
  expect(characteristic.writes.map(w=>[...w])).toEqual([[0],[0x13,1]]);
  control.spinDownStatus(4);control.spinDownStatus(2);control.spinDownStatus(4);
  expect(statuses).toEqual([4,2]); // nothing after the result
  plain.dispose();control.dispose();
});
test("a trainer that has no pause (answers it 'not supported') rests at its lightest target instead",async()=>{
  class NoPause extends Characteristic { async writeValueWithResponse(data:Uint8Array){ this.writes.push(data.slice()); setTimeout(()=>this.emit([0x80,data[0],data[0]===8?2:1]),2); } }
  const characteristic=new NoPause(),control=new FtmsControl(characteristic as unknown as BluetoothRemoteGATTCharacteristic,100,{simulation:false,erg:true,powerRange:{min:20,max:900,step:7}});
  await control.enable();
  // Pause refused once: the lightest target (20 W) instead, and Pause isn't asked again.
  expect([...characteristic.writes.at(-2)!]).toEqual([8,2]);
  expect(characteristic.writes.at(-1)![0]).toBe(5);expect(new DataView(characteristic.writes.at(-1)!.buffer).getInt16(1,true)).toBe(20);
  const asked=characteristic.writes.length;
  await control.setPower(150);await control.setPower(0);
  expect(characteristic.writes.slice(asked).some(w=>w[0]===8)).toBe(false);
  expect(new DataView(characteristic.writes.at(-1)!.buffer).getInt16(1,true)).toBe(20);
  control.dispose();
});

// One acknowledgement lost to radio noise: control is asked for again and the command sent once more,
// so a 320 W interval's next target still reaches the trainer. Two in a row is a fault (`timeout`).
test("one lost acknowledgement is retried; a second is a fault the ride reconnects from",async()=>{
  const characteristic=new Characteristic(),control=new FtmsControl(characteristic as unknown as BluetoothRemoteGATTCharacteristic,15,{simulation:false,erg:true,powerRange:{min:0,max:900,step:1}});
  await control.enable();characteristic.writes.length=0;
  characteristic.lose=1;
  await control.setPower(320);
  expect(characteristic.writes.map(w=>w[0])).toEqual([5,0,5]);
  expect(control.lastTarget).toEqual({kind:"power",watts:320});
  characteristic.lose=2;
  const error=await control.setPower(150).then(()=>null,e=>e);
  expect(error?.timeout).toBe(true);
  await expect(control.setPower(100)).rejects.toThrow("reconnecting");
  control.dispose();
});
