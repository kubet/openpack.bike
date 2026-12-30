/** Interoperable ZAP controller packets, based on publicly documented wire formats. */
export const ZWIFT_SERVICES=["00000001-19ca-4651-86e5-fa29dcdd09d1",0xfc82] as const;
// Some controller advertisements carry manufacturer data without a service UUID.
// These product IDs cover Play, Ride, Click v1, Click 2 and newer Play variants;
// discovery does not imply support for their firmware's authorization handshake.
export const ZWIFT_MANUFACTURER=0x094a;
export const ZWIFT_CONTROLLER_IDS=[0x02,0x03,0x07,0x08,0x09,0x0a,0x0b,0x0e] as const;
export const ZWIFT_ASYNC="00000002-19ca-4651-86e5-fa29dcdd09d1";
export const ZWIFT_WRITE="00000003-19ca-4651-86e5-fa29dcdd09d1";
export const ZWIFT_RESPONSE="00000004-19ca-4651-86e5-fa29dcdd09d1";
export const RIDE_ON=Uint8Array.of(82,105,100,101,79,110);
import type {ControllerPacket} from "./types";
export type {ControllerPacket} from "./types";
type Fields=Map<number,(number|Uint8Array)[]>;
export function protobufFields(bytes:Uint8Array):Fields {
  if(bytes.length>512)throw new Error("Controller packet too large");
  const fields:Fields=new Map();let offset=0,count=0;
  const uint=()=>{let n=0;for(let shift=0;shift<=28;shift+=7){if(offset>=bytes.length)throw new Error("Truncated controller packet");const b=bytes[offset++];n+=(b&127)*2**shift;if(!(b&128)){if(n>0xffffffff)throw new Error("Invalid controller integer");return n;}}throw new Error("Invalid controller varint");};
  while(offset<bytes.length){
    if(++count>64)throw new Error("Too many controller fields");
    const tag=uint(),field=Math.floor(tag/8),wire=tag&7;if(!field)throw new Error("Invalid controller field");
    let value:number|Uint8Array;
    if(wire===0)value=uint();
    else if(wire===2){const length=uint();if(offset+length>bytes.length)throw new Error("Truncated controller field");value=bytes.slice(offset,offset+length);offset+=length;}
    else if(wire===1||wire===5){offset+=wire===1?8:4;if(offset>bytes.length)throw new Error("Truncated fixed field");continue;}
    else throw new Error("Unsupported controller wire type");
    const list=fields.get(field)??[];list.push(value);fields.set(field,list);
  }return fields;
}
const number=(fields:Fields,id:number):number|undefined=>{const value=fields.get(id)?.[0];return typeof value==="number"?value:undefined;};
const zigzag=(v:number)=>v%2?-(v+1)/2:v/2;
export function isRideOn(bytes:Uint8Array){return bytes.length>=6&&RIDE_ON.every((v,i)=>bytes[i]===v);}
export function decodeControllerPacket(bytes:Uint8Array):ControllerPacket|null {
  if(!bytes.length)return null;
  const type=bytes[0];if(![7,0x23,0x37].includes(type))return null;
  const fields=protobufFields(bytes.subarray(1)),buttons:string[]=[];
  if(type===0x37){
    const plus=number(fields,1),minus=number(fields,2);if(![0,1].includes(plus!)||![0,1].includes(minus!))throw new Error("Unrecognized Click button state");
    if(plus===0)buttons.push("plus");if(minus===0)buttons.push("minus");return {model:"Click",buttons,steer:0,brake:0};
  }
  if(type===7){
    const side=number(fields,1);if(side!==0&&side!==1)throw new Error("Unrecognized Play side");
    // Legacy Play 1.2.1: field 6 is the shoulder; field 7 is power/menu.
    const labels=side===1?["up","left","right","down","shift-down","menu"]:["y","z","a","b","shift-up","menu"];
    for(let i=2;i<=7;i++){const value=number(fields,i);if(value!==undefined&&value!==0&&value!==1)throw new Error("Invalid Play button");if(value===0)buttons.push(labels[i-2]);}
    // Steering and braking are opposite directions of the same signed paddle.
    // Field 9 is not a reliable independent brake axis on this firmware.
    const paddle=Math.max(-1,Math.min(1,zigzag(number(fields,8)??0)/100));
    const steering=side===1?paddle<0:paddle>0,steer=steering?paddle:0,brake=steering?0:Math.abs(paddle);
    return {model:"Play",buttons,steer,brake};
  }
  const bitmap=number(fields,1);if(bitmap===undefined)throw new Error("Missing Ride button map");
  const masks:[number,string][]=[[1,"left"],[2,"up"],[4,"right"],[8,"down"],[16,"a"],[32,"b"],[64,"y"],[128,"z"],[256,"shift-up"],[512,"shift-down"],[4096,"shift-up"],[8192,"shift-down"],[1024,"celebrate"],[16384,"celebrate"],[2048,"menu"],[32768,"menu"]];
  for(const [mask,button] of masks)if((bitmap&mask)===0&&!buttons.includes(button))buttons.push(button);
  return {model:"Ride",buttons,steer:0,brake:0};
}
/** Click 2 uses the same protobuf bitmap envelope as Ride, with ten buttons.
 * Parse the varint rather than assuming fixed byte offsets in the BLE payload. */
export function decodeClick2Packet(bytes:Uint8Array):ControllerPacket|null {
  if(bytes[0]!==0x23)return null;
  const bitmap=number(protobufFields(bytes.subarray(1)),1);
  if(bitmap===undefined)throw new Error("Missing Click 2 button map");
  const buttons:string[]=[];
  const keys:[number,string][]=[[1,"left"],[2,"up"],[4,"right"],[8,"down"],[16,"a"],[32,"b"],[64,"y"],[128,"z"],[256,"minus"],[4096,"plus"]];
  for(const [mask,key] of keys)if((bitmap&mask)===0)buttons.push(key);
  return {model:"Click 2",buttons,steer:0,brake:0};
}
/** Device-info response observed on firmware 1.2.0: page 0, nested content,
 * field 10 is product 0x0a (letters/plus) or 0x0b (arrows/minus). */
export function click2SideFromInfo(bytes:Uint8Array):"left"|"right"|undefined {
  if(bytes[0]!==0x3c)return;
  try{
    const page=protobufFields(bytes.subarray(1));if(number(page,1)!==0)return;
    const container=page.get(2)?.[0];if(!(container instanceof Uint8Array))return;
    const content=protobufFields(container).get(1)?.[0];if(!(content instanceof Uint8Array))return;
    const product=number(protobufFields(content),10);
    return product===0x0b?"left":product===0x0a?"right":undefined;
  }catch{return;}
}
