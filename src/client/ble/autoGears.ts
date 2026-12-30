import {freshMetric,SENSOR_FRESH_MS,type TimedMetric} from "../rideEffort";
import {GEAR_CEILING_W,GEAR_COUNT,WHEEL_CIRCUMFERENCE,gearRatio,virtualGearState,type GearEnvironment} from "./virtualGears";

/** The cadence auto gears ride at unless the rider sets another (rpm), and the band around it they
 *  leave alone (from 11 under to 13 over: 74-98 at 85). */
const TARGET_RPM=85,BAND_UNDER=11,BAND_OVER=13,MANUAL_HOLD_MS=10000;
/** A cadence learned from the rider's own shifting (rpm): from 60 to 120, to the nearest 5. Only a
 *  shift on the flat (|grade| under this) at the rider's usual effort teaches (a climb's grind taught
 *  65, a sprint 120, and the flats after rode at them), and only half the way there each time. */
export const LEARN_MIN_RPM=60,LEARN_MAX_RPM=120,LEARN_GRADE=.02;
export const learnedCadence=(rpm:number)=>Math.max(LEARN_MIN_RPM,Math.min(LEARN_MAX_RPM,Math.round(rpm/5)*5));
/** The rider's effort: their power smoothed over this long (s), what a change of road keeps. */
const EFFORT_S=6;
/** A change of grade this big since the last shift is shifted for at once, before the legs feel it. */
const GRADE_STEP=.012;
/** The effort a ride starts at, before the rider's own is known (W). */
const START_WATTS=150;
const clampGear=(gear:number)=>Math.max(1,Math.min(GEAR_COUNT,Math.round(gear)));
function gearForSpeed(speed:number,spread?:readonly number[],target=TARGET_RPM){
  const ratio=Math.max(.5,speed)*60/(target*WHEEL_CIRCUMFERENCE);
  let best=1;for(let g=1;g<=GEAR_COUNT;g++)if(Math.abs(Math.log(gearRatio(g,spread)/ratio))<Math.abs(Math.log(gearRatio(best,spread)/ratio)))best=g;
  return best;
}
/** The gear that loads the rider's effort at their cadence on this road, at the speed that effort
 *  rides (faster now, the legs turn free until the bike slows to it). Judged at the ride's speed,
 *  every gear the wheel outran cost 0 W and a soft-pedalled run-out took gear 1 (dead legs down to
 *  8 km/h at 85 rpm); only the gears that caught it, a wall (535 W for 30). None loading, the top gear. */
function gearForEffort(watts:number,grade:number,environment:GearEnvironment,target=TARGET_RPM){
  let best=GEAR_COUNT,miss=Infinity;const still={...environment,speedMps:undefined};
  for(let g=1;g<=GEAR_COUNT;g++){const state=virtualGearState(target,g,grade,still);if(state.coasting)continue;const off=Math.abs(state.watts-watts);if(off<miss){miss=off;best=g;}}
  return best;
}
/** `targetRpm`: the cadence to ride at (SRAM's "pedal speed setpoint"; 85 when not given). */
interface AutoGearInput {gear:number;cadence?:TimedMetric;power?:TimedMetric;grade:number;environment:GearEnvironment;now:number;targetRpm?:number;
  /** A manual shift may teach the cadence (false in a workout: its blocks are no rider's habit). */
  learn?:boolean}

/** Cadence and the road, not an ERG power target: the rider still chooses their effort.
 *  A change of grade shifts at once, as many gears as it takes, to the gear that keeps the rider's
 *  effort at a normal cadence (as a rider shifts going into a climb, not halfway up it); cadence out
 *  of its band then trims it a gear at a time. Only fresh, sustained cadence counts; wheel speed only
 *  picks the first gear and catches the wheel on a descent. */
export class AutoGears {
  private initialized=false;
  private heldUntil=-Infinity;
  private lastShift=-Infinity;
  private lastSample=-Infinity;
  private direction=0;
  private since=0;
  private effort=0;
  private effortAt=-Infinity;
  private pedallingSince=-Infinity;
  private shiftGrade=0;
  // After a shift by hand: the cadence and power the rider rides at (means, over the samples from
  // `heldFrom` to `heldLast`), whether the road stayed flat, the effort before it, and what it taught.
  private heldRpm=0;
  private heldPower=0;
  private heldSamples=0;
  private heldFrom=0;
  private heldLast=0;
  private heldFlat=true;
  /** Shifted and ridden outside a workout throughout (a workout's seconds teach nothing). */
  private heldOwn=true;
  private shiftEffort=0;
  private learned:number|null=null;
  reset(){this.initialized=false;this.heldUntil=-Infinity;this.lastShift=-Infinity;this.lastSample=-Infinity;this.direction=0;this.effortAt=-Infinity;this.pedallingSince=-Infinity;this.heldSamples=0;}
  manualShift(now:number,learn=true){this.initialized=true;this.heldUntil=now+MANUAL_HOLD_MS;this.direction=0;this.heldSamples=0;this.heldFlat=true;this.heldOwn=learn;this.shiftEffort=this.effortAt===-Infinity?0:this.effort;}
  holding(now:number){return now<this.heldUntil;}
  /** The cadence the rider settled at after shifting by hand, once (null: none new). Auto gears ride
   *  it from then on: shifted down to spin 100, they were shifted back to 85 ten seconds later, again
   *  and again (Shimano's Q'Auto learns a rider's cadence from their own shifts so). */
  takeLearned():number|null{const learned=this.learned;this.learned=null;return learned;}
  update({gear,cadence,power,grade,environment,now,targetRpm=TARGET_RPM,learn=true}:AutoGearInput):number{
    // A manual hold just over: ridden on the flat at the rider's usual effort, its cadence moves theirs
    // half the way to it (two readings over 3 s or more: a slow sensor's too).
    if(this.heldSamples>0&&!this.holding(now)){
      const usual=this.shiftEffort>0&&this.heldPower>=this.shiftEffort*.6&&this.heldPower<=this.shiftEffort*1.5;
      if(learn&&this.heldOwn&&this.heldSamples>=2&&this.heldLast-this.heldFrom>=3000&&this.heldFlat&&usual)this.learned=learnedCadence(targetRpm+(this.heldRpm-targetRpm)/2);
      this.heldSamples=0;
    }
    if(this.learned!==null)targetRpm=this.learned;
    const low=targetRpm-BAND_UNDER,high=targetRpm+BAND_OVER;
    if(!freshMetric(cadence,now)||!freshMetric(power,now)||cadence!.value<15||cadence!.value<35&&power!.value<50){this.direction=0;this.lastSample=-Infinity;this.pedallingSince=-Infinity;return gear;}
    // The effort, from every fresh pedalling sample.
    const dt=Math.max(0,Math.min(2,(now-this.effortAt)/1000));
    this.effort=this.effortAt===-Infinity?power!.value:this.effort+(power!.value-this.effort)*(1-Math.exp(-dt/EFFORT_S));
    this.effortAt=now;
    if(this.pedallingSince===-Infinity)this.pedallingSince=now;
    if(this.holding(now)){
      // From 3 s after the shift: the cadence the new gear rides at, not the moments just after it.
      if(cadence!.ts!==this.lastSample&&now>=this.heldUntil-MANUAL_HOLD_MS+3000){
        const n=++this.heldSamples;
        if(n===1){this.heldRpm=cadence!.value;this.heldPower=power!.value;this.heldFrom=now;}
        else{this.heldRpm+=(cadence!.value-this.heldRpm)/n;this.heldPower+=(power!.value-this.heldPower)/n;}
        this.heldLast=now;this.heldFlat&&=Math.abs(grade)<LEARN_GRADE;this.heldOwn&&=learn;
      }
      this.direction=0;this.lastSample=cadence!.ts;this.shiftGrade=grade;return gear;
    }
    // Do not turn one notification into several seconds of evidence, or carry
    // a pending shift across stopped pedalling / a notification gap.
    if(cadence!.ts===this.lastSample)return gear;
    if(cadence!.ts<this.lastSample||cadence!.ts-this.lastSample>SENSOR_FRESH_MS)this.direction=0;
    this.lastSample=cadence!.ts;
    const rpm=cadence!.value;
    if(!this.initialized){
      this.initialized=true;this.lastShift=now;this.shiftGrade=grade;
      // A previously saved climbing gear must not strand a new ride in spin-out: rolling, the gear for
      // the speed; from a stop, the gear for an easy effort on this road.
      return (environment.speedMps??0)>3?gearForSpeed(environment.speedMps!,environment.spread,targetRpm):gearForEffort(START_WATTS,grade,environment,targetRpm);
    }
    const load=virtualGearState(rpm,gear,grade,environment),top=virtualGearState(rpm,GEAR_COUNT,grade,environment);
    // Spun out on a descent: the gear can't catch the wheel (virtualGearState engages from 4 rpm under it).
    // (By 6 rpm, past a sensor's noise: by 2, a 110 rpm rider in a middle gear on a −3 % road was shifted
    // up and back five times in 3 minutes.)
    const overrun=grade<0&&rpm>=60&&load.requiredRpm>rpm+6&&!top.coasting;
    // Into a climb, out of one, over a crest: where the effort belongs on the new grade, at once,
    // once the effort is known (a few seconds of pedalling). Over a crest that is a big gear engaged
    // at the crest's speed (the descent's legs are the climb's): left in the climb's gear the pedals
    // went dead, spun past 110 rpm, and two gears landed at once with a hit.
    // (On a descent only a gear that can carry the effort: steep enough, none can, and the wheel
    // decides, as it catches up or not.)
    const effortGear=now-this.pedallingSince>=4000?gearForEffort(this.effort,grade,environment,targetRpm):gear;
    const ideal=grade>=-.01||virtualGearState(targetRpm,effortGear,grade,environment).watts>=this.effort*.5?effortGear:gear;
    if(Math.abs(grade-this.shiftGrade)>=GRADE_STEP&&Math.abs(ideal-gear)>=2&&now-this.lastShift>=1000){
      this.lastShift=now;this.direction=0;this.shiftGrade=grade;
      return ideal;
    }
    const direction=(rpm>high&&!top.coasting||overrun)?1:rpm<low&&!load.coasting?-1:0;
    if(!direction||gear===(direction>0?GEAR_COUNT:1)){this.direction=0;return gear;}
    if(direction!==this.direction){this.direction=direction;this.since=now;}
    // (Far over the band, not over 110: a 110 rpm target's every upshift went two gears at once.)
    const urgent=rpm>Math.max(110,high+10)||rpm<60||overrun;
    if(now-this.since<(urgent?800:1500)||now-this.lastShift<(urgent?1000:1500))return gear;
    // Far off the cadence: towards the effort's gear, up to three at once; otherwise one.
    const steps=urgent?Math.max(direction>0?2:1,Math.sign(ideal-gear)===direction?Math.min(3,Math.abs(ideal-gear)):1):1,next=clampGear(gear+direction*steps);
    // At the watt ceiling, shifting up cannot add usable resistance.
    if(direction>0&&!overrun&&load.watts>=(environment.ceiling??GEAR_CEILING_W)){this.direction=0;return gear;}
    // Stop at the gear needed to catch the wheel, rather than overshooting it.
    const shifted=overrun?Math.min(next,Math.max(gear+1,gearForSpeed(Math.max(0,environment.speedMps??0),environment.spread,targetRpm))):next;
    this.lastShift=now;this.direction=0;this.shiftGrade=grade;
    return shifted;
  }
}
