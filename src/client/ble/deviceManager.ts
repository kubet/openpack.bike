import {OTHER_TAB,claimTrainer,freeTrainer,whenFree} from "./tabLock";
import type {BleEvent,ConnectedSensor,DeviceRole,SensorKind,SensorReading,TrainerControl} from "./types";
import {FEC_SERVICE} from "./fecControl";
import {bluetoothPlatform,bluetoothUnavailableText} from "./platform";
import {track} from "../umami";
import {connectTrainer,FITNESS_MACHINE,CYCLING_POWER,CYCLING_CADENCE} from "./trainer";
import {connectController} from "./controllerModule";
import {ZWIFT_SERVICES,ZWIFT_MANUFACTURER,ZWIFT_CONTROLLER_IDS} from "./zwiftProtocol";
import {controllerDisconnected,onControllerAction} from "./controllers";
import {useSensors,sensorConnected,sensorDisconnected,sensorReading,selectedTelemetry,supportsRole,controlSessionHeld,heldStepCadence,type Calibration,type ControlMode,type ControlPreference} from "./state";
import {freshMetric} from "../rideEffort";
import {GEAR_CEILING_W,GEAR_MAX_GRADE,GEAR_SPREADS,RealGear,coachHeadwind,gearRatio,virtualGearState} from "./virtualGears";
import type {NativeRoad,ZwiftNativeGears} from "./zwiftHub";
import {BIKE} from "@shared/bikes";
import {AutoGears} from "./autoGears";
import {AIR_DENSITY,ROLLING_RESISTANCE} from "@shared/ridePhysics";
import {OBC_SERVICE} from "./openBikeControl";
import {deviceTrace} from "./diagnostics";
import {rememberDevice,rememberSource,useSavedSetup} from "./savedSetup";
import {startGamepads} from "./gamepad";
import {PowerMatch} from "./powerMatch";
import {basicTrainer} from "./basicTrainer";
import {HeartRateHold} from "./heartRateHold";
import {SPIN_DOWN} from "./ftmsControl";
/** How much of a descent's grade a smart trainer is sent in simulation mode. */

const roleOf=(kind:SensorKind):DeviceRole=>kind==="ftms"?"power":kind==="speed"?"cadence":kind;
export type ControllerTransport="auto"|"openbikecontrol"|"zwift"|"click2";
export function deviceFilters(role:DeviceRole,transport:ControllerTransport="auto"):BluetoothLEScanFilter[]{
  if(role==="controller"){
    const bridge={services:[OBC_SERVICE]};
    if(transport==="openbikecontrol")return [bridge];
    if(transport==="click2")return [{services:[0xfc82]},...[0x0a,0x0b].map(id=>({manufacturerData:[{companyIdentifier:ZWIFT_MANUFACTURER,dataPrefix:Uint8Array.of(id)}]}))];
    const direct:BluetoothLEScanFilter[]=[...ZWIFT_SERVICES.map(service=>({services:[service]})),
      ...ZWIFT_CONTROLLER_IDS.map(id=>({manufacturerData:[{companyIdentifier:ZWIFT_MANUFACTURER,dataPrefix:Uint8Array.of(id)}]}))];
    return transport==="zwift"?direct:[bridge,...direct];
  }
  if(role==="hr")return [{services:[0x180d]}];
  // Trainers that take control: FTMS, and the older Tacx (FE-C over BLE) and Wahoo KICKRs.
  if(role==="control")return [{services:[FITNESS_MACHINE]},{services:[FEC_SERVICE]},{namePrefix:"Tacx"},{namePrefix:"KICKR"}];
  if(role==="cadence")return [{services:[CYCLING_CADENCE]},{services:[CYCLING_POWER]},{services:[FITNESS_MACHINE]}];
  // A basic trainer chosen (basicTrainer.ts): a speed sensor supplies the power, as an estimate.
  return [{services:[CYCLING_POWER]},{services:[FITNESS_MACHINE]},...(basicTrainer()?[{services:[CYCLING_CADENCE]}]:[])];
}
/** ERG eases off below this cadence and holds full target again from ERG_OK_RPM (see ergRelief). */
const ERG_LOW_RPM=60,ERG_OK_RPM=70;
/** How long a cadence under 15 rpm, right after real pedalling, counts as the last real one (ms). */
/** Virtual gears: the grade a write eases toward a new road's (a fraction), and the most a sprint
 *  in a big gear is asked (W, within the trainer's own maximum). */
const GEAR_ROAD_STEP=.01,GEAR_SPRINT_MAX_W=1500;
/** Virtual gears' ceiling (W): the trainer's own rated maximum, to GEAR_SPRINT_MAX_W (a sprint in a
 *  big gear); the app's 600 W when it doesn't say (FE-C and older Wahoo trainers don't). */
export const gearCeiling=(control:Pick<TrainerControl,"ratedMaxW">)=>control.ratedMaxW!==undefined&&control.ratedMaxW>=100?Math.min(GEAR_SPRINT_MAX_W,control.ratedMaxW):GEAR_CEILING_W;
const CADENCE_HOLD_MS=1200;
/** A remembered device's connect gives up after this (ms): as the iOS app's (15 s). */
const REMEMBERED_CONNECT_MS=15_000;
function withTimeout<T>(work:Promise<T>,ms:number,onTimeout:()=>void,message:string):Promise<T>{
  return new Promise<T>((resolve,reject)=>{
    const timer=setTimeout(()=>{onTimeout();reject(new Error(message));},ms);
    work.then(v=>{clearTimeout(timer);resolve(v);},e=>{clearTimeout(timer);reject(e);});
  });
}

/** A control setup the rider has to change (no trainer, a mode it can't do): never retried. */
const setupError=(message:string)=>Object.assign(new Error(message),{setup:true});
/** A trainer whose control stays unanswered on a fresh link (its data may still come). */
const QUIET="Your trainer isn't answering control. Turn it off and on: it reconnects by itself.";

export class BleManager {
  private sensors=new Map<string,ConnectedSensor>();
  /** Each connected sensor's Bluetooth device: a trainer whose control stopped answering is dropped
   *  through it (and so reconnected, as a lost link is). */
  private devices=new Map<string,BluetoothDevice>();
  private subscribers=new Set<(event:BleEvent)=>void>();
  private remembered=new Map<DeviceRole,BluetoothDevice>();
  private pairing=false;
  /** Dropped devices being reconnected, by id; cleared when it comes back, gives up, or is paired again. */
  private dropped=new Map<string,{name:string;timer:ReturnType<typeof setTimeout>|null}>();
  private controlling=false;
  private lastTarget=0;
  private lastWrite=-Infinity;
  private lastSentAt=-Infinity;
  private forceWrite=true;
  private activeControlId:string|null=null;
  private controlEpoch=0;
  private controlQueue:Promise<void>=Promise.resolve();
  /** Ride control refused by the trainer (a rejected command, a failed write; back from a drop, it
   *  can still hold control for the old link): asked for again 2, 4, 8, then every 15 s, for two
   *  minutes of refusals, the ride going on meanwhile. (Unanswered, it is dropped and reconnected.)
   *  `ok`: when control last came back. */
  private controlRetry={timer:null as ReturnType<typeof setTimeout>|null,since:0,last:-Infinity,ok:-Infinity,n:0};
  private stopGamepads:(()=>void)|null=null;
  private controlTimer:ReturnType<typeof setInterval>|null=null;
  private lastWind=0;
  private autoGears=new AutoGears();
  private match:PowerMatch|null=null;
  /** Riding by heart rate: the watts that hold it, and when they last moved. */
  private hrHold:HeartRateHold|null=null;private hrAt=0;
  /** Turned off (in any mode), the hold is gone: turned on again, it starts from the rider's watts. */
  private hrHoldOff=useSensors.subscribe((s,was)=>{if(s.hrTarget===null&&was.hrTarget!==null)this.hrHold=null;});
  /** Load writes wait while the trainer runs its spin-down. */
  private calibrating=false;
  /** The road the rider is on; `held`: the ride is paused, loading or ended (no ERG target then). */
  private environment={grade:0,headwindMps:0,speedMps:0,massKg:85,cdA:.32,draftReduction:0,crr:ROLLING_RESISTANCE,held:false,towed:false};
  unavailableReason():string|null{
    if(globalThis.isSecureContext===false)return "Bluetooth pairing needs HTTPS or localhost.";
    if(typeof navigator==="undefined"||typeof navigator.bluetooth?.requestDevice!=="function")return bluetoothUnavailableText(typeof navigator==="undefined"?"other":bluetoothPlatform(navigator.userAgent,navigator.maxTouchPoints));
    return null;
  }
  isSupported(){return !this.unavailableReason();}
  list(){return [...this.sensors.values()];}
  has(kind:SensorKind){const role=roleOf(kind);return useSensors.getState().devices.some(device=>supportsRole(device,role));}
  canReconnect(kind:SensorKind){const role=roleOf(kind);return this.remembered.has(role)||useSavedSetup.getState().devices.some(d=>d.roles.includes(role));}
  async reconnect(kind:SensorKind){
    const role=roleOf(kind),state=useSensors.getState();
    const id=role==="controller"?this.remembered.get(role)?.id:state.sources[role];
    // The device that was this role's, again (not whichever was paired for the role last).
    const handle=id?(await navigator.bluetooth?.getDevices?.().catch(()=>[]))?.find(d=>d.id===id):undefined;
    if(id&&this.sensors.has(id))await this.disconnect(id);
    if(handle)this.remembered.set(role,handle);
    return this.requestAndConnect(kind,true);
  }
  subscribe(callback:(event:BleEvent)=>void){this.subscribers.add(callback);return()=>{this.subscribers.delete(callback);};}
  private emit(event:BleEvent){for(const callback of this.subscribers){try{callback(event);}catch(error){console.error("Device subscriber failed",error);}}}
  async selectSource(role:Exclude<DeviceRole,"controller">,id:string|null){
    if(id){const device=useSensors.getState().devices.find(d=>d.id===id);if(!device||!supportsRole(device,role))throw new Error(`This device cannot provide ${role}.`);}
    if(role==="control"&&useSensors.getState().sources.control!==id)await this.setControlMode("off");
    useSensors.getState().selectSource(role,id);
    rememberSource(role,id);
    if(useSensors.getState().rideActive)await this.resumeRideControl();
  }
  /** A power meter that isn't the trainer gets matched (powerMatch.ts). */
  private matchFor(trainerId:string){
    const state=useSensors.getState(),meterId=state.sources.power;
    if(!meterId||meterId===trainerId||state.mode!=="trainer")return null;
    if(this.match?.key!==`${meterId}|${trainerId}`)this.match=PowerMatch.for(meterId,trainerId);
    return this.match;
  }
  /** The control clock's tick: both readings go to the match on every tick (not only when a write
   *  is due: those skip a tick whenever the timer fires early, halving the samples), then the load. */
  controlTick(now=performance.now()){
    const state=useSensors.getState(),match=this.activeControlId?this.matchFor(this.activeControlId):null;
    if(match){
      const meter=state.readings[state.sources.power!]?.power,trainer=state.readings[this.activeControlId!]?.power;
      // A moved match goes to the trainer now, not at the next keep-alive.
      if(freshMetric(meter,now,2000)&&freshMetric(trainer,now,2000)&&match.sample(meter!.value,trainer!.value,now))this.forceWrite=true;
    }
    this.updateControl(now);
  }
  private stopControlTimer(){if(this.controlTimer!==null)clearInterval(this.controlTimer);this.controlTimer=null;}
  private preferredMode():ControlMode{
    const state=useSensors.getState();if(state.controlPreference!=="auto")return state.controlPreference;
    const device=state.devices.find(d=>d.id===state.sources.control);if(!device)return "off";
    if(device.capabilities.erg&&state.sources.cadence)return "gears";
    return device.capabilities.simulation?"route":device.capabilities.erg?"erg":"off";
  }
  /** `persist` false: for this session only (a workout's choice), the rider's saved feel untouched. */
  async configureControl(preference:ControlPreference,persist=true){
    if(preference!==useSensors.getState().controlPreference)this.autoGears.reset();
    if(persist)useSensors.getState().setControlPreference(preference);else useSensors.setState({controlPreference:preference});
    const state=useSensors.getState(),mode=preference==="auto"&&!state.rideActive?"off":this.preferredMode();
    if(state.resistance==="on"&&state.controlMode===mode&&state.sources.control===this.activeControlId)return;
    await this.setControlMode(mode);
  }
  async startResistance(){if(useSensors.getState().controlPreference==="off")useSensors.getState().setControlPreference("auto");await this.setControlMode(this.preferredMode());}
  async beginRide(){useSensors.setState({rideActive:true});await this.resumeRideControl();}
  /** A device no longer lost: back, or let go of on purpose (or the ride over: nothing to reconnect for). */
  private unlose(id?:string){if(useSensors.getState().lost.some(l=>id===undefined||l.id===id))useSensors.setState(s=>({lost:id===undefined?[]:s.lost.filter(l=>l.id!==id)}));}
  async endRide(){this.unlose();this.hrHold=null;useSensors.setState({rideActive:false});this.environment.grade=0;this.environment.headwindMps=0;this.environment.speedMps=0;await this.setControlMode("off");}
  async setInputMode(mode:"keyboard"|"trainer"){
    useSensors.getState().setMode(mode);
    if(mode==="keyboard"){this.unlose();this.hrHold=null;}
    if(mode==="keyboard")await this.setControlMode("off");
    else if(useSensors.getState().rideActive)await this.resumeRideControl();
  }
  private async resumeRideControl(){
    const state=useSensors.getState();if(!state.rideActive||state.restoring||state.mode!=="trainer"||!state.sources.control||state.resistance==="enabling")return;
    const mode=this.preferredMode();if(state.resistance==="on"&&state.controlMode===mode&&state.sources.control===this.activeControlId)return;
    await this.setControlMode(mode);
  }
  shift(delta:number){
    if(!Number.isFinite(delta)||delta===0)return;
    const state=useSensors.getState();
    // ERG: + / − move the watts by 5, or the heart-rate target by a beat when riding by heart rate.
    if(state.controlMode==="erg"||state.controlPreference==="erg")state.setControlTuning(state.hrTarget!==null?{hrTarget:state.hrTarget+Math.sign(delta)}:{ergWatts:state.ergWatts+Math.sign(delta)*5});
    else{this.autoGears.manualShift(performance.now(),!controlSessionHeld());state.shiftGear(delta);this.shiftNow();}
  }
  setGear(gear:number){
    if(!Number.isFinite(gear))return;
    this.autoGears.manualShift(performance.now(),!controlSessionHeld());useSensors.getState().setGear(gear);this.shiftNow();
  }
  /** A shift is felt at once, as a step: the next write goes out now and jumps to the new gear's
   *  load (road changes stay smoothed). Riders called delayed, mushy shifts the worst of virtual gears. */
  private gearStep=false;
  /** Virtual gears' road: the grade eased toward the route's, GEAR_ROAD_STEP a write; taken as it is
   *  when gears begin or the ride comes back (a mode, a pause, a gap in the writes: `gearRoadAt`). */
  private gearRoad=0;
  private gearRoadFresh=true;
  private gearRoadAt=-Infinity;
  /** Work me out: the coach's watts, ridden in smart gears as a wind (coachHeadwind) set for the
   *  rider's own cadence (its average over about 20 s, 75-120 rpm); null: no coach. */
  private coachWatts:number|null=null;
  /** Smart gears on a trainer that shifts by itself (its Zwift session opened): sent the road and
   *  the gear, not watts. Null on any other trainer, mode, or if the session failed. */
  private native:ZwiftNativeGears|null=null;
  private coachRpm=88;
  private coachAt=-Infinity;
  private coachSeedAt=-Infinity;
  setCoachWatts(watts:number|null){
    if(watts===this.coachWatts)return;
    // The coach letting go: auto gears pick the gear for the speed again (the gear held under the
    // wind may be far off for the road alone).
    if(watts===null)this.autoGears.reset();
    // A session starts from the rider's cadence: followed whole for 5 s from their first real
    // pedalling (a spin-up, a high first reading), Setup's until then (from 88, or the last
    // session's, a 105 rpm rider's first seconds cost 323 W of 250).
    else if(this.coachWatts===null){this.coachRpm=Math.max(75,Math.min(120,useSensors.getState().autoCadence));this.coachAt=-Infinity;this.coachSeedAt=-Infinity;}
    this.coachWatts=watts===null?null:Math.max(0,Math.min(600,watts));this.forceWrite=true;this.lastWrite=-Infinity;this.updateControl(performance.now());
  }
  /** The rider's real gear on the trainer, learned from its wheel speed against their cadence: once
   *  known, the flywheel's speed turns the virtual gears (smooth, quick, no gaps between crank events). */
  private realGear=new RealGear();
  /** The last cadence the rider pedalled at (≥ 15 rpm), its sample time and when it was seen. */
  private pedalled={value:0,ts:0,at:-Infinity};
  /** ERG's share of its target (0.5-1): below ERG_LOW_RPM it eases toward half over 3 s, so a
   *  rider bogged down at 40 rpm can spin back up instead of grinding to a stop (the "death
   *  spiral"); from ERG_OK_RPM it comes back to full over 5 s. */
  private ergRelief=1;private ergReliefAt=0;
  /** The cadence sources that have read real pedalling (15 rpm and more): only theirs is a 0 believed. */
  private crankSeen=new Set<string>();
  /** The workout step's own cadence ERG last saw, and when easing may begin again after it changed. */
  private ergStepRpm:number|null=null;private ergGraceUntil=-Infinity;
  private shiftNow(){if(useSensors.getState().controlMode!=="gears")return;this.gearStep=true;this.forceWrite=true;this.lastWrite=-Infinity;this.updateControl(performance.now());}
  enableGamepads(){
    if(!navigator.getGamepads)throw new Error("This browser does not support gamepads.");
    this.stopGamepads?.();
    this.stopGamepads=startGamepads(sensor=>{this.sensors.set(sensor.id,sensor);sensorConnected(sensor,"controller");},id=>{this.sensors.delete(id);sensorDisconnected(id);});
  }
  /** Once a visit, the saved setup comes back by itself (after a reload, an invite link, a resumed
   *  ride), the way a dropped device does; a device that doesn't answer stays on Reconnect saved setup. */
  autoRestore(){
    if(this.autoRestored)return;this.autoRestored=true;
    const saved=useSavedSetup.getState();
    if(!saved.devices.length||!navigator.bluetooth?.getDevices||this.unavailableReason()||useSensors.getState().devices.length)return;
    void this.restoreSetup().catch(error=>deviceTrace("restore",`Saved setup: ${(error as Error).message}`));
  }
  private autoRestored=false;
  /** How long a remembered device's connect may take (REMEMBERED_CONNECT_MS; tests shorten it). */
  connectTimeoutMs=REMEMBERED_CONNECT_MS;
  async restoreSetup(){
    const saved=useSavedSetup.getState(),sources={...saved.sources};
    if(!navigator.bluetooth?.getDevices)throw new Error("This browser cannot restore device grants. Pair each device again.");
    let published=false;
    // `again`: once more at the end, for the saved roles of the devices back since an early publish
    // (a device back later takes its saved role, not whichever it would fill by default).
    const publish=(again=false)=>{
      if(published&&!again)return;published=true;
      // Publish the saved selection atomically, even if only some devices came back. A missing
      // meter must not turn a trainer into an implicit fallback.
      const state=useSensors.getState(),restored={...state.sources};
      for(const [role,id] of Object.entries(sources)){
        const device=state.devices.find(d=>d.id===id);
        if(device&&supportsRole(device,role as DeviceRole))restored[role as Exclude<DeviceRole,"controller">]=id;
        else if(!again)restored[role as Exclude<DeviceRole,"controller">]=null;
      }
      useSensors.setState({sources:restored,restoring:false});
    };
    useSensors.setState({restoring:true});
    try{
      await this.setControlMode("off");
      const granted=await navigator.bluetooth.getDevices(),errors:string[]=[];
      // The trainer and sensors first, then controllers (a Click waits up to 45 s for a press): the
      // ride has its power while they come.
      const ordered=[...saved.devices].sort((a,b)=>Number(a.roles.includes("controller"))-Number(b.roles.includes("controller")));
      // Power shows once its own saved source is back (a strap left at home or a controller doesn't
      // hold it up); a power meter still to come keeps the trainer from standing in for it.
      // A power meter still connected (Reconnect pressed mid-ride for a strap) keeps showing its watts
      // throughout, not blanked while each sleeping device is tried.
      const early=!!sources.power&&this.sensors.has(sources.power);
      if(!sources.power||early)publish();
      for(const device of ordered){
        if(device.roles.includes("controller"))publish();
        if(this.sensors.has(device.id)){if(sources.power===device.id)publish();continue;}
        const handle=granted.find(d=>d.id===device.id);if(!handle){errors.push(`${device.name}: pair again to renew permission`);continue;}
        const role=device.roles.find(r=>r!=="controller"&&sources[r]===device.id)??device.roles[0];if(!role)continue;this.remembered.set(role,handle);
        try{await this.requestAndConnect(role,true);if(sources.power===device.id)publish();}catch(error){errors.push(`${device.name}: ${(error as Error).message}`);}
      }
      if(errors.length)throw new Error(errors.join(" · "));
    }finally{publish();if(published)publish(true);}
    if(useSensors.getState().rideActive)await this.resumeRideControl();
  }
  async requestAndConnect(kind:SensorKind,remembered=false,showAll=false,transport?:ControllerTransport):Promise<ConnectedSensor>{
    const role=roleOf(kind),reason=this.unavailableReason();
    if(reason){useSensors.setState({error:reason});throw new Error(reason);}
    if(this.pairing)throw new Error("Finish the current pairing first.");
    this.pairing=true;useSensors.setState({pairing:role,status:"scanning",error:null});this.emit({t:"scanning"});
    let candidate:BluetoothDevice|undefined;
    try{
      const optionalServices:BluetoothServiceUUID[]=[FITNESS_MACHINE,CYCLING_POWER,CYCLING_CADENCE,0x180d,0x180a,0x180f,FEC_SERVICE,OBC_SERVICE,...ZWIFT_SERVICES];
      let previous=remembered?this.remembered.get(role):undefined;
      if(remembered&&!previous){const saved=useSavedSetup.getState(),id=(role!=="controller"&&saved.sources[role])||saved.devices.find(d=>d.roles.includes(role))?.id;previous=(await navigator.bluetooth.getDevices?.())?.find(d=>d.id===id);if(!previous)throw new Error("Device permission could not be restored. Use Pair to choose it again.");}
      const device=previous??await navigator.bluetooth.requestDevice(showAll?{acceptAllDevices:true,optionalServices}:{filters:deviceFilters(role,transport),optionalServices});
      const existing=this.sensors.get(device.id);
      if(existing){
        const info=useSensors.getState().devices.find(d=>d.id===device.id);
        if(!info||!supportsRole(info,role))throw new Error(`This paired connection does not provide ${role}. Choose a compatible source.`);
        if(role!=="controller")await this.selectSource(role,device.id);return existing;
      }
      candidate=device;this.remembered.set(role,device);
      useSensors.setState({status:"connecting"});this.emit({t:"connecting",name:device.name??"Bluetooth device"});
      const onReading=(reading:SensorReading)=>{sensorReading(device.id,reading);this.emit({t:"data",id:device.id,reading});};
      // Only an unexpected drop lands here (disconnect() closes the sensor first): reconnect in the background.
      const onDisconnect=(reason?:string)=>{
        // Only a device that was riding is tried again (one that failed while pairing isn't), and it
        // comes back to the roles it held: not the power a meter took while it was the trainer's.
        const wasConnected=this.sensors.has(device.id),before={...useSensors.getState().sources};
        if(useSensors.getState().sources.control===device.id)this.cancelCalibration();this.sensors.delete(device.id);sensorDisconnected(device.id);controllerDisconnected(device.id);if(this.activeControlId===device.id){this.activeControlId=null;this.controlEpoch++;this.stopControlTimer();freeTrainer();}if(reason)useSensors.setState({error:reason});this.emit({t:"disconnected",id:device.id,kind});if(wasConnected)this.reconnectDropped(device,kind,before);};
      let sensor:ConnectedSensor;
      // A remembered device (a restore, a drop) that doesn't answer in REMEMBERED_CONNECT_MS lets go
      // of the line: one out of range mustn't hold every other device's reconnect (nor the Pair buttons).
      const connecting=role==="controller"?connectController(device,onDisconnect,transport==="click2"):connectTrainer({device,role,onReading,onDisconnect});
      // (One that answers after all, once given up on, is closed again.)
      let gaveUp=false;
      if(previous)connecting.then(late=>{if(gaveUp)void late.disconnect().catch(()=>{});},()=>{});
      sensor=previous?await withTimeout(connecting,this.connectTimeoutMs,()=>{gaveUp=true;try{device.gatt?.disconnect();}catch{}},`${device.name??"The device"} didn't answer. Wake it and try again.`):await connecting;
      if(!device.gatt?.connected){await sensor.disconnect();throw new Error("Device disconnected during pairing. Wake it and retry.");}
      if(role==="control"&&useSensors.getState().sources.control!==sensor.id)await this.setControlMode("off");
      this.sensors.set(sensor.id,sensor);this.devices.set(sensor.id,device);sensorConnected(sensor,role);
      this.unlose(sensor.id);track("device-paired",{role,protocol:sensor.protocol??"unknown"});rememberDevice(useSensors.getState().devices.find(d=>d.id===sensor.id)!);deviceTrace(sensor.id,`Connected: ${sensor.protocol}`);this.emit({t:"connected",sensor});
      if(useSensors.getState().rideActive&&!useSensors.getState().restoring)this.resumeRideControl().catch(()=>{});
      return sensor;
    }catch(error){
      if(candidate&&!this.sensors.has(candidate.id)){try{candidate.gatt?.disconnect();}catch{}sensorDisconnected(candidate.id);controllerDisconnected(candidate.id);}
      if(candidate||(error as Error).name!=="NotFoundError"){const message=(error as Error).message||"Could not pair this device.";track("pairing-failed",{role,reason:(error as Error).name||"Error"});deviceTrace(candidate?.id??role,message);useSensors.setState({error:message});this.emit({t:"error",message});}
      throw error;
    }finally{this.pairing=false;useSensors.setState({pairing:null,status:"idle"});}
  }
  /**
   * A device dropped mid-ride (Bluetooth range, a trainer's firmware, sleep): try it again in the
   * background, 1, 2, 4 and 8 s after, then every 10 s for two minutes, without the rider leaving the
   * ride; ride control comes back with it. Meanwhile power reads nothing and the rider coasts.
   */
  private reconnectDropped(device:BluetoothDevice,kind:SensorKind,before:Record<Exclude<DeviceRole,"controller">,string|null>={power:null,cadence:null,hr:null,control:null}){
    if(this.dropped.has(device.id))return;
    const name=device.name??"Your device";let started=Date.now();
    const entry={name,timer:null as ReturnType<typeof setTimeout>|null};
    this.dropped.set(device.id,entry);this.showDropped();
    deviceTrace(device.id,"Dropped: reconnecting");
    const finish=(message?:string)=>{if(entry.timer)clearTimeout(entry.timer);this.dropped.delete(device.id);this.showDropped();if(message)useSensors.setState(s=>({error:message,lost:s.lost.some(l=>l.id===device.id)?s.lost:[...s.lost,{id:device.id,name}]}));};
    const attempt=async(n:number)=>{
      entry.timer=null;
      if(this.dropped.get(device.id)!==entry)return;
      if(this.sensors.has(device.id)){finish();return;}
      // Another device pairing holds the line: this one looks again shortly, its two minutes waiting.
      if(this.pairing){started+=500;entry.timer=setTimeout(()=>attempt(n),500);return;}
      this.remembered.set(roleOf(kind),device);
      try{await this.requestAndConnect(kind,true);deviceTrace(device.id,"Reconnected");this.giveBackSources(device.id,before);finish();return;}
      catch{/* still gone: try again */}
      if(Date.now()-started>=120_000){finish(`${name} dropped and didn't come back. Wake it, then press Reconnect.`);return;}
      entry.timer=setTimeout(()=>attempt(n+1),n<4?1000*2**n:10_000);
    };
    entry.timer=setTimeout(()=>attempt(1),1000);
  }
  /** A device back from a drop holds the roles it held before it dropped; a role another device
   *  held then (a power meter's power, while the trainer controls) goes back to that one. */
  private giveBackSources(id:string,before:Record<Exclude<DeviceRole,"controller">,string|null>){
    const state=useSensors.getState();
    for(const role of ["power","cadence","hr","control"] as const){
      const then=before[role];
      if(state.sources[role]===id&&then&&then!==id&&state.devices.some(d=>d.id===then))void this.selectSource(role,then).catch(()=>{});
    }
  }
  private showDropped(){useSensors.setState({reconnecting:[...this.dropped.values()].map(d=>d.name)});}

  async disconnect(id:string){
    this.unlose(id);
    const sensor=this.sensors.get(id);if(!sensor)return;
    if(useSensors.getState().sources.control===id)this.cancelCalibration();
    if(this.activeControlId===id)await this.setControlMode("off").catch(()=>{});
    await sensor.disconnect();this.sensors.delete(id);sensorDisconnected(id);controllerDisconnected(id);
    if(this.activeControlId===id){this.activeControlId=null;this.controlEpoch++;this.stopControlTimer();freeTrainer();}
    this.emit({t:"disconnected",id,kind:sensor.kind});
  }
  /** The control trainer's spin-down calibration (FTMS): speed up past the band it asks for, then
   *  coast; it reports stop-pedalling, then success or error. Load writes pause meanwhile. */
  async calibrate(){
    const state=useSensors.getState(),sensor=state.sources.control?this.sensors.get(state.sources.control):undefined;
    if(!sensor?.control?.startSpinDown)throw new Error("This trainer doesn't offer a spin-down.");
    if(this.calibrating)return;
    this.calibrating=true;useSensors.setState({calibration:{step:"starting"}});
    let over=false;
    const finish=(calibration:Calibration|null)=>{if(over)return;over=true;clearTimeout(timer);this.calibrating=false;this.cancelCalibration=()=>{};this.forceWrite=true;useSensors.setState({calibration});deviceTrace(sensor.id,`Spin-down: ${calibration?.step??"cancelled"}`);};
    const timer=setTimeout(()=>finish({step:"failed",message:"The trainer didn't finish its spin-down. Warm up, then try again."}),120_000);
    this.cancelCalibration=()=>finish(null);
    try{
      const band=await sensor.control.startSpinDown(status=>{
        if(status===SPIN_DOWN.stopPedaling&&!over)useSensors.setState(s=>({calibration:{...s.calibration,step:"coast"}}));
        else if(status===SPIN_DOWN.success)finish({step:"done"});
        else if(status===SPIN_DOWN.error)finish({step:"failed",message:"The spin-down didn't take. Pedal faster before you stop, then try again."});
      });
      if(!over&&useSensors.getState().calibration?.step==="starting")useSensors.setState({calibration:{step:"speed-up",...(band??{})}});
    }catch(error){finish({step:"failed",message:(error as Error).message});}
  }
  cancelCalibration=()=>{};
  setResistance(enabled:boolean){return this.configureControl(enabled?"route":"off");}
  setControlMode(mode:ControlMode){
    // A new mode (a ride starting or ending, another choice) ends a spin-down under way.
    this.cancelCalibration();
    const epoch=++this.controlEpoch;if(mode==="off")this.controlBack(true);
    // (ERG's grace counts from a step change it sees, not one from a mode or ride before.)
    this.ergStepRpm=heldStepCadence();this.ergGraceUntil=-Infinity;
    this.autoGears.reset();this.gearRoadFresh=true;
    // A heart-rate hold belongs to ERG: another mode (or the ride's end) starts the next from the
    // rider's own watts; a trainer back from a drop (off on the way) goes on from the watts it held.
    if(mode==="gears"||mode==="route")this.hrHold=null;
    this.stopControlTimer();
    this.native=null;
    useSensors.setState({controlMode:"off",resistance:mode==="off"?"off":"enabling",controlError:null,controlLive:null});
    const operation=this.controlQueue.then(async()=>{
      if(epoch!==this.controlEpoch)return;
      const state=useSensors.getState(),previous=this.activeControlId?this.sensors.get(this.activeControlId):undefined;
      const selected=state.sources.control?this.sensors.get(state.sources.control):undefined;
      try{
        // The trainer we held is let go, or forgotten if letting go fails (a fault, a dropped link):
        // never left pointing at it, or a reconnection under the same id would be "released" before
        // it ever asked for control, and refuse every start after.
        // (Its let-go refused as "control not permitted": it is no longer ours, and the retry, a mode
        // change or the ride's end goes on: the retry came 6 s late, and the ride's end threw.)
        try{if(previous)await previous.control?.disable();}
        catch(error){if((error as {code?:number}).code!==5)throw error;}
        finally{this.activeControlId=null;}
        if(mode==="off"){freeTrainer();return;}
        if(epoch!==this.controlEpoch)return;
        if(!selected?.control)throw setupError("Choose a controllable trainer first.");
        if(mode==="route"&&!selected.control.simulation)throw setupError("This device does not support route simulation.");
        if((mode==="erg"||mode==="gears")&&!selected.control.erg)throw setupError("This device does not support ERG target power.");
        if(!await claimTrainer())throw new Error(OTHER_TAB);
        await selected.control.enable();
        // Smart gears on a trainer that shifts by itself: its own session (zwiftHub.ts). Refused, the
        // smart gears ride on ERG targets as on any trainer.
        if(mode==="gears"&&selected.control.native)try{await selected.control.native.start();this.native=selected.control.native;deviceTrace(selected.id,"Zwift gears: the trainer shifts");}
        catch(error){deviceTrace(selected.id,`Zwift gears refused (${(error as Error).message}) · smart gears by ERG`);}
        if(epoch!==this.controlEpoch||!this.sensors.has(selected.id)){
          if(this.sensors.has(selected.id))await selected.control.disable();
          return;
        }
        this.activeControlId=selected.id;this.lastTarget=0;this.lastWind=0;this.lastWrite=-Infinity;this.lastSentAt=-Infinity;this.forceWrite=true;
        useSensors.setState({controlMode:mode,resistance:"on"});this.controlBack();
        // The I/O clock is independent of WebGL: explicit setup/warm-up modes
        // work too, and a slow rendering frame cannot stop trainer updates.
        this.controlTimer=setInterval(()=>this.controlTick(),500);
      }catch(error){
        if(!this.activeControlId)freeTrainer();
        if(epoch===this.controlEpoch){useSensors.setState({controlMode:"off",resistance:"error",controlError:(error as {timeout?:boolean}).timeout?QUIET:(error as Error).message});this.retryControl(error);}
        // Another tab has the trainer: when it lets go (its ride ends, it closes), this ride takes it.
        // (Claimed, and not taken up, the claim is let go.)
        if((error as Error).message===OTHER_TAB)whenFree(()=>{void (useSensors.getState().rideActive?this.resumeRideControl():Promise.resolve()).catch(()=>{}).finally(()=>{if(!this.activeControlId)freeTrainer();});});
        throw error;
      }
    });
    this.controlQueue=operation.catch(()=>{});return operation;
  }
  updateGrade(grade:number,now=performance.now()){
    this.environment.grade=Number.isFinite(grade)?grade:0;this.updateControl(now);
  }
  updateEnvironment(value:Partial<typeof this.environment>,now=performance.now()){
    Object.assign(this.environment,value);this.updateControl(now);
  }
  private updateControl(now:number){
    const state=useSensors.getState();
    if(this.controlling||this.calibrating||now-this.lastWrite<500||state.resistance!=="on")return;
    this.lastWrite=now;
    const device=this.activeControlId?this.sensors.get(this.activeControlId):undefined;if(!device?.control)return;
    // A separate power meter reconnecting (its watts and cadence stale): the trainer's own fresh
    // readings keep its load on meanwhile; what the rider sees and the file stay the meter's.
    const selected=selectedTelemetry(now),own=useSensors.getState().readings[device.id];
    const stand=selected.mode==="trainer"&&!freshMetric(selected.power,now)&&freshMetric(own?.power,now);
    // (A cadence sensor gone quiet: the trainer's own cadence, when it reads one; ERG let go of a
    // rider still turning 90 rpm at 300 W. Its 0 can be "no sensor", FE-C's 0xFF: not believed.)
    const quietPod=selected.cadenceConnected&&!freshMetric(selected.cadence,now)&&freshMetric(own?.cadence,now)&&own!.cadence!.value>=15;
    const telemetry=stand?{...selected,power:own!.power,...(!freshMetric(selected.cadence,now)&&freshMetric(own?.cadence,now)?{cadence:own!.cadence}:{})}:quietPod?{...selected,cadence:own!.cadence}:selected;
    const active=telemetry.mode==="trainer"&&freshMetric(telemetry.power,now),match=this.matchFor(device.id);
    // The road as it is (the game's speed comes from it): virtual gears load it whole, climbs and
    // descents alike, so the legs' cadence and the ride's speed stay one bike's. Hill feel softens a
    // simulation's climbs only (Follow route): scaling the road under a gear left a 9 % climb turning
    // 90 rpm at 3 km/h, and a −7 % descent at 60 km/h with half its gravity and all its air (600 W).
    // (Virtual gears take the road up to its steepest, 20 %; a simulation's trainer up to ±15 %.)
    const e={...this.environment,spread:GEAR_SPREADS[state.gearSteps]},road=Math.max(-GEAR_MAX_GRADE,Math.min(GEAR_MAX_GRADE,e.grade)),slope=Math.max(-.15,Math.min(.15,road));
    const simSlope=slope>0?Math.min(.15,slope*state.difficulty):slope;
    // The wind toggle is a simulation's too: virtual gears load the road's wind, which the ride's
    // speed has in it (off, the legs rode still air while the bike crawled into a gale or flew with it).
    const headwind=state.windEnabled?e.headwindMps:0,gearWind=e.headwindMps;
    // Virtual gears ease a change of road in (1 % of grade a write, as a simulation's grade is), and
    // follow the legs at once: a sprint's cadence, a shift (a watts ramp held a sprint back seconds).
    // (Eased from where the ride is: resumed on a climb, the legs crawled up it from a pause's flat.
    // A trainer that shifts by itself takes the road as it is: its own flywheel eases it, as Zwift's.)
    if(state.controlMode!=="gears"||e.held)this.gearRoadFresh=true;
    else if(this.gearRoadFresh||this.native||now-this.gearRoadAt>2000){this.gearRoad=road;this.gearRoadFresh=false;}
    else this.gearRoad+=Math.max(-GEAR_ROAD_STEP,Math.min(GEAR_ROAD_STEP,road-this.gearRoad));
    if(state.controlMode==="gears"&&!e.held)this.gearRoadAt=now;
    const ceiling=gearCeiling(device.control);
    let gear=state.gear;
    // Cadence for the gears: a reading under 15 rpm within CADENCE_HOLD_MS of real pedalling is a
    // gap between crank events (common at a slow, heavy cadence), not a stop; dropping the load on
    // it let a climb go slack, then bite again.
    let cadence=telemetry.cadence;
    if(freshMetric(cadence,now)){
      if(cadence!.value>=15)this.pedalled={value:cadence!.value,ts:cadence!.ts,at:now};
      else if(now-this.pedalled.at<CADENCE_HOLD_MS)cadence={value:this.pedalled.value,ts:this.pedalled.ts};
    }
    // Auto gears trim the cadence by the road's load; under the coach's wind the load is the coach's
    // in any gear (a shift changes no cadence), so they stand still and would only ratchet.
    // (Not on hold: a pause's flat shifted a climb's gear up to 16, then resumed in it on the climb.
    // On the road the load is on.)
    if(state.controlMode==="gears"&&state.controlPreference==="auto"&&this.coachWatts===null&&!e.held){
      gear=this.autoGears.update({gear,targetRpm:heldStepCadence()??state.autoCadence,learn:!controlSessionHeld(),cadence:active?cadence:undefined,power:active?telemetry.power:undefined,grade:this.gearRoad,environment:{...e,headwindMps:gearWind,ceiling},now});
      // The cadence the rider shifted to by hand: theirs from now on, this ride and the next.
      const learned=this.autoGears.takeLearned();
      if(learned!==null&&learned!==state.autoCadence){state.setControlTuning({autoCadence:learned});deviceTrace(device.id,`Auto gears learn ${learned} rpm`);}
      // Avoid writing localStorage on every automatic shift.
      // An automatic shift is felt at once, as a manual one is (a ramp left a climb's load on the
      // legs for seconds after shifting down into it).
      if(gear!==state.gear){useSensors.setState({gear});this.gearStep=true;deviceTrace(device.id,`Auto gear ${state.gear} → ${gear} · ${Math.round(cadence!.value)} rpm`);}
    }
    let target=0,wind=0,coasting=false,requiredRpm:number|undefined,reason="Waiting for power",coachWind:number|undefined;
    if(active){
      // Descents reach the trainer whole: the trainer's own speed and the road give what the road
      // would (near nothing at a descent's own speed, the air past it); at half (as Zwift sends them)
      // a −7 % descent at 60 km/h kept half its gravity off and all its air on, a wall of a descent.
      if(state.controlMode==="route"){target=simSlope;wind=headwind;reason=slope<0?"Descent + wind":"Route + wind";}
      else if(state.controlMode==="erg"){
        // Riding by heart rate: the watts come from the heart's distance from its target, steered only
        // while pedalling (stopped, the heart falls with no load to answer to: the hold would wind up).
        // (No fresh cadence at all, a sensor gone quiet: the power says it. So it does over a 0 under
        // measured power from a source that has never read pedalling: a trainer with no crank sensor
        // sends 0, and ERG let go of a rider at 200 W. Any other's 0 is a stop.)
        const cadenceFrom=telemetry.cadence===own?.cadence?device.id:selected.cadenceDevice?.id??"";
        if(freshMetric(telemetry.cadence,now)&&telemetry.cadence!.value>=15)this.crankSeen.add(cadenceFrom);
        const legsRpm=freshMetric(telemetry.cadence,now)&&!(telemetry.cadence!.value===0&&telemetry.power!.value>0&&!this.crankSeen.has(cadenceFrom))?telemetry.cadence!.value:null;
        const pedalling=legsRpm!==null?legsRpm>=15:telemetry.power!.value>0;
        let erg=state.ergWatts;
        if(state.hrTarget!==null){
          if(!this.hrHold){this.hrHold=new HeartRateHold(state.ergWatts);this.hrAt=now;}
          const dtHr=Math.max(0,Math.min(2,(now-this.hrAt)/1000));this.hrAt=now;
          // (Nor while the ride is held: an easy spin through a pause wound it up 60 W.)
          erg=pedalling&&!this.environment.held?this.hrHold.step(telemetry.heartRate,state.hrTarget,dtHr):Math.round(this.hrHold.watts);
        }else this.hrHold=null;
        // A held ride takes no power (rideEngine.ts heldEffort): ERG lets go too, not 320 W held
        // through a menu or the ride's summary while the clock and the file stand still.
        target=pedalling&&!this.environment.held?erg:0;
        const dt=Math.max(0,Math.min(1,(now-this.ergReliefAt)/1000));this.ergReliefAt=now;
        // A step's own cadence gone (a torque block's end): the legs get 10 s to come up from it before
        // ERG eases at its usual 60 rpm (a recovery after 50 rpm was eased from its first seconds, and
        // stayed eased at 65). Only when the bar rises: a block starting lowers it, and a bog-down then
        // is eased at once.
        const held=heldStepCadence(),low=(rpm:number|null)=>Math.min(ERG_LOW_RPM,(rpm??Infinity)-10);
        if(held!==this.ergStepRpm){if(low(held)>low(this.ergStepRpm))this.ergGraceUntil=now+10_000;this.ergStepRpm=held;}
        if(target>0&&legsRpm!==null){
          // A workout step's own low cadence (a torque block's 50 rpm) is the point, not a spiral:
          // eased only 10 rpm under it, back at full from it.
          const rpm=legsRpm;
          if(rpm<low(held)){if(now>=this.ergGraceUntil)this.ergRelief=Math.max(.5,this.ergRelief-dt*.5/3);}
          else if(rpm>=Math.min(ERG_OK_RPM,held??Infinity))this.ergRelief=Math.min(1,this.ergRelief+dt/5);
        }else if(target===0)this.ergRelief=1;
        target=Math.round(target*this.ergRelief);
        reason=target>0?this.ergRelief<1?"Easing off · spin back up":state.hrTarget!==null?telemetry.heartRate?`Holding ${state.hrTarget} bpm · now ${Math.round(telemetry.heartRate)}`:"Heart rate lost · holding watts":"Holding target":this.environment.held?"Ride on hold":erg<=0?"No load":"Pedal to apply load";
      }
      // A held ride takes no power (rideEngine.ts heldEffort), as in ERG: 900 W went on loading a
      // pause's flat in the gear Auto chose for it.
      else if(state.controlMode==="gears"&&e.held)reason="Ride on hold · load released";
      else if(state.controlMode==="gears"){
        const wheel=state.readings[device.id]?.speed,trainerSpeed=freshMetric(wheel,now)?wheel!.value:undefined;
        this.realGear.sample(now,trainerSpeed,freshMetric(cadence,now)?cadence!.value:undefined);
        if(freshMetric(cadence,now)){
          const rpm=cadence!.value,legs=rpm>=20?this.realGear.legs(trainerSpeed)??rpm:rpm;
          if(this.coachWatts!==null){
            const dt=Math.max(0,Math.min(2,(now-this.coachAt)/1000));this.coachAt=now;
            // (To 120, the cadence Setup allows: capped at 100, a 250 W target cost 322 W at 110 rpm.)
            if(rpm>=60&&this.coachSeedAt===-Infinity)this.coachSeedAt=now;
            this.coachRpm+=(Math.max(75,Math.min(120,rpm))-this.coachRpm)*(now-this.coachSeedAt<5000?1:Math.min(1,dt/20));
            coachWind=coachHeadwind(this.coachWatts,this.coachRpm,gear,this.gearRoad,e);
          }
          // The freehub reads the ride's speed against the legs only while it is the legs' own: under the
          // coach's wind the load is the coach's in any gear, and a rider the group pulls along (keep
          // together) rides faster than their gear: both went to 0 W, "Freewheel · shift up".
          const own=coachWind===undefined&&!e.towed;
          const load=virtualGearState(legs,gear,this.gearRoad,{...e,...(own?{}:{speedMps:undefined}),headwindMps:coachWind??gearWind,ceiling});target=load.watts;coasting=load.coasting;
          const overrun=load.requiredRpm-rpm>=4;requiredRpm=overrun?load.requiredRpm:undefined;
          reason=coasting?rpm<15?"Coasting":overrun?state.controlPreference==="auto"?"Freewheel · auto gears":"Freewheel · shift up":"Downhill coasting":coachWind!==undefined?"Coach's wind":state.controlPreference==="auto"?this.autoGears.holding(now)?"Auto gears · manual hold":"Auto gears":"Smart gears";
        }else reason="Waiting for cadence";
      }
    }
    if(state.mode!=="trainer")reason="Keyboard input · load released";
    else if(!active&&telemetry.power)reason="Power signal stale · load released";
    const matched=match&&state.controlMode!=="route"?{ratio:match.ratio,active:match.active,learning:!match.windows,meter:state.devices.find(d=>d.id===state.sources.power)?.name??"Power meter"}:undefined;
    // A trainer that shifts by itself is sent the road and the gear (zwiftHub.ts), as Zwift drives it:
    // its own flywheel makes the load. Without power coming in (the keyboard, a stale signal) the road
    // it is sent is flat and still.
    const native=state.controlMode==="gears"?this.native:null;
    const nativeRoad:NativeRoad|null=native&&{grade:active&&!e.held?this.gearRoad:0,windMps:active?coachWind??gearWind:0,crr:e.crr,cwa:AIR_DENSITY*e.cdA*(1-e.draftReduction),gearRatio:gearRatio(gear,e.spread),riderKg:e.massKg-BIKE.bikeKg,bikeKg:BIKE.bikeKg};
    useSensors.setState({controlLive:{reason:nativeRoad?`${reason} · the trainer shifts`:reason,target:nativeRoad?nativeRoad.grade:target,appliedTarget:state.controlLive?.appliedTarget,unit:state.controlMode==="route"||nativeRoad?"%":"W",grade:e.grade,headwind:state.controlMode==="gears"?gearWind:headwind,ackAt:state.controlLive?.ackAt??null,coasting,requiredRpm,match:nativeRoad?undefined:matched,...(coachWind!==undefined?{coachWind}:{})}});
    if(native&&nativeRoad){
      // (It sends only what changed: a shift is the gear alone.)
      const epoch=this.controlEpoch;
      this.gearStep=false;this.controlling=true;this.forceWrite=false;this.lastWrite=now;
      native.update(nativeRoad).then(sent=>{if(sent&&epoch===this.controlEpoch){this.lastSentAt=now;useSensors.setState(s=>({controlLive:s.controlLive?{...s.controlLive,appliedTarget:nativeRoad.grade,ackAt:performance.now()}:null}));}},
        // A write that fails (the session dropped): smart gears go on by ERG targets.
        error=>{if(epoch===this.controlEpoch){deviceTrace(device.id,`Zwift gears failed (${(error as Error).message}) · smart gears by ERG`);this.native=null;this.forceWrite=true;}}).finally(()=>{this.controlling=false;});
      return;
    }
    const step=state.controlMode==="route"?.015:this.gearStep||state.controlMode==="gears"?Infinity:50;this.gearStep=false;
    const next=target===0?0:Math.max(this.lastTarget-step,Math.min(this.lastTarget+step,target));
    const nextWind=active?Math.max(this.lastWind-1.5,Math.min(this.lastWind+1.5,wind)):0;
    if(!this.forceWrite&&Math.abs(next-this.lastTarget)<(state.controlMode==="route"?.0005:1)&&Math.abs(nextWind-this.lastWind)<.1&&now-this.lastSentAt<2000)return;
    const epoch=this.controlEpoch;this.controlling=true;this.forceWrite=false;this.lastWrite=now;
    this.lastSentAt=now;
    // The wind resistance coefficient is frontal area × drag coefficient × air density (FE-C's
    // definition, which FTMS shares; Zwift sends 0.51): the trainer applies half of it × v². Sending
    // half of it gave every trainer half the air of the ride's own physics.
    // Watts targets are the power meter's when one is matched; the trainer is sent its own watts.
    const watts=match&&state.controlMode!=="route"?Math.round(match.trainerWatts(next)):next,toMeter=watts>0?next/watts:1;
    const operation=state.controlMode==="route"?device.control.setSimulation({grade:next,windMps:nextWind,rollingResistance:e.crr,windResistance:AIR_DENSITY*e.cdA*(1-e.draftReduction)}):device.control.setPower(watts,state.controlMode==="gears"?ceiling:undefined);
    operation.then(()=>{if(epoch===this.controlEpoch){this.lastTarget=next;this.lastWind=nextWind;const sent=device.control!.lastTarget;useSensors.setState(s=>({controlLive:s.controlLive?{...s.controlLive,appliedTarget:sent?.kind==="power"&&sent.watts!==undefined?sent.watts*toMeter:sent?.grade??next,ackAt:performance.now()}:null}));}},error=>{if(epoch===this.controlEpoch){this.stopControlTimer();useSensors.setState({resistance:"error",controlMode:"off",controlError:error.message,controlLive:null});
      // Unanswered twice (ftmsControl.ts): dropped and reconnected in the background, its control
      // back with it, rather than left on its last target until the rider finds Reconnect. Refused:
      // asked for again.
      if((error as {timeout?:boolean}).timeout)try{this.devices.get(device.id)?.gatt?.disconnect();}catch{/* already gone */}
      else this.retryControl(error);}}).finally(()=>{this.controlling=false;});
  }
  private retryControl(error:unknown){
    const r=this.controlRetry,now=Date.now(),e=error as {setup?:boolean;timeout?:boolean;message?:string};
    if(!useSensors.getState().rideActive||e.setup||e.timeout||e.message===OTHER_TAB||r.timer!==null)return;
    // A fresh refusal (none for two minutes, or control held 30 s since the last) has two minutes of
    // its own; one that keeps coming back (taken, then refused at once) backs off and stops.
    if(now-r.last>120_000||r.ok>r.last&&now-r.ok>=30_000){r.since=now;r.n=0;}
    r.last=now;if(now-r.since>=120_000)return;
    r.timer=setTimeout(()=>{r.timer=null;void this.resumeRideControl().catch(()=>{});},Math.min(15_000,1000*2**++r.n));
  }
  private controlBack(all=false){if(this.controlRetry.timer!==null)clearTimeout(this.controlRetry.timer);this.controlRetry.timer=null;this.controlRetry.ok=Date.now();if(all)this.controlRetry={timer:null,since:0,last:-Infinity,ok:-Infinity,n:0};}
  neutralize(){
    const state=useSensors.getState(),device=this.activeControlId?this.sensors.get(this.activeControlId):undefined;
    if(state.resistance!=="on"||!device?.control)return;
    // A trainer shifting by itself is given a flat, still road in the gear it is in.
    const native=state.controlMode==="gears"?this.native:null,e=this.environment;
    const op=native?native.update({grade:0,windMps:0,crr:e.crr,cwa:AIR_DENSITY*e.cdA,gearRatio:gearRatio(state.gear,GEAR_SPREADS[state.gearSteps]),riderKg:e.massKg-BIKE.bikeKg,bikeKg:BIKE.bikeKg}):state.controlMode==="route"?device.control.setGrade(0):device.control.setPower(0);
    op.then(()=>{this.lastTarget=0;this.forceWrite=true;}).catch(()=>{});
  }
}
export const bleManager=new BleManager();
onControllerAction((action,value)=>{
  const state=useSensors.getState();
  if(action==="shift-up")bleManager.shift(1);if(action==="shift-down")bleManager.shift(-1);
  if(action==="gear-set"&&Number.isFinite(value))bleManager.setGear(value!);
  if((state.controlMode==="erg"||state.controlPreference==="erg")&&(action==="increase-power"||action==="decrease-power")){const up=action==="increase-power";state.setControlTuning(state.hrTarget!==null?{hrTarget:state.hrTarget+(up?1:-1)}:{ergWatts:state.ergWatts+(up?5:-5)});}
});
