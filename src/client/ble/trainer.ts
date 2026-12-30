import {EMPTY_CAPABILITIES,type ConnectedSensor,type SensorReading,type DeviceRole} from "./types";
import {CrankCadence,WheelSpeed,parseCyclingPower,parseCyclingSpeedCadence,parseIndoorBikeData,type BikeMeasurement} from "./decoders";
import {basicTrainer} from "./basicTrainer";
import {FtmsControl} from "./ftmsControl";
import {FEC_NOTIFY,FEC_SERVICE,FEC_WRITE,FecControl,parseFecTrainerData} from "./fecControl";
import {WAHOO_CONTROL,WahooLegacyControl} from "./wahooControl";
import type {TrainerControl} from "./types";
import {parseHrMeasurement} from "./heartRate";
import {deviceTrace} from "./diagnostics";
import {ZWIFT_ASYNC,ZWIFT_SERVICES,ZWIFT_WRITE} from "./zwiftProtocol";
import {ZwiftNativeGears} from "./zwiftHub";

export const FITNESS_MACHINE=0x1826,CYCLING_POWER=0x1818,CYCLING_CADENCE=0x1816;
interface Options {device:BluetoothDevice;cadenceOnly?:boolean;role?:DeviceRole;onReading:(reading:SensorReading)=>void;onDisconnect:()=>void}

export async function connectTrainer({device,cadenceOnly=false,role=cadenceOnly?"cadence":"power",onReading,onDisconnect}:Options):Promise<ConnectedSensor>{
  if(!device.gatt)throw new Error("This device has no Bluetooth GATT connection.");
  const subscriptions:{characteristic:BluetoothRemoteGATTCharacteristic;listener:EventListener}[]=[];
  const capabilities={...EMPTY_CAPABILITIES};
  let closed=false,control:(TrainerControl&{dispose():void})|undefined,lastFtmsPower=-Infinity,lastFtmsCadence=-Infinity,lastCpsCadence=-Infinity,estimated=false;
  let wake:()=>void=()=>{};
  const compatible=()=>role==="control"?capabilities.simulation||capabilities.erg:role!=="controller"&&capabilities[role];
  const cleanListeners=()=>{for(const s of subscriptions)s.characteristic.removeEventListener("characteristicvaluechanged",s.listener);device.removeEventListener("gattserverdisconnected",lost);control?.dispose();};
  const lost=()=>{if(closed)return;closed=true;cleanListeners();wake();onDisconnect();};
  device.addEventListener("gattserverdisconnected",lost);
  try{
    const server=await device.gatt.connect();
    const service=async(id:number|string)=>{try{return await server.getPrimaryService(id);}catch{return null;}};
    const notify=async(s:BluetoothRemoteGATTService,id:number|string,parse:(data:DataView)=>void)=>{
      const characteristic=await s.getCharacteristic(id);
      const listener:EventListener=e=>{if(closed)return;const value=(e.target as BluetoothRemoteGATTCharacteristic).value;if(value){deviceTrace(device.id,`Notify ${typeof id==="number"?`0x${id.toString(16)}`:id.slice(0,8)}`,new Uint8Array(value.buffer,value.byteOffset,value.byteLength));try{parse(value);}catch{deviceTrace(device.id,`Malformed 0x${id.toString(16)} packet ignored`);}}};
      characteristic.addEventListener("characteristicvaluechanged",listener);subscriptions.push({characteristic,listener});
      try{await characteristic.startNotifications();return characteristic;}
      catch(error){characteristic.removeEventListener("characteristicvaluechanged",listener);subscriptions.splice(subscriptions.findIndex(s=>s.characteristic===characteristic),1);throw error;}
    };
    const emit=(data:BikeMeasurement,now:number)=>{
      for(const kind of ["power","cadence","speed","hr"] as const){const value=data[kind];if(value!==undefined&&Number.isFinite(value)){if(kind!=="speed")capabilities[kind]=true;onReading({kind,value,ts:now});}}wake();
    };
    let protocol="",hasPower=false;
    const ftms=await service(FITNESS_MACHINE);
    if(ftms){
      let bikeData=false;
      try{await notify(ftms,0x2ad2,value=>{const data=parseIndoorBikeData(value),now=performance.now();if(data.power!==undefined)lastFtmsPower=now;if(data.cadence!==undefined)lastFtmsCadence=now;emit(data,now);});bikeData=true;protocol="FTMS";}catch{}
      try{
        const features=await (await ftms.getCharacteristic(0x2acc)).readValue();
        const flags=features.byteLength>=8?features.getUint32(4,true):0;
        if(features.byteLength>=8&&bikeData){const machine=features.getUint32(0,true);capabilities.power ||= !!(machine&(1<<14));capabilities.cadence ||= !!(machine&2);/* heart rate: from its first reading (state.ts sensorReading), not this bit: a trainer that
          only relays a strap it hasn't got would hold the role and show "— bpm" all ride */}
        if(flags&((1<<13)|(1<<3))){
          let powerRange={min:0,max:600,step:1},ratedMaxW:number|undefined;
          if(flags&8){try{const range=await (await ftms.getCharacteristic(0x2ad8)).readValue();if(range.byteLength>=6){const min=range.getInt16(0,true),max=range.getInt16(2,true),step=range.getUint16(4,true);if(min>=0&&max>=min&&max<=10000&&step>0){powerRange={min,max,step};ratedMaxW=max;}}}catch{}}
          const characteristic=await ftms.getCharacteristic(0x2ad9);
          const ftmsControl=new FtmsControl(characteristic,3000,{simulation:!!(flags&(1<<13)),erg:!!(flags&8),powerRange,spinDown:!!(flags&(1<<15)),ratedMaxW});control=ftmsControl;await characteristic.startNotifications();
          // Spin-down's progress arrives on Fitness Machine Status (0x2ADA), op 0x14.
          // Without that channel its progress never arrives: no spin-down offered.
          if(flags&(1<<15))try{await notify(ftms,0x2ada,value=>{if(value.byteLength>=2&&value.getUint8(0)===0x14)ftmsControl.spinDownStatus(value.getUint8(1));});}catch{ftmsControl.startSpinDown=undefined;}
          capabilities.simulation=control.simulation;capabilities.erg=control.erg;if(!protocol)protocol="FTMS";
        }
      }catch{control?.dispose();control=undefined;capabilities.simulation=capabilities.erg=false;}
    }
    // A trainer that also speaks Zwift's protocol shifts by itself (Zwift Hub, KICKR CORE Zwift One…):
    // FTMS keeps ERG and the route, its own virtual gearbox takes smart gears (zwiftHub.ts).
    if(control instanceof FtmsControl&&control.erg)for(const id of ZWIFT_SERVICES){
      const zwift=await service(id);if(!zwift)continue;
      try{
        const write=await zwift.getCharacteristic(ZWIFT_WRITE);
        // Zwift listens before it writes (riding data and answers come here; FTMS carries the numbers).
        try{await notify(zwift,ZWIFT_ASYNC,()=>{});}catch{}
        control.native=new ZwiftNativeGears(write);protocol+=" · Zwift gears";break;
      }catch{}
    }
    const power=await service(CYCLING_POWER);
    if(power){
      try{const cadence=new CrankCadence();await notify(power,0x2a63,value=>{
        const data=parseCyclingPower(value),now=performance.now();
        if(data.crank){capabilities.cadence=true;const measured=cadence.update(data.crank,now);if(measured!==undefined){data.cadence=measured;lastCpsCadence=now;}}
        if(now-lastFtmsPower<3500)delete data.power;
        if(now-lastFtmsCadence<3500)delete data.cadence;emit(data,now);
      });hasPower=true;capabilities.power=true;
        try{const feature=await (await power.getCharacteristic(0x2a65)).readValue();if(feature.byteLength>=4)capabilities.cadence ||= !!(feature.getUint32(0,true)&8);}catch{}
        if(!protocol)protocol="Cycling Power";}catch{}
    }
    const csc=await service(CYCLING_CADENCE);
    if(csc){
      try{const cadence=new CrankCadence(),wheel=new WheelSpeed();await notify(csc,0x2a5b,value=>{
        const data=parseCyclingSpeedCadence(value),now=performance.now();
        if(data.crank){capabilities.cadence=true;wake();if(now-lastFtmsCadence>=3500&&now-lastCpsCadence>=3500){const value=cadence.update(data.crank,now);if(value!==undefined)emit({cadence:value},now);}}
        // A basic trainer: the wheel's speed through its curve (basicTrainer.ts), when nothing here measures
        // power. Never on a smart trainer (FTMS): a gap in its power is a gap, not an estimate passed off
        // as measured (its device isn't marked estimated).
        const curve=data.wheel&&!hasPower&&!ftms&&now-lastFtmsPower>=3500?basicTrainer():null;
        if(curve){wheel.circumferenceM=curve.wheelM;const speed=wheel.update(data.wheel!,now);if(speed!==undefined){estimated=capabilities.power=true;onReading({kind:"power",value:Math.round(curve.watts(speed)),ts:now,meta:{estimated:true}});onReading({kind:"speed",value:speed,ts:now});wake();}}
      });
        try{const feature=await (await csc.getCharacteristic(0x2a5c)).readValue();if(feature.byteLength>=2){const bits=feature.getUint16(0,true);capabilities.cadence ||= !!(bits&2);
          // A speed sensor paired for power with a basic trainer chosen: its power is the estimate.
          if(bits&1&&role==="power"&&!hasPower&&!ftms&&basicTrainer())estimated=capabilities.power=true;}}catch{}
        if(!protocol)protocol="CSC";}catch{}
    }
    // No FTMS control: the older protocols. Tacx FE-C over BLE (power from its pages when there is
    // no Cycling Power service), then Wahoo's own ERG inside Cycling Power.
    if(!control){
      const fec=await service(FEC_SERVICE);
      if(fec){try{
        const write=await fec.getCharacteristic(FEC_WRITE);
        try{await notify(fec,FEC_NOTIFY,value=>{if(hasPower)return;const data=parseFecTrainerData(value);if(data)emit({power:data.power,cadence:data.cadence},performance.now());});}catch{}
        control=new FecControl(write);capabilities.simulation=capabilities.erg=true;protocol="Tacx FE-C";
      }catch{control=undefined;}}
    }
    if(!control&&power){try{
      const characteristic=await power.getCharacteristic(WAHOO_CONTROL);await characteristic.startNotifications();
      control=new WahooLegacyControl(characteristic);capabilities.erg=true;protocol="Wahoo";
    }catch{control=undefined;}}
    const hr=await service(0x180d);
    if(hr){try{await notify(hr,0x2a37,value=>{const result=parseHrMeasurement(value);if(result.contact!==false&&result.hr>0&&result.hr<=250)emit({hr:result.hr},performance.now());});capabilities.hr=true;if(!protocol)protocol="Heart Rate";}catch{}}
    // Some firmware omits optional feature characteristics; accept observed data,
    // never advertise crank cadence solely because a speed service exists.
    if(!closed&&!compatible()&&subscriptions.length&&role!=="control")await new Promise<void>(resolve=>{
      const timer=setTimeout(resolve,4000);wake=()=>{if(closed||compatible()){clearTimeout(timer);resolve();}};wake();
    });
    wake=()=>{};
    if(closed||!compatible())throw new Error(`No compatible ${role==="control"?"trainer-control":role} data. Wake the device and check that it exposes the required Bluetooth service.`);
    const activeControl=control;
    return {id:device.id,name:device.name??"Bluetooth device",kind:ftms?"ftms":hasPower?"power":capabilities.cadence?"cadence":"hr",protocol:estimated?`${protocol} · estimated power`:protocol,capabilities,...(estimated?{estimated:true}:{}),
      control:activeControl,
      async disconnect(){if(closed)return;closed=true;cleanListeners();for(const {characteristic} of subscriptions){try{await characteristic.stopNotifications();}catch{}}device.gatt?.disconnect();},
    };
  }catch(error){closed=true;cleanListeners();try{device.gatt.disconnect();}catch{}throw error;}
}
