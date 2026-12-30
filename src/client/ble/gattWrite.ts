/** Respect characteristic properties; Chrome exposes both methods even when only one is supported. */
export function gattWrite(characteristic:BluetoothRemoteGATTCharacteristic,bytes:Uint8Array<ArrayBuffer>){
  if(characteristic.properties?.write===false&&characteristic.properties.writeWithoutResponse)return characteristic.writeValueWithoutResponse(bytes);
  return characteristic.writeValueWithResponse?characteristic.writeValueWithResponse(bytes):characteristic.writeValue(bytes);
}
