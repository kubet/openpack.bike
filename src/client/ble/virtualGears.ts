import {roadLoadForce,AIR_DENSITY,DRAFT_MAX_SHARE,DRIVETRAIN_EFFICIENCY} from "@shared/ridePhysics";
export const GEAR_COUNT=24,WHEEL_CIRCUMFERENCE=2.105;
/** Zwift's 24 virtual gears, the ratios its trainer protocol sends (qdomyos-zwift's
 *  gearsZwiftRatio, Makinolo's protocol notes): the gearing riders of virtual shifting know, from a
 *  0.75 (an average rider turns a steep climb at a normal cadence) to a 5.49 (past a 53×11). */
const ZWIFT_GEARS=[.75,.87,.99,1.11,1.23,1.38,1.53,1.68,1.86,2.04,2.22,2.40,2.61,2.82,3.03,3.24,3.49,3.74,3.99,4.24,4.54,4.84,5.14,5.49] as const;
/** Evenly spaced gears from `low` to `high` (each the same step up from the last). */
const even=(low:number,high:number)=>Array.from({length:24},(_,i)=>low*Math.pow(high/low,i/23));
/** How far apart the gears are. Standard is Zwift's; close steps (about 6 %, 1.0–3.9) suit riders
 *  who want fine control; wide ones (about 10 %, 0.65–6.0) a bigger range. */
export const GEAR_SPREADS={close:even(1,3.9),standard:[...ZWIFT_GEARS],wide:even(.65,6)} as const;
export type GearSteps=keyof typeof GEAR_SPREADS;
export function gearRatio(gear:number,spread:readonly number[]=GEAR_SPREADS.standard):number{return spread[Math.max(1,Math.min(GEAR_COUNT,Math.round(gear)))-1];}
export interface GearEnvironment {massKg?:number;cdA?:number;headwindMps?:number;speedMps?:number;draftReduction?:number;
  /** The surface's rolling resistance (tarmac's by default). */
  crr?:number;
  /** The gears (a GEAR_SPREADS table; standard by default). */
  spread?:readonly number[];
  /** The most the trainer is asked (W): its own ceiling (GEAR_CEILING_W when not known). */
  ceiling?:number}
/** The ceiling when the trainer's isn't known (W), and the steepest road there is (a route's road
 *  is made no steeper: roadProfileFit.ts ROAD_MAX_GRADE). */
export const GEAR_CEILING_W=600,GEAR_MAX_GRADE=.2;
/** The wheel outruns the legs by this much before the freehub lets go: the ride's speed and the
 *  crank's cadence are independent signals, a few per cent apart in steady riding. */
const FREEHUB_SLACK=1.15;
export function requiredCadence(speedMps:number,gear:number,spread?:readonly number[]){return Math.max(0,speedMps)*60/(gearRatio(gear,spread)*WHEEL_CIRCUMFERENCE);}
export function virtualGearState(cadence:number,gear:number,grade:number,environment:GearEnvironment={}){
  const requiredRpm=requiredCadence(environment.speedMps??0,gear,environment.spread);
  if(!Number.isFinite(cadence)||cadence<15)return {watts:0,coasting:true,requiredRpm};
  const rpm=Math.min(220,cadence),speed=rpm/60*gearRatio(gear,environment.spread)*WHEEL_CIRCUMFERENCE;
  const slope=Math.max(-GEAR_MAX_GRADE,Math.min(GEAR_MAX_GRADE,Number.isFinite(grade)?grade:0));
  const cdA=(environment.cdA??.32)*(1-Math.max(0,Math.min(DRAFT_MAX_SHARE,environment.draftReduction??0)));
  const force=roadLoadForce(speed,slope,environment.massKg??85,cdA,environment.headwindMps??0,0,environment.crr);
  // The road's force through the gear: the same at the pedals however slowly they turn, as on a
  // real climb (easing it at low cadence made a hard climb let go, then bite again as the legs
  // spun up). Only the first turns from a standstill (under 20 rpm) build into it.
  const full=Math.max(0,Math.min(environment.ceiling??GEAR_CEILING_W,force*speed/DRIVETRAIN_EFFICIENCY))*Math.min(1,(rpm/20)**2);
  // The freehub: legs slower than the wheel turn freely. Gating on the crossover of the two signals
  // made load → watts → speed → unload, so the legs may trail the wheel by FREEHUB_SLACK, and a
  // climb (2 % and more) stays engaged. Past that it lets go over 4 rpm: a run-out onto the flat
  // after a descent turns freely (it was a wall), and on a descent the legs trailing the wheel feel
  // the road's load at their own speed, small there (it swung between nothing and the wheel's).
  const engagement=slope>=.02?1:Math.max(0,Math.min(1,(rpm*FREEHUB_SLACK-requiredRpm+4)/4));
  const watts=full*engagement;
  return {watts,coasting:watts<1,requiredRpm};
}
export function virtualGearPower(cadence:number,gear:number,grade:number,environment:GearEnvironment={}){return virtualGearState(cadence,gear,grade,environment).watts;}
/** The coach's wind (Work me out): the headwind (m/s, negative a tailwind) that makes this gear at
 *  `cadence` cost `watts` on this road. The rider at their own cadence then rides the coach's
 *  effort, and spinning faster still costs more, as on a road; within a gale either way. */
export function coachHeadwind(watts:number,cadence:number,gear:number,grade:number,environment:GearEnvironment={}):number{
  const speed=Math.max(.5,cadence/60*gearRatio(gear,environment.spread)*WHEEL_CIRCUMFERENCE),slope=Math.max(-GEAR_MAX_GRADE,Math.min(GEAR_MAX_GRADE,Number.isFinite(grade)?grade:0));
  const mass=environment.massKg??85,cdA=(environment.cdA??.32)*(1-Math.max(0,Math.min(DRAFT_MAX_SHARE,environment.draftReduction??0)));
  // The force the watts make at this speed, less gravity and rolling: what the air must take.
  const air=Math.max(0,Math.min(600,watts))*DRIVETRAIN_EFFICIENCY/speed-roadLoadForce(speed,slope,mass,0,0,0,environment.crr),k=.5*AIR_DENSITY*cdA;
  const airspeed=air>=0?Math.sqrt(air/k):-Math.sqrt(-air/k);
  return Math.max(-COACH_WIND_MAX,Math.min(COACH_WIND_MAX,airspeed-speed));
}
/** The strongest wind the coach blows (m/s, 90 km/h). */
export const COACH_WIND_MAX=25;

/** The rider's real gear on the trainer, learned from the trainer's wheel speed against their
 *  cadence (ratio = speed × 60 ÷ (cadence × rollout)) while they pedal steadily. Once it holds
 *  steady (within 4 % over the last 10 s of samples), the trainer's flywheel speed stands in for the
 *  legs: smooth and quick, with no gaps between crank events, as a trainer's own virtual gearbox
 *  works (FortiusANT, the trainers that shift natively). A trainer whose speed doesn't follow the
 *  legs (one that computes it from power) never steadies, and cadence goes on standing in. */
export class RealGear {
  private samples:{at:number;ratio:number}[]=[];
  ratio:number|null=null;
  /** `now` in ms; `speedMps` the trainer's wheel speed; `cadence` rpm. */
  sample(now:number,speedMps:number|undefined,cadence:number|undefined){
    this.samples=this.samples.filter(s=>now-s.at<=10000);
    if(speedMps===undefined||cadence===undefined||!(speedMps>2)||!(cadence>=50&&cadence<=130))return;
    this.samples.push({at:now,ratio:speedMps*60/(cadence*WHEEL_CIRCUMFERENCE)});
    if(this.samples.length<8){return;}
    const values=this.samples.map(s=>s.ratio),mean=values.reduce((a,b)=>a+b,0)/values.length,spread=Math.max(...values)/Math.min(...values)-1;
    if(spread<=.04)this.ratio=mean;
    // A real shift on the bike (a jump that then holds) is learned the same way; a speed that
    // wanders against the legs unlearns it.
    else if(this.ratio!==null&&values.slice(-8).every(v=>Math.abs(v/this.ratio!-1)>.08))this.ratio=null;
  }
  /** The legs' cadence as the flywheel turns it now, once the real gear is known. */
  legs(speedMps:number|undefined):number|undefined{return this.ratio!==null&&speedMps!==undefined?speedMps*60/(this.ratio*WHEEL_CIRCUMFERENCE):undefined;}
}
