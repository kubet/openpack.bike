import assert from "node:assert/strict";
import {parseHrMeasurement} from "../../../src/client/ble/heartRate";
import {connectTrainer} from "../../../src/client/ble/trainer";
import {deviceFilters} from "../../../src/client/ble/deviceManager";
import type {SensorReading} from "../../../src/client/ble/types";

const result=JSON.parse(await Bun.stdin.text()) as {service:string;measurement:string;nativeChecks:string;fixtures:{bpm:number;bytes:number[]}[]};
assert.equal(result.nativeChecks,"passed");
assert.equal(result.service,"180D");assert.equal(result.measurement,"2A37");
assert.deepEqual(deviceFilters("hr"),[{services:[0x180d]}]);
assert.equal(result.fixtures.length,250);
for(const fixture of result.fixtures){
  const parsed=parseHrMeasurement(new DataView(Uint8Array.from(fixture.bytes).buffer));
  assert.equal(parsed.hr,fixture.bpm);assert.equal(parsed.contact,undefined);assert.equal(parsed.rr,undefined);
}

class Measurement extends EventTarget {
  value?:DataView;active=false;
  async startNotifications(){this.active=true;return this;}
  async stopNotifications(){this.active=false;return this;}
  emit(bytes:number[]){this.value=new DataView(Uint8Array.from(bytes).buffer);this.dispatchEvent(new Event("characteristicvaluechanged"));}
}
const measurement=new Measurement(),queries:number[]=[],readings:SensorReading[]=[];
const device=Object.assign(new EventTarget(),{id:"standard-hr-test",name:"OpenPack HR",gatt:{
  connected:false,
  async connect(){this.connected=true;return this;},
  disconnect(){this.connected=false;device.dispatchEvent(new Event("gattserverdisconnected"));},
  async getPrimaryService(id:number){
    queries.push(id);assert.equal(typeof id,"number");if(id!==0x180d)throw new Error("Service absent");
    return {async getCharacteristic(id:number){assert.equal(id,0x2a37);return measurement;}};
  },
}});
let disconnected=0;
const sensor=await connectTrainer({device:device as unknown as BluetoothDevice,role:"hr",onReading:r=>readings.push(r),onDisconnect:()=>disconnected++});
assert.equal(sensor.protocol,"Heart Rate");assert.equal(sensor.capabilities?.hr,true);assert.equal(sensor.capabilities?.power,false);
assert.equal(measurement.active,true);assert.ok(queries.includes(0x180d));
for(const fixture of result.fixtures)measurement.emit(fixture.bytes);
assert.deepEqual(readings.map(r=>r.value),result.fixtures.map(r=>r.bpm));
measurement.emit([0]);measurement.emit([0,0]);measurement.emit([0,255]);
assert.equal(readings.length,250,"Invalid samples must not manufacture live readings");
await sensor.disconnect();measurement.emit([0,147]);
assert.equal(measurement.active,false);assert.equal(device.gatt.connected,false);assert.equal(readings.length,250);assert.equal(disconnected,0);
console.log("Watch HR: native GATT factory, stale/backpressure/stop checks, and 250 Swift → standard BLE → game measurements passed.");
