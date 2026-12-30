import {afterEach,expect,test} from "bun:test";
import {connectClick2Controller} from "./click2Controller";
import {decodeClick2Packet,click2SideFromInfo,ZWIFT_ASYNC,ZWIFT_RESPONSE,ZWIFT_WRITE} from "./zwiftProtocol";
import {controllerPacket,controllerDisconnected,onControllerAction,useControllers} from "./controllers";
const IDLE=[0x23,8,255,255,255,255,15],PLUS=[0x23,8,255,223,255,255,15],MINUS=[0x23,8,255,253,255,255,15];
const timing={gapMs:1,keepAliveMs:12,inputTimeoutMs:30};
class Characteristic extends EventTarget {
  active=false;value?:DataView;properties={write:false,writeWithoutResponse:true};onWrite?:(bytes:number[])=>void;
  async startNotifications(){this.active=true;return this;}
  async stopNotifications(){this.active=false;return this;}
  async writeValueWithoutResponse(bytes:Uint8Array){this.onWrite?.([...bytes]);}
  async writeValueWithResponse(){throw new Error("Wrong characteristic write mode");}
  emit(bytes:number[]){if(!this.active)return;this.value=new DataView(Uint8Array.from(bytes).buffer);this.dispatchEvent(new Event("characteristicvaluechanged"));}
}
function fixture(stream=true){
  const notify=new Characteristic(),response=new Characteristic(),write=new Characteristic(),writes:number[][]=[];
  const device=new EventTarget() as EventTarget&{id:string;name:string;gatt:any};device.id="click2-test";device.name="Zwift Click";
  device.gatt={connected:true,disconnect:()=>{device.gatt.connected=false;device.dispatchEvent(new Event("gattserverdisconnected"));}};
  const service={getCharacteristic:async(id:string)=>{if(id===ZWIFT_ASYNC)return notify;if(id===ZWIFT_RESPONSE)return response;if(id===ZWIFT_WRITE)return write;throw new Error("Missing characteristic");}};
  let initialized=false;
  write.onWrite=bytes=>{writes.push(bytes);if(bytes.length===8)response.emit(bytes);if(bytes[0]===0&&bytes[2]===16&&stream){if(!initialized){initialized=true;notify.emit(IDLE);}else notify.emit([0x19,16,0]);}};
  const reasons:(string|undefined)[]=[];
  return {device:device as unknown as BluetoothDevice,service:service as unknown as BluetoothRemoteGATTService,notify,response,writes,reasons,lost:(reason?:string)=>reasons.push(reason)};
}
afterEach(()=>{for(const id of Object.keys(useControllers.getState().entries))controllerDisconnected(id);useControllers.setState({lastAction:""});});
test("Click 2 decodes recorded active-low plus/minus/letter packets through the protobuf bitmap",()=>{
  expect(decodeClick2Packet(Uint8Array.from(IDLE))?.buttons).toEqual([]);
  expect(decodeClick2Packet(Uint8Array.from(PLUS))?.buttons).toEqual(["plus"]);
  expect(decodeClick2Packet(Uint8Array.from(MINUS))?.buttons).toEqual(["minus"]);
  expect(decodeClick2Packet(Uint8Array.from([0x23,8,223,223,255,255,15]))?.buttons).toEqual(["b","plus"]);
  expect(decodeClick2Packet(Uint8Array.from([0x23,8,254,255,255,255,15]))?.buttons).toEqual(["left"]);
  expect(()=>decodeClick2Packet(Uint8Array.from([0x23,8,255]))).toThrow();
});
test("native Click 2 sends its activation sequence, verifies data, keeps alive, and cleans up",async()=>{
  const f=fixture(),sensor=await connectClick2Controller(f.device,f.service,f.lost,timing);
  expect(f.writes.slice(0,3)).toEqual([[82,105,100,101,79,110,2,3],[0,8,0],[0,8,16]]);
  expect(sensor.protocol).toBe("Click 2 · Bluetooth");expect(useControllers.getState().entries[f.device.id].packet.model).toBe("Click 2");
  f.notify.emit(PLUS);expect(useControllers.getState().lastAction).toBe("shift-up");f.notify.emit(IDLE);f.notify.emit(MINUS);expect(useControllers.getState().lastAction).toBe("shift-down");
  await Bun.sleep(35);expect(f.writes.length).toBeGreaterThan(3);await sensor.disconnect();const count=f.writes.length;
  await Bun.sleep(25);expect(f.writes.length).toBe(count);expect(useControllers.getState().entries[f.device.id]).toBeUndefined();
});
test("a Click 2 startup acknowledgement without button data is not falsely marked working",async()=>{
  const f=fixture(false);await expect(connectClick2Controller(f.device,f.service,f.lost,timing)).rejects.toThrow("no button data");
  expect(f.device.gatt?.connected).toBe(false);expect(useControllers.getState().entries[f.device.id]).toBeUndefined();expect(f.reasons.length).toBe(1);
});
test("live-captured vendor status does not disconnect a working arrow pod or invent an authorization failure",async()=>{
  const f=fixture(),sensor=await connectClick2Controller(f.device,f.service,f.lost,timing);
  // 2026-09-25, physical left pod, firmware 1.2.0. Device-identifier bytes
  // are redacted; the vendor headers and valid button frames are preserved.
  for(const status of [[255,5,0,250,5,24,10,12,...Array(12).fill(0),32,100,40,100,48,246,22,56,129,23],
    [255,5,0,234,5,24,10,12,...Array(12).fill(0),16,0,24,15,32,0,40,6,48,0],
    [255,3,0,10,33,...Array(33).fill(0)]]){
    f.notify.emit(status);expect(f.device.gatt?.connected).toBe(true);expect(f.reasons).toEqual([]);
  }
  f.notify.emit([0x23,8,253,255,255,255,15]);expect(useControllers.getState().entries[f.device.id].packet.buttons).toEqual(["up"]);
  f.notify.emit(IDLE);f.notify.emit(MINUS);expect(useControllers.getState().lastAction).toBe("shift-down");
  await Bun.sleep(25);expect(f.writes.length).toBeGreaterThan(3);await sensor.disconnect();
});
test("vendor status during initial pairing does not abort the pending first button press",async()=>{
  const f=fixture(false),pairing=connectClick2Controller(f.device,f.service,f.lost,{...timing,inputTimeoutMs:100});
  await Bun.sleep(10);f.notify.emit([255,5,0,250,5,24,10,0]);f.notify.emit([255,5,0,234,5,24,10,0]);
  expect(f.device.gatt?.connected).toBe(true);f.notify.emit(MINUS);
  const sensor=await pairing;expect(sensor.protocol).toBe("Click 2 · Bluetooth");expect(f.reasons).toEqual([]);await sensor.disconnect();
});
test("the captured device-info envelope identifies the arrow pod without guessing from its shared name",async()=>{
  const text=(s:string)=>[...new TextEncoder().encode(s)];
  const info=Uint8Array.from([0x3c,8,0,0x12,0x46,0x0a,0x44,8,0x83,4,0x12,4,0,0,2,1,0x1a,11,...text("Zwift Click"),0x32,15,...text("0B-000000000000"),0x3a,3,...text("B.0"),0x42,4,8,2,16,1,0x48,1,0x50,11,0x5a,12,...text("000000000000")]);
  expect(click2SideFromInfo(info)).toBe("left");expect(click2SideFromInfo(Uint8Array.of(0x3c,8,16))).toBeUndefined();
  const f=fixture(false),pairing=connectClick2Controller(f.device,f.service,f.lost,{...timing,inputTimeoutMs:100});
  await Bun.sleep(10);f.response.emit([...info]);f.notify.emit(MINUS);
  const sensor=await pairing;expect(sensor.protocol).toBe("Click 2 · arrows / −");await sensor.disconnect();
});
test("optional notification channels are subscribed when present but cannot masquerade as button input",async()=>{
  const f=fixture(),extra=new Characteristic(),original=f.service.getCharacteristic.bind(f.service);
  Object.assign(extra.properties,{notify:true});
  f.service.getCharacteristic=async uuid=>uuid==="00000100-19ca-4651-86e5-fa29dcdd09d1"?extra as unknown as BluetoothRemoteGATTCharacteristic:original(uuid);
  const sensor=await connectClick2Controller(f.device,f.service,f.lost,timing);expect(extra.active).toBe(true);
  extra.emit(PLUS);expect(useControllers.getState().entries[f.device.id].packet.buttons).toEqual([]);
  f.notify.emit(MINUS);expect(useControllers.getState().lastAction).toBe("shift-down");await sensor.disconnect();expect(extra.active).toBe(false);
});
test("two pods reporting one Click 2 press cause one shift while rapid real represses are retained",()=>{
  const actions:string[]=[],off=onControllerAction(action=>actions.push(action));
  const plus=decodeClick2Packet(Uint8Array.from(PLUS))!,idle=decodeClick2Packet(Uint8Array.from(IDLE))!;
  controllerPacket("left-pod",plus,100);controllerPacket("right-pod",plus,110);
  expect(actions).toEqual(["shift-up"]);
  controllerPacket("left-pod",idle,120);controllerPacket("left-pod",plus,125);
  controllerPacket("right-pod",idle,130);controllerPacket("right-pod",plus,135);
  expect(actions).toEqual(["shift-up","shift-up"]);off();
});
