import {EMPTY_CAPABILITIES,type ConnectedSensor} from "./types";
import {OBC_BUTTONS,OBC_APP_INFO,OpenBikeState,openBikeAppInfo} from "./openBikeControl";
import {controllerPacket,controllerDisconnected} from "./controllers";
import {deviceTrace} from "./diagnostics";
import {gattWrite} from "./gattWrite";

export async function connectOpenBikeController(device:BluetoothDevice,service:BluetoothRemoteGATTService,onDisconnect:()=>void):Promise<ConnectedSensor>{
  const state=new OpenBikeState();let closed=false;
  const characteristic=await service.getCharacteristic(OBC_BUTTONS);
  const cleanup=()=>{characteristic.removeEventListener("characteristicvaluechanged",changed);device.removeEventListener("gattserverdisconnected",lost);controllerDisconnected(device.id);};
  const lost=()=>{if(closed)return;closed=true;cleanup();onDisconnect();};
  const changed=()=>{if(closed||!characteristic.value)return;const v=characteristic.value,bytes=new Uint8Array(v.buffer,v.byteOffset,v.byteLength);
    deviceTrace(device.id,"Controller notification",bytes);
    // A bridge's release can go missing over Bluetooth: its buttons hold for 10 s at most (as a
    // Click's), and a held shift doesn't repeat (that is for gamepads and keys, which release).
    try{const packet=state.update(bytes);if(packet)controllerPacket(device.id,packet,performance.now(),10_000);}catch(error){deviceTrace(device.id,(error as Error).message);}
  };
  device.addEventListener("gattserverdisconnected",lost);characteristic.addEventListener("characteristicvaluechanged",changed);
  try{
    await characteristic.startNotifications();
    // Optional app information tells bridges exactly which actions we consume.
    try{const info=await service.getCharacteristic(OBC_APP_INFO);await gattWrite(info,openBikeAppInfo());}catch{deviceTrace(device.id,"Optional app-information characteristic unavailable");}
    if(closed)throw new Error("Controller disconnected while pairing.");
    deviceTrace(device.id,"Controller connected");
    return {id:device.id,name:device.name??"Controller bridge",kind:"controller",protocol:"Controller bridge · Bluetooth",capabilities:{...EMPTY_CAPABILITIES,controller:true},
      async disconnect(){if(closed)return;closed=true;cleanup();try{await characteristic.stopNotifications();}catch{}device.gatt?.disconnect();}};
  }catch(error){closed=true;cleanup();device.gatt?.disconnect();throw error;}
}
