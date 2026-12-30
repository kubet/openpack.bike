/** OpenPack controller transport selection. All runtime drivers live locally. */
import {connectClick2Controller} from "./click2Controller";
import {connectZwiftController} from "./zwiftController";
import {OBC_SERVICE} from "./openBikeControl";
import {connectOpenBikeController} from "./openBikeController";
import {ZWIFT_SERVICES} from "./zwiftProtocol";

export async function connectController(device:BluetoothDevice,onDisconnect:(reason?:string)=>void,forceClick2=false){
  if(!device.gatt)throw new Error("This device has no Bluetooth connection.");
  const server=await device.gatt.connect();
  if(!forceClick2){
    let bridge:BluetoothRemoteGATTService|undefined;try{bridge=await server.getPrimaryService(OBC_SERVICE);}catch{}
    if(bridge)return connectOpenBikeController(device,bridge,onDisconnect);
  }
  if(forceClick2||/click/i.test(device.name??"")){
    let modern:BluetoothRemoteGATTService|undefined;try{modern=await server.getPrimaryService(0xfc82);}catch{}
    if(forceClick2&&!modern){try{modern=await server.getPrimaryService(ZWIFT_SERVICES[0]);}catch{}}
    if(modern)return connectClick2Controller(device,modern,onDisconnect);
    if(forceClick2)throw new Error("This device does not expose the Click 2 controller service.");
  }
  return connectZwiftController(device,onDisconnect);
}
