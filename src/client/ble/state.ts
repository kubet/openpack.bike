import {create} from "zustand";
import {EMPTY_CAPABILITIES,type ConnectedSensor,type SensorKind,type SensorReading,type DeviceRole,type DeviceCapabilities} from "./types";
import {freshMetric,type TimedMetric} from "../rideEffort";
import {GEAR_SPREADS,type GearSteps} from "./virtualGears";
import {HR_TARGET_MAX,HR_TARGET_MIN} from "./heartRateHold";

export type ControlMode="off"|"route"|"erg"|"gears";
export type ControlPreference=ControlMode|"auto";
export interface ControlLive {reason:string;target:number;appliedTarget?:number;unit:"W"|"%";grade:number;headwind:number;ackAt:number|null;coasting:boolean;requiredRpm?:number;
  /** Power match (powerMatch.ts): the trainer's watts over the power meter's, and whether it is applied. */
  match?:{ratio:number;active:boolean;learning:boolean;meter:string};
  /** Work me out: the wind the coach blows (m/s, negative a tailwind) to make the effort its target. */
  coachWind?:number}
export interface DeviceInfo {id:string;name:string;kind:SensorKind;protocol:string;controllable:boolean;capabilities:DeviceCapabilities;powerRange?:{min:number;max:number;step:number};
  /** It offers its own calibration (FTMS spin-down). */
  calibrates?:boolean;
  /** Its power is estimated from wheel speed through a basic trainer's curve, not measured. */
  estimated?:boolean}
/** A spin-down in progress: asking, speed up past `high` km/h, coast, then done or failed. */
export interface Calibration {step:"starting"|"speed-up"|"coast"|"done"|"failed";low?:number;high?:number;message?:string}
/** Auto gears' cadence (rpm): 85 unless the rider picks another or shifts to one (autoGears.ts
 *  learnedCadence), 60-120 in steps of 5. */
export const AUTO_CADENCE_DEFAULT=85;
const autoCadence=(v:number)=>Math.max(60,Math.min(120,Math.round(v/5)*5));
function savedControl(){
  const base={controlPreference:"auto" as ControlPreference,ergWatts:150,gear:12,difficulty:1,windEnabled:true,gearSteps:"standard" as GearSteps,hrTarget:null as number|null,autoCadence:AUTO_CADENCE_DEFAULT};
  try{const v=JSON.parse(localStorage.getItem("op:rideControl")??"{}");
    if(["auto","off","route","erg","gears"].includes(v.controlPreference))base.controlPreference=v.controlPreference;
    for(const key of ["ergWatts","gear","difficulty"] as const)if(Number.isFinite(v[key]))base[key]=Math.max(key==="gear"?1:0,Math.min(key==="ergWatts"?600:key==="gear"?24:1,v[key]));
    if(typeof v.windEnabled==="boolean")base.windEnabled=v.windEnabled;
    if(typeof v.gearSteps==="string"&&v.gearSteps in GEAR_SPREADS)base.gearSteps=v.gearSteps;
    if(Number.isFinite(v.hrTarget))base.hrTarget=Math.max(HR_TARGET_MIN,Math.min(HR_TARGET_MAX,Math.round(v.hrTarget)));
    if(Number.isFinite(v.autoCadence))base.autoCadence=autoCadence(v.autoCadence);
  }catch{}return base;
}
/** A workout's ERG, watts and heart-rate pause hold for the session only (workoutPlayer.ts): saving
 *  another setting meanwhile (a shift, the hill feel) keeps the rider's own as they were saved. */
let sessionHold=false;
export function holdControlForSession(on:boolean){sessionHold=on;if(!on)stepCadence=null;}
let stepCadence:number|null=null;
/** A workout step's own cadence (a torque block's 50 rpm): auto gears hold it, not the rider's own. */
export function holdStepCadence(rpm:number|null){stepCadence=sessionHold?rpm:null;}
export const heldStepCadence=()=>stepCadence;
/** A workout holds the trainer's control now. */
export const controlSessionHeld=()=>sessionHold;
function persistControl(value:{controlPreference:ControlPreference;ergWatts:number;gear:number;difficulty:number;windEnabled:boolean;gearSteps:GearSteps;hrTarget:number|null;autoCadence:number}){
  const {gear,difficulty,windEnabled,gearSteps,autoCadence}=value,{controlPreference,ergWatts,hrTarget}=sessionHold?savedControl():value;
  try{localStorage.setItem("op:rideControl",JSON.stringify({controlPreference,ergWatts,gear,difficulty,windEnabled,gearSteps,hrTarget,autoCadence}));}catch{}
}
interface SensorState {
  mode:"keyboard"|"trainer";
  devices:DeviceInfo[];
  sources:Record<Exclude<DeviceRole,"controller">,string|null>;
  readings:Record<string,Partial<Record<SensorKind,TimedMetric>>>;
  pairing:DeviceRole|null;
  status:"idle"|"scanning"|"connecting";
  restoring:boolean;
  /** Devices that dropped and are being reconnected in the background (names). */
  reconnecting:string[];
  /** Devices that dropped and didn't come back in the background (by name): the HUD keeps saying so,
   *  with Reconnect, until it's back, disconnected on purpose, the ride ends or it goes to the
   *  keyboard (a lost trainer otherwise goes quiet). By device id; `name` for the HUD. */
  lost:{id:string;name:string}[];
  error:string|null;
  resistance:"off"|"enabling"|"on"|"error";
  controlError:string|null;
  controlMode:ControlMode;
  controlPreference:ControlPreference;rideActive:boolean;windEnabled:boolean;controlLive:ControlLive|null;calibration:Calibration|null;
  ergWatts:number;gear:number;difficulty:number;
  /** The cadence auto gears ride you at (rpm): SRAM's "pedal speed setpoint". */
  autoCadence:number;
  /** ERG holds a heart rate instead of watts (heartRateHold.ts): its target, bpm; null: off. */
  hrTarget:number|null;
  /** How far apart virtual gears are (GEAR_SPREADS). */
  gearSteps:GearSteps;
  setControlPreference(mode:ControlPreference):void;
  setControlTuning(value:Partial<Pick<SensorState,"ergWatts"|"difficulty"|"windEnabled"|"gearSteps"|"hrTarget"|"autoCadence">>):void;
  setMode(mode:"keyboard"|"trainer"):void;
  selectSource(role:Exclude<DeviceRole,"controller">,id:string|null):void;
  shiftGear(delta:number):void;
  setGear(gear:number):void;
}
export const useSensors=create<SensorState>(set=>({
  mode:"keyboard",devices:[],sources:{power:null,cadence:null,hr:null,control:null},readings:{},pairing:null,status:"idle",restoring:false,reconnecting:[],lost:[],error:null,resistance:"off",controlError:null,
  controlMode:"off",...savedControl(),rideActive:false,controlLive:null,calibration:null,
  setControlPreference:controlPreference=>set(s=>{const next={...s,controlPreference};persistControl(next);return {controlPreference};}),
  setControlTuning:value=>set(s=>{const next={...s,...value};next.ergWatts=Number.isFinite(next.ergWatts)?Math.max(0,Math.min(600,next.ergWatts)):s.ergWatts;next.difficulty=Number.isFinite(next.difficulty)?Math.max(0,Math.min(1,next.difficulty)):s.difficulty;next.gearSteps=next.gearSteps in GEAR_SPREADS?next.gearSteps:s.gearSteps;next.hrTarget=next.hrTarget===null?null:Number.isFinite(next.hrTarget)?Math.max(HR_TARGET_MIN,Math.min(HR_TARGET_MAX,Math.round(next.hrTarget))):s.hrTarget;next.autoCadence=Number.isFinite(next.autoCadence)?autoCadence(next.autoCadence):s.autoCadence;persistControl(next);return {gearSteps:next.gearSteps,ergWatts:next.ergWatts,difficulty:next.difficulty,windEnabled:next.windEnabled,hrTarget:next.hrTarget,autoCadence:next.autoCadence};}),
  setMode:mode=>set({mode}),
  selectSource:(role,id)=>set(s=>({sources:{...s.sources,[role]:id},...(role==="power"&&id?{mode:"trainer" as const}:{})})),
  shiftGear:delta=>set(s=>{const gear=Number.isFinite(delta)?Math.max(1,Math.min(24,s.gear+Math.sign(delta))):s.gear;persistControl({...s,gear});return {gear};}),
  setGear:value=>set(s=>{const gear=Number.isFinite(value)?Math.max(1,Math.min(24,Math.round(value))):s.gear;persistControl({...s,gear});return {gear};}),
}));
export function supportsRole(device:DeviceInfo,role:DeviceRole){return role==="control"?device.capabilities.simulation||device.capabilities.erg:device.capabilities[role];}
export function sensorConnected(sensor:ConnectedSensor,requestedRole?:DeviceRole){
  const capabilities=sensor.capabilities??{...EMPTY_CAPABILITIES,power:sensor.kind==="power"||sensor.kind==="ftms",cadence:sensor.kind==="cadence",hr:sensor.kind==="hr",simulation:!!sensor.control};
  const device:DeviceInfo={id:sensor.id,name:sensor.name,kind:sensor.kind,protocol:sensor.protocol??"Bluetooth",controllable:!!sensor.control,capabilities:{...capabilities},...(sensor.control?{powerRange:sensor.control.powerRange}:{}),...(sensor.control?.startSpinDown?{calibrates:true}:{}),...(sensor.estimated?{estimated:true}:{})};
  useSensors.setState(s=>{
    const sources={...s.sources};
    for(const role of ["power","cadence","hr","control"] as const)if(supportsRole(device,role)&&(!sources[role]||requestedRole===role))sources[role]=sensor.id;
    return {devices:[...s.devices.filter(d=>d.id!==sensor.id),device],sources,mode:(!s.sources.power&&sources.power)||requestedRole==="power"?"trainer":s.mode,error:null};
  });
}
export function sensorDisconnected(id:string){
  useSensors.setState(s=>{
    const readings={...s.readings};delete readings[id];
    const control=s.sources.control===id;
    const sources={...s.sources};for(const role of ["power","cadence","hr","control"] as const)if(sources[role]===id)sources[role]=null;
    return {devices:s.devices.filter(d=>d.id!==id),readings,sources,...(control?{resistance:"off" as const,controlMode:"off" as const,controlError:null,controlLive:null}:{})};
  });
}
export function sensorReading(id:string,reading:SensorReading){
  if(!Number.isFinite(reading.value)||reading.value<0||!Number.isFinite(reading.ts))return;
  useSensors.setState(s=>{
    const readings={...s.readings,[id]:{...s.readings[id],[reading.kind]:{value:reading.value,ts:reading.ts}}};
    const role=reading.kind;
    if(role!=="power"&&role!=="cadence"&&role!=="hr")return {readings};
    const device=s.devices.find(d=>d.id===id);
    if(!device||device.capabilities[role])return {readings};
    return {readings,devices:s.devices.map(d=>d.id===id?{...d,capabilities:{...d.capabilities,[role]:true},...(reading.meta?.estimated?{estimated:true}:{})}:d),
      sources:s.sources[role]?s.sources:{...s.sources,[role]:id}};
  });
}
export function selectedTelemetry(now=performance.now()){
  const state=useSensors.getState(),trainer=state.devices.find(d=>d.id===state.sources.power),cadenceDevice=state.devices.find(d=>d.id===state.sources.cadence),hrDevice=state.devices.find(d=>d.id===state.sources.hr),controlDevice=state.devices.find(d=>d.id===state.sources.control);
  const trainerData=trainer?state.readings[trainer.id]:undefined;
  const cadence=cadenceDevice?state.readings[cadenceDevice.id]?.cadence:undefined;
  const heart=hrDevice?state.readings[hrDevice.id]?.hr:undefined;
  return {mode:state.mode,trainer,powerDevice:trainer,controlDevice,cadenceDevice,hrDevice,power:state.restoring?undefined:trainerData?.power,cadence:state.restoring?undefined:cadence,cadenceConnected:!!cadenceDevice,
    heartRate:heart&&freshMetric(heart,now,5000)?heart.value:undefined,heart,now};
}
