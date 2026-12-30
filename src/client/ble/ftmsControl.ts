import {gattWrite} from "./gattWrite";
import {deviceTrace} from "./diagnostics";
/** Fitness Machine Status 0x14 values (FTMS 1.0, table 4.27). */
export const SPIN_DOWN={requested:1,success:2,error:3,stopPedaling:4} as const;
/** Serialized FTMS control-point transactions; notifications must acknowledge each opcode. */
export class FtmsControl {
  readonly simulation:boolean;
  readonly erg:boolean;
  readonly powerRange:{min:number;max:number;step:number};
  readonly ratedMaxW?:number;
  lastTarget:import("./types").TrainerControl["lastTarget"];
  /** The trainer's own virtual shifting, when it also speaks Zwift's protocol (set on connecting). */
  native?:import("./zwiftHub").ZwiftNativeGears;
  private queue:Promise<unknown>=Promise.resolve();
  private pending:{opcode:number;resolve:()=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}|null=null;
  private closed=false;
  private faulted=false;
  private enabled=false;
  private paused=false;
  private response:DataView|null=null;
  private spinListener:((status:number)=>void)|null=null;
  constructor(private readonly characteristic:BluetoothRemoteGATTCharacteristic,private readonly timeoutMs=3000,capabilities:{simulation:boolean;erg:boolean;powerRange:{min:number;max:number;step:number};spinDown?:boolean;ratedMaxW?:number}={simulation:true,erg:false,powerRange:{min:0,max:600,step:1}}){
    this.simulation=capabilities.simulation;this.erg=capabilities.erg;this.powerRange=capabilities.powerRange;this.ratedMaxW=capabilities.ratedMaxW;
    if(!capabilities.spinDown)this.startSpinDown=undefined;
    characteristic.addEventListener("characteristicvaluechanged",this.onValue);
  }
  private onValue=(event:Event)=>{
    const data=(event.target as BluetoothRemoteGATTCharacteristic).value,pending=this.pending;
    if(!data||data.byteLength<3||data.getUint8(0)!==0x80||!pending||data.getUint8(1)!==pending.opcode)return;
    deviceTrace(this.characteristic.service?.device?.id??"trainer-control","FTMS acknowledgement",new Uint8Array(data.buffer,data.byteOffset,data.byteLength));
    clearTimeout(pending.timer);this.pending=null;this.response=data;
    const code=data.getUint8(2);
    if(code===1)pending.resolve();else pending.reject(Object.assign(new Error(code===5?"Trainer control is held by another app. Close it and reconnect.":`Trainer rejected command (code ${code}).`),{code}));
  };
  command(bytes:Uint8Array<ArrayBuffer>):Promise<void>{
    const operation=this.queue.then(async()=>{
      if(this.closed||this.faulted)throw Object.assign(new Error("Trainer control needs reconnecting."),{timeout:this.faulted});
      // One acknowledgement lost to radio noise isn't a fault: control is asked for again and the
      // command sent once more. A second silence is (`timeout`: the ride drops the trainer and
      // reconnects it, deviceManager.ts), never a trainer left holding its last target.
      try{await this.send(bytes);}
      catch(error){
        if(!(error as {timeout?:boolean}).timeout)throw error;
        try{if(bytes[0]!==0x00)await this.send(Uint8Array.of(0x00));await this.send(bytes);}
        catch(again){if((again as {timeout?:boolean}).timeout)this.faulted=true;throw again;}
      }
    });this.queue=operation.catch(()=>{});return operation;
  }
  private send(bytes:Uint8Array<ArrayBuffer>):Promise<void>{
    return new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending=null;reject(Object.assign(new Error("Trainer did not acknowledge the control command. Reconnecting it."),{timeout:true}));},this.timeoutMs);
      this.pending={opcode:bytes[0],resolve,reject,timer};
      deviceTrace(this.characteristic.service?.device?.id??"trainer-control","FTMS command",bytes);
      Promise.resolve().then(()=>gattWrite(this.characteristic,bytes)).catch(error=>{if(this.pending?.timer===timer){clearTimeout(timer);this.pending=null;reject(error);}});
    });
  }
  async enable(){await this.command(Uint8Array.of(0x00));await this.command(Uint8Array.of(0x07));this.paused=false;if(this.simulation)await this.writeGrade(0);else if(this.erg)await this.writePower(0);this.enabled=true;}
  async disable(){this.enabled=false;if(this.erg)await this.writePower(0);else if(this.simulation){await this.writeGrade(0);this.paused=false;}else {await this.command(Uint8Array.of(0x08,0x02));this.paused=true;}}
  async setGrade(grade:number){if(!this.enabled)return;if(!this.simulation)throw new Error("This device does not advertise route simulation.");if(this.paused){await this.command(Uint8Array.of(7));this.paused=false;}await this.writeGrade(grade);}
  /** `limit`: the most asked (W): the app's 600 W unless the caller asks for more (virtual gears'
   *  sprints, up to the trainer's own maximum). */
  async setPower(watts:number,limit=600){if(!this.enabled)return;if(!this.erg)throw new Error("This device does not advertise target-power control.");await this.writePower(watts,limit);}
  async setSimulation(parameters:{grade:number;windMps:number;rollingResistance:number;windResistance:number}){
    if(!this.enabled)return;if(!this.simulation)throw new Error("This device does not advertise route simulation.");
    if(this.paused){await this.command(Uint8Array.of(7));this.paused=false;}
    await this.writeGrade(parameters.grade,parameters.windMps,parameters.rollingResistance,parameters.windResistance);
  }
  /** The trainer answered Pause with "not supported" (FTMS result code 2): it rests at its lightest target. */
  private pauseUnsupported=false;
  private async writePower(watts:number,limit=600){
    const {min,max,step}=this.powerRange;
    // No load asked of a trainer that can't go below `min`: paused, where it can be.
    if((!Number.isFinite(watts)||watts<=0)&&min>0&&!this.pauseUnsupported){
      if(this.paused){this.lastTarget={kind:"power",watts:0};return;}
      try{await this.command(Uint8Array.of(8,2));this.paused=true;this.lastTarget={kind:"power",watts:0};return;}
      catch(error){if((error as {code?:number}).code!==2)throw error;this.pauseUnsupported=true;}
    }
    if(min>limit)throw new Error(`Trainer minimum target exceeds the ${limit} W application limit.`);
    if(this.paused){await this.command(Uint8Array.of(7));this.paused=false;}
    const ceiling=min+Math.floor((Math.min(max,limit)-min)/step)*step;
    const value=Math.min(ceiling,Math.round((Math.max(min,Math.min(max,limit,Number.isFinite(watts)?watts:0))-min)/step)*step+min);
    const bytes=new Uint8Array(3);bytes[0]=5;new DataView(bytes.buffer).setInt16(1,value,true);await this.command(bytes);this.lastTarget={kind:"power",watts:value};
  }
  /** `windResistance`: ρ·CdA in kg/m (FE-C's definition; 0.51 is a typical rider, Zwift's fixed value). */
  private async writeGrade(grade:number,windMps=0,rollingResistance=.004,windResistance=.51){
    const data=new Uint8Array(7),view=new DataView(data.buffer);data[0]=0x11;
    view.setInt16(1,Math.round(Math.max(-20,Math.min(20,Number.isFinite(windMps)?windMps:0))*1000),true);view.setInt16(3,Math.round(Math.max(-.15,Math.min(.15,Number.isFinite(grade)?grade:0))*10000),true);
    data[5]=Math.max(0,Math.min(255,Math.round(rollingResistance*10000)));data[6]=Math.max(0,Math.min(255,Math.round(windResistance*100)));
    await this.command(data);this.lastTarget={kind:"simulation",grade:view.getInt16(3,true)/10000,windMps:view.getInt16(1,true)/1000};
  }
  /** Spin-down (control point 0x13, Start): the reply carries the speed band in 0.01 km/h; progress
   *  comes as Fitness Machine Status 0x14 notifications (spinDownStatus). Needs control, so it asks. */
  startSpinDown?=async(onStatus:(status:number)=>void)=>{
    if(!this.enabled)await this.command(Uint8Array.of(0x00));
    this.spinListener=onStatus;await this.command(Uint8Array.of(0x13,0x01));
    const r=this.response;return r&&r.byteLength>=7?{low:r.getUint16(3,true)/100,high:r.getUint16(5,true)/100}:null;
  };
  spinDownStatus(status:number){this.spinListener?.(status);if(status===SPIN_DOWN.success||status===SPIN_DOWN.error)this.spinListener=null;}
  dispose(){this.closed=true;this.enabled=false;this.characteristic.removeEventListener("characteristicvaluechanged",this.onValue);if(this.pending){clearTimeout(this.pending.timer);this.pending.reject(new Error("Trainer disconnected"));this.pending=null;}}
}
