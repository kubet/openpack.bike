/** OpenPack's native Click 2 driver. Independently implemented from published
 * wire observations; protocol references are recorded in CONTROLLERS.md. */
import {EMPTY_CAPABILITIES,type ConnectedSensor} from "./types";
import {ZWIFT_ASYNC,ZWIFT_RESPONSE,ZWIFT_WRITE,decodeClick2Packet,click2SideFromInfo,protobufFields} from "./zwiftProtocol";
import {controllerPacket,controllerHeartbeat,controllerDisconnected} from "./controllers";
import {deviceTrace} from "./diagnostics";
import {gattWrite} from "./gattWrite";

const START=Uint8Array.of(0x52,0x69,0x64,0x65,0x4f,0x6e,2,3);
const IDENTIFY=Uint8Array.of(0,8,0),KEEPALIVE=Uint8Array.of(0,8,16);
const EXTRA_NOTIFICATIONS=["00000100","00000101","00000102"].map(prefix=>`${prefix}-19ca-4651-86e5-fa29dcdd09d1`);
interface Timing {gapMs:number;keepAliveMs:number;inputTimeoutMs:number}
const DEFAULT_TIMING:Timing={gapMs:100,keepAliveMs:5000,inputTimeoutMs:45000};
export async function connectClick2Controller(device:BluetoothDevice,service:BluetoothRemoteGATTService,onDisconnect:(reason?:string)=>void,timing:Timing=DEFAULT_TIMING):Promise<ConnectedSensor>{
  let closed=false,verified=false,heartbeat:ReturnType<typeof setInterval>|undefined,timeout:ReturnType<typeof setTimeout>|undefined;
  let side:"left"|"right"|undefined;
  let resolve!:()=>void,reject!:(error:Error)=>void;
  const input=new Promise<void>((ok,fail)=>{resolve=ok;reject=fail;});input.catch(()=>{});
  const subscriptions:{char:BluetoothRemoteGATTCharacteristic;listener:EventListener}[]=[];
  const cleanup=()=>{clearInterval(heartbeat);clearTimeout(timeout);for(const {char,listener} of subscriptions)char.removeEventListener("characteristicvaluechanged",listener);device.removeEventListener("gattserverdisconnected",lost);controllerDisconnected(device.id);};
  const stop=(reason:string)=>{if(closed)return;closed=true;cleanup();reject(new Error(reason));device.gatt?.disconnect();onDisconnect(reason);};
  const lost=()=>{if(closed)return;closed=true;cleanup();reject(new Error("Click 2 disconnected during pairing."));onDisconnect();};
  device.addEventListener("gattserverdisconnected",lost);
  try{
    const notify=await service.getCharacteristic(ZWIFT_ASYNC),write=await service.getCharacteristic(ZWIFT_WRITE);
    let response:BluetoothRemoteGATTCharacteristic|undefined;
    try{response=await service.getCharacteristic(ZWIFT_RESPONSE);}catch{}
    const extras:BluetoothRemoteGATTCharacteristic[]=[];
    // Match the notification subscriptions used in the successful physical
    // firmware-1.2.0 capture. These are optional, read-only subscriptions.
    for(const uuid of EXTRA_NOTIFICATIONS){
      try{const char=await service.getCharacteristic(uuid);if(char.properties.notify||char.properties.indicate)extras.push(char);}catch{}
    }
    let queue=Promise.resolve();
    const send=(bytes:Uint8Array<ArrayBuffer>)=>{
      const operation=queue.then(async()=>{
        if(closed||!device.gatt?.connected)throw new Error("Click 2 disconnected.");
        deviceTrace(device.id,"Click 2 command",bytes);
        if(write.properties?.writeWithoutResponse&&write.writeValueWithoutResponse)await write.writeValueWithoutResponse(bytes);
        else await gattWrite(write,bytes);
      });queue=operation.catch(()=>{});return operation;
    };
    for(const char of [notify,...(response?[response]:[]),...extras]){
      const listener:EventListener=()=>{
        if(closed||!char.value)return;const v=char.value,bytes=new Uint8Array(v.buffer,v.byteOffset,v.byteLength);
        deviceTrace(device.id,"Click 2 notification",bytes);
        if(char===response){side=click2SideFromInfo(bytes)??side;return;}
        // Real left-pod capture: FF 05 00 FA 05 / EA 05 and FF 03 packets
        // were followed by normal button input beyond 100 seconds. They are
        // NOT sufficient evidence of a stopped/unauthorized session.
        if(char!==notify||bytes[0]===0xff)return;
        try{
          const packet=decodeClick2Packet(bytes);
          if(packet){controllerPacket(device.id,packet,performance.now(),10000);verified=true;resolve();}
          else if((bytes.length===1&&bytes[0]===0x15)||(bytes[0]===0x19&&bytes.length<=16)){
            if(bytes[0]===0x19)protobufFields(bytes.subarray(1));controllerHeartbeat(device.id);
          }
        }catch(error){deviceTrace(device.id,`Ignored invalid Click 2 packet: ${(error as Error).message}`);}
      };
      char.addEventListener("characteristicvaluechanged",listener);subscriptions.push({char,listener});
      try{await char.startNotifications();}
      catch(error){if(!extras.includes(char))throw error;char.removeEventListener("characteristicvaluechanged",listener);deviceTrace(device.id,`Optional notification unavailable: ${char.uuid}`);}
    }
    for(const bytes of [START,IDENTIFY,KEEPALIVE]){await send(bytes.slice());await new Promise<void>(done=>setTimeout(done,timing.gapMs));}
    // Idle acknowledgements alone cannot mark a controller as working.
    heartbeat=setInterval(()=>{send(KEEPALIVE.slice()).catch(error=>stop(error.message));},timing.keepAliveMs);
    if(!verified)timeout=setTimeout(()=>stop("Click 2 connected, but no button data arrived. Press and release a button after selecting it, then retry. Copy connection diagnostics if it remains silent."),timing.inputTimeoutMs);
    await input;clearTimeout(timeout);
    return {id:device.id,name:device.name??"Click 2",kind:"controller",protocol:side==="left"?"Click 2 · arrows / −":side==="right"?"Click 2 · letters / +":"Click 2 · Bluetooth",capabilities:{...EMPTY_CAPABILITIES,controller:true},
      async disconnect(){if(closed)return;closed=true;cleanup();for(const {char} of subscriptions){try{await char.stopNotifications();}catch{}}device.gatt?.disconnect();}};
  }catch(error){closed=true;cleanup();device.gatt?.disconnect();throw error;}
}
