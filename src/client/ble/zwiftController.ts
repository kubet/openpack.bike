import {EMPTY_CAPABILITIES,type ConnectedSensor} from "./types";
import {ZWIFT_SERVICES,ZWIFT_ASYNC,ZWIFT_WRITE,ZWIFT_RESPONSE,RIDE_ON,isRideOn,decodeControllerPacket,protobufFields} from "./zwiftProtocol";
import {createZapHandshake,type ZapCipher} from "./zwiftCrypto";
import {controllerPacket,controllerHeartbeat,controllerDisconnected} from "./controllers";
import {gattWrite} from "./gattWrite";
import {deviceTrace} from "./diagnostics";

/** Supports documented Click v1, legacy Play encryption, and plaintext Ride packets.
 *  Vendor-locked firmware is reported as unsupported rather than marked ready. */
export async function connectZwiftController(device:BluetoothDevice,onDisconnect:()=>void):Promise<ConnectedSensor>{
  if(!device.gatt)throw new Error("Controller has no GATT connection.");
  const listeners:{char:BluetoothRemoteGATTCharacteristic;fn:EventListener}[]=[];
  let closed=false,phase:"plain"|"key"|"encrypted"="plain",cipher:ZapCipher|undefined,handshake:Awaited<ReturnType<typeof createZapHandshake>>|undefined;
  let ready=false,model="Zwift controller",processing=Promise.resolve(),failures=0;
  let finish!:()=>void,fail!:(error:Error)=>void;
  const initialized=new Promise<void>((resolve,reject)=>{finish=resolve;fail=reject;});initialized.catch(()=>{});
  const timers:ReturnType<typeof setTimeout>[]=[];
  const cleanup=()=>{timers.forEach(clearTimeout);for(const {char,fn} of listeners)char.removeEventListener("characteristicvaluechanged",fn);device.removeEventListener("gattserverdisconnected",lost);controllerDisconnected(device.id);};
  const lost=()=>{if(closed)return;closed=true;cleanup();fail(new Error("Controller disconnected while pairing."));onDisconnect();};
  device.addEventListener("gattserverdisconnected",lost);
  try{
    const server=await device.gatt.connect();let service:BluetoothRemoteGATTService|undefined;
    for(const id of ZWIFT_SERVICES){try{service=await server.getPrimaryService(id);break;}catch{}}
    if(!service)throw new Error("This device has no supported controller service.");
    const notify=await service.getCharacteristic(ZWIFT_ASYNC),response=await service.getCharacteristic(ZWIFT_RESPONSE),write=await service.getCharacteristic(ZWIFT_WRITE);
    const send=(bytes:Uint8Array<ArrayBuffer>)=>gattWrite(write,bytes);
    const recognized=(bytes:Uint8Array)=>{
      const packet=decodeControllerPacket(bytes);
      if(packet){model=`Zwift ${packet.model}`;controllerPacket(device.id,packet);ready=true;finish();return;}
      if((bytes.length===1&&bytes[0]===0x15)||(bytes[0]===0x19&&bytes.length<=16)){
        if(bytes[0]===0x19)protobufFields(bytes.subarray(1));
        controllerHeartbeat(device.id);if(phase==="encrypted"){ready=true;finish();}
      }
    };
    const process=async(bytes:Uint8Array,sync:boolean)=>{
      if(closed)return;
      if(isRideOn(bytes)){
        if(bytes.length>=8&&bytes[6]===2)throw new Error("This device uses a newer controller protocol. For Click 2, select the Click 2 driver and pair again. Other newer firmware may require vendor authorization that this driver does not implement.");
        if(phase==="key"&&handshake&&bytes.length===72){cipher=await handshake.finish(bytes.slice(8));phase="encrypted";return;}
        if(phase==="plain"&&bytes.length===6){ready=true;finish();return;}
        return;
      }
      if(phase==="encrypted"){if(!sync&&cipher)recognized(cipher.decrypt(bytes));}
      else if(phase==="plain")recognized(bytes);
    };
    for(const [char,sync] of [[notify,false],[response,true]] as const){
      const fn:EventListener=event=>{const value=(event.target as BluetoothRemoteGATTCharacteristic).value;if(!value||closed)return;const bytes=new Uint8Array(value.buffer,value.byteOffset,value.byteLength).slice();
        deviceTrace(device.id,"Controller notification",bytes);
        processing=processing.then(async()=>{await process(bytes,sync);failures=0;}).catch(error=>{deviceTrace(device.id,error.message);if(!ready){fail(error);}else if(++failures>=3){closed=true;cleanup();device.gatt?.disconnect();onDisconnect();}});
      };
      char.addEventListener("characteristicvaluechanged",fn);listeners.push({char,fn});await char.startNotifications();
    }
    await send(RIDE_ON.slice());
    timers.push(setTimeout(()=>{if(ready||closed)return;processing=processing.then(async()=>{handshake=await createZapHandshake();phase="key";const message=new Uint8Array(72);message.set(RIDE_ON);message.set([1,2],6);message.set(handshake.publicKey,8);await send(message);}).catch(fail);},1000));
    timers.push(setTimeout(()=>fail(new Error("Bluetooth found the device, but the controller handshake did not complete. For Click 2, select the Click 2 driver and pair again; then press a button to verify input.")),8000));
    await initialized;timers.forEach(clearTimeout);
    return {id:device.id,name:device.name??model,kind:"controller",protocol:cipher?`${model} · encrypted`:model,capabilities:{...EMPTY_CAPABILITIES,controller:true},
      async disconnect(){if(closed)return;closed=true;cleanup();for(const {char} of listeners){try{await char.stopNotifications();}catch{}}device.gatt?.disconnect();},
    };
  }catch(error){closed=true;cleanup();try{device.gatt.disconnect();}catch{}throw error;}
}
