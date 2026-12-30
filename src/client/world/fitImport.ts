import type { GpxPoint } from "./gpxImport";

/** FIT CRC-16, including header/developer records; no activity metrics are retained. */
export function fitCrc(bytes:Uint8Array,start=0,end=bytes.length):number {
  let crc=0;
  for(let i=start;i<end;i++) { crc^=bytes[i];for(let bit=0;bit<8;bit++)crc=(crc&1)?(crc>>>1)^0xa001:crc>>>1; }
  return crc;
}
interface Field { number:number; size:number; type:number }
interface Definition { global:number; little:boolean; fields:Field[]; developerBytes:number }

/** Decode position records in FIT activity/course files, including compressed timestamps. */
/** A FIT file's GPS points (its records'). */
export function parseFit(buffer:ArrayBuffer):GpxPoint[] {return readFit(buffer).points;}
/** A FIT file's GPS points, and the maker of what recorded it (file_id's manufacturer; 260 is Zwift). */
export function readFit(buffer:ArrayBuffer):{points:GpxPoint[];manufacturer:number|null} {
  const bytes=new Uint8Array(buffer),view=new DataView(buffer);
  const header=bytes[0];
  if(bytes.length<14 || (header!==12 && header!==14) || String.fromCharCode(...bytes.subarray(8,12))!==".FIT") throw new Error("Not a FIT activity or course file.");
  const end=header+view.getUint32(4,true);
  if(end+2!==bytes.length)throw new Error("FIT file is truncated or has an invalid data length.");
  if(header===14 && view.getUint16(12,true)!==0 && fitCrc(bytes,0,12)!==view.getUint16(12,true))throw new Error("FIT header checksum failed. Export the file again.");
  if(fitCrc(bytes,0,end)!==view.getUint16(end,true))throw new Error("FIT checksum failed. Export the file again.");
  const definitions=new Map<number,Definition>(),points:GpxPoint[]=[];
  let manufacturer:number|null=null;
  let cursor=header,lastTimestamp:number|undefined;
  /** FIT timestamps count seconds from 1989-12-31T00:00:00Z. */
  const FIT_EPOCH=631065600;
  const need=(count:number)=>{if(cursor+count>end)throw new Error("FIT record is truncated.");};
  while(cursor<end) {
    const record=bytes[cursor++],compressed=!!(record&0x80),local=compressed?(record>>>5)&3:record&15;
    if(!compressed && (record&0x40)) {
      need(5);cursor++;const architecture=bytes[cursor++];
      if(architecture!==0 && architecture!==1)throw new Error("Unsupported FIT byte order.");
      const little=architecture===0,global=view.getUint16(cursor,little);cursor+=2;
      const count=bytes[cursor++],fields:Field[]=[];need(count*3);
      for(let i=0;i<count;i++){fields.push({number:bytes[cursor],size:bytes[cursor+1],type:bytes[cursor+2]&31});cursor+=3;}
      let developerBytes=0;
      if(record&0x20) { need(1);const count=bytes[cursor++];need(count*3);for(let i=0;i<count;i++){developerBytes+=bytes[cursor+1];cursor+=3;} }
      definitions.set(local,{global,little,fields,developerBytes});continue;
    }
    const definition=definitions.get(local);
    if(!definition)throw new Error("FIT data references a missing record definition.");
    let lat:number|undefined,lon:number|undefined,alt:number|undefined,enhanced:number|undefined;
    // Compressed headers carry a 5-bit seconds offset from the last full timestamp.
    let timestamp:number|undefined;
    if(compressed && lastTimestamp!==undefined){const offset=record&31;timestamp=lastTimestamp+((offset-(lastTimestamp&31))&31);lastTimestamp=timestamp;}
    for(const field of definition.fields) {
      if(compressed && field.number===253 && field.type===6 && field.size===4)continue;
      need(field.size);
      if(field.number===253 && field.type===6 && field.size===4 && !compressed) {
        const value=view.getUint32(cursor,definition.little);if(value!==0xffffffff){timestamp=value;lastTimestamp=value;}
      }
      if(definition.global===0&&field.number===1&&field.size===2){const value=view.getUint16(cursor,definition.little);if(value!==0xffff)manufacturer=value;}
      if(definition.global===20) {
        if((field.number===0 || field.number===1) && field.type===5 && field.size>=4) {
          const value=view.getInt32(cursor,definition.little);
          if(value!==0x7fffffff){if(field.number===0)lat=value*180/2147483648;else lon=value*180/2147483648;}
        } else if(field.number===2 && field.type===4 && field.size>=2) {
          const value=view.getUint16(cursor,definition.little);if(value!==0xffff)alt=value/5-500;
        } else if(field.number===78 && field.type===6 && field.size>=4) {
          const value=view.getUint32(cursor,definition.little);if(value!==0xffffffff)enhanced=value/5-500;
        }
      }
      cursor+=field.size;
    }
    need(definition.developerBytes);cursor+=definition.developerBytes;
    if(lat!==undefined && lon!==undefined) points.push({lat,lon,ele:enhanced??alt,...(timestamp!==undefined?{time:(timestamp+FIT_EPOCH)*1000}:{})});
    if(points.length>200000)throw new Error("FIT route exceeds 200,000 GPS points.");
  }
  if(points.length<4)throw new Error("FIT file has no usable GPS route. Indoor activities without GPS cannot make a route.");
  return {points,manufacturer};
}
