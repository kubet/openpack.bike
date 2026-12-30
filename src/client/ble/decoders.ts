/** Bluetooth SIG FTMS/CPS/CSC payload readers. All offsets are bounds-checked. */
class Reader {
  offset=0;
  constructor(readonly value:DataView){}
  need(bytes:number){if(this.offset+bytes>this.value.byteLength)throw new Error("Truncated Bluetooth measurement");}
  skip(bytes:number){this.need(bytes);this.offset+=bytes;}
  u8(){this.need(1);return this.value.getUint8(this.offset++);}
  u16(){this.need(2);const v=this.value.getUint16(this.offset,true);this.offset+=2;return v;}
  i16(){this.need(2);const v=this.value.getInt16(this.offset,true);this.offset+=2;return v;}
}
export interface BikeMeasurement {power?:number;cadence?:number;speed?:number;hr?:number;crank?:{revolutions:number;eventTime:number};wheel?:{revolutions:number;eventTime:number}}
const watts=(value:number)=>value===32767||value===-32768?undefined:Math.max(0,value);
const rpm=(value:number)=>value!==65535&&value/2<=220?value/2:undefined;

export function parseIndoorBikeData(value:DataView):BikeMeasurement {
  const r=new Reader(value),flags=r.u16(),out:BikeMeasurement={};
  if(!(flags&1)){const speed=r.u16();if(speed!==65535)out.speed=speed/360;}
  if(flags&2)r.skip(2); // average speed
  if(flags&4)out.cadence=rpm(r.u16());
  if(flags&8)r.skip(2); // average cadence
  if(flags&16)r.skip(3);
  if(flags&32)r.skip(2);
  if(flags&64)out.power=watts(r.i16());
  if(flags&128)r.skip(2);
  if(flags&256)r.skip(5);
  if(flags&512){const hr=r.u8();if(hr>0&&hr<255)out.hr=hr;}
  if(flags&1024)r.skip(1);
  if(flags&2048)r.skip(2);
  if(flags&4096)r.skip(2);
  return out;
}
export function parseCyclingPower(value:DataView):BikeMeasurement {
  const r=new Reader(value),flags=r.u16(),out:BikeMeasurement={power:watts(r.i16())};
  if(flags&1)r.skip(1);
  if(flags&4)r.skip(2);
  if(flags&16)r.skip(6);
  if(flags&32)out.crank={revolutions:r.u16(),eventTime:r.u16()};
  if(flags&64)r.skip(4);
  if(flags&128)r.skip(4);
  if(flags&256)r.skip(3);
  if(flags&512)r.skip(2);
  if(flags&1024)r.skip(2);
  if(flags&2048)r.skip(2);
  return out;
}
export function parseCyclingSpeedCadence(value:DataView):BikeMeasurement {
  const r=new Reader(value),flags=r.u8(),out:BikeMeasurement={};
  if(flags&1){r.need(6);out.wheel={revolutions:value.getUint32(r.offset,true),eventTime:value.getUint16(r.offset+4,true)};r.skip(6);}
  if(flags&2)out.crank={revolutions:r.u16(),eventTime:r.u16()};
  return out;
}
/** Wheel speed (m/s) from a CSC sensor's cumulative wheel revolutions (32-bit) and last event time
 *  (1/1024 s, wrapping every 64 s). A sensor repeats its last event while the wheel is stopped;
 *  after STOPPED_MS without a new revolution the wheel reads 0. */
export class WheelSpeed {
  private last:{revolutions:number;eventTime:number}|undefined;
  private changedAt=0;
  private speed:number|undefined;
  constructor(public circumferenceM=2.105){}
  update(wheel:{revolutions:number;eventTime:number},now:number):number|undefined {
    if(!this.last){this.last=wheel;this.changedAt=now;return undefined;}
    const turns=wheel.revolutions-this.last.revolutions,time=(wheel.eventTime-this.last.eventTime+65536)%65536;
    if(turns===0)return now-this.changedAt>WHEEL_STOPPED_MS?0:this.speed;
    this.last=wheel;this.changedAt=now;
    const value=time>0?turns*this.circumferenceM*1024/time:Infinity;
    // A reset counter (negative), a burst after a long gap, or faster than any trainer: start over.
    if(turns<0||turns>200||!Number.isFinite(value)||value>40){this.speed=undefined;return undefined;}
    this.speed=value;return value;
  }
}
const WHEEL_STOPPED_MS=3000;
export class CrankCadence {
  private last:{revolutions:number;eventTime:number}|undefined;
  private changedAt=0;
  private cadence:number|undefined;
  update(crank:{revolutions:number;eventTime:number},now:number):number|undefined {
    if(!this.last){this.last=crank;this.changedAt=now;return undefined;}
    const turns=(crank.revolutions-this.last.revolutions+65536)%65536,time=(crank.eventTime-this.last.eventTime+65536)%65536;
    if(turns===0)return now-this.changedAt>2500?0:this.cadence;
    this.last=crank;
    const value=time>0?turns*60*1024/time:Infinity;
    if(turns>64||!Number.isFinite(value)||value>220){this.cadence=undefined;this.changedAt=now;return undefined;}
    this.changedAt=now;this.cadence=value;return value;
  }
}
