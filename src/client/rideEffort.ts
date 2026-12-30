import { KEYBOARD_THRESHOLD_W } from "@shared/bikes";
export interface TimedMetric {value:number;ts:number}
export interface EffortInput {
  mode:"keyboard"|"trainer";pedal:number;override:number|null;now:number;
  /** Keyboard power including any attack (from keyboardAttack); defaults to pedal × the keyboard rider's threshold. */
  keyboardPower?:number;
  power?:TimedMetric;cadence?:TimedMetric;cadenceConnected?:boolean;
}
export interface RideEffort {powerW:number;/** A trainer's reading as the sensor gave it, faded over a gap as powerW is but not capped at the
 *  physics' 2500 W (the room's honest-numbers check judges it); absent without a reading. */reportedW?:number;cadenceRpm?:number;source:"keyboard"|"trainer";signal:"live"|"waiting"|"stale"}
/** The most watts the room takes as a reading (game/room.go reportedMaxW). */
const REPORTED_MAX_W=20000;
export const SENSOR_FRESH_MS=3500;
/** Measured power when readings stop: held POWER_HOLD_MS (trainers report every 0.25-1 s), then it
 *  fades to nothing by POWER_GONE_MS. Holding the last watts through a gap (Zwift's "sticky watts")
 *  let riders burst and stop pedalling at full power. */
export const POWER_HOLD_MS=1500,POWER_GONE_MS=3000;
export function powerAfterGap(watts:number,age:number):number {
  return age<=POWER_HOLD_MS?watts:watts*Math.max(0,1-(age-POWER_HOLD_MS)/(POWER_GONE_MS-POWER_HOLD_MS));
}
export function freshMetric(metric:TimedMetric|undefined,now:number,maxAge=SENSOR_FRESH_MS):boolean {
  return !!metric&&Number.isFinite(metric.value)&&Number.isFinite(metric.ts)&&now>=metric.ts&&now-metric.ts<=maxAge;
}
/** One effective effort drives prediction, animation and the outgoing server input. */
export function resolveRideEffort(input:EffortInput):RideEffort {
  if(input.mode==="trainer"){
    const live=freshMetric(input.power,input.now,POWER_GONE_MS);
    const cadence=freshMetric(input.cadence,input.now)?Math.max(0,Math.min(220,input.cadence!.value))
      :input.cadenceConnected&&input.cadence?0:undefined;
    const reading=live?Math.max(0,Math.min(REPORTED_MAX_W,input.power!.value)):0,age=live?input.now-input.power!.ts:0;
    return {source:"trainer",signal:live?"live":input.power?"stale":"waiting",powerW:live?powerAfterGap(Math.min(2500,reading),age):0,
      ...(live?{reportedW:powerAfterGap(reading,age)}:{}),cadenceRpm:cadence??(live?undefined:0)};
  }
  const pedal=Number.isFinite(input.pedal)?Math.max(0,Math.min(1,input.pedal)):0;
  const steady=input.keyboardPower!==undefined&&Number.isFinite(input.keyboardPower)?input.keyboardPower:pedal*KEYBOARD_THRESHOLD_W;
  const power=input.override!=null&&Number.isFinite(input.override)&&input.override>0?Math.min(2000,input.override):steady;
  return {source:"keyboard",signal:"live",powerW:Math.max(0,power)};
}

/** What the room is told of a trainer ride: the reading while there is one, as the sensor gave it
 *  (capped here at the physics' 2500 W, a 4000 W glitch passed as real push and the room's spike
 *  check never saw it), and none with the signal gone (sent as a measured 0 W, it kept the rider in
 *  a race at the gun, their segment time on a board and a route badge's metres). Held (paused): 0 W. */
export function trainerMessage(effort:RideEffort,estimated:boolean,held:boolean):{power?:number;cadence?:number;est?:1}|undefined {
  if(effort.source!=="trainer")return undefined;
  return {...(effort.reportedW!==undefined?{power:held?0:effort.reportedW}:{}),...(effort.cadenceRpm!==undefined?{cadence:effort.cadenceRpm}:{}),...(estimated?{est:1 as const}:{})};
}
