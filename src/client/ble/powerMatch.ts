// Power match: a power meter (pedals, cranks) is the ride's power while a different trainer holds
// the load in watts (ERG, smart gears). The two rarely agree: the trainer measures after the
// drivetrain, a few percent lower, and either can be off its calibration. Learn their ratio from
// both readings and send the trainer target × ratio, so the watts the rider trains by are the
// power meter's. Learned slowly on purpose: the trainer's own ERG loop is fast, and chasing each
// second's difference swings power over and under the target (what riders report of fast matching).
// The ratio does not depend on the target sent (both devices measure the same effort), so learning
// it is not a feedback loop and cannot oscillate.

/** Readings pair up over windows this long; a ratio of sums, so a device's smoothing lag washes out. */
export const MATCH_WINDOW_MS=10_000;
/** Below this either device is coasting or freewheeling: no sample. */
const MIN_WATTS=50;
/** A window counts with this many pairs (of about 20 at two a second). */
const MIN_SAMPLES=12;
/** A window's ratio outside this is a dropout or a sprint across a lag, not calibration: dropped. */
const SANE=[.7,1.4] as const;
/** A learned ratio outside this is a fault (a one-sided meter, the wrong crank length): not applied. */
export const MATCH_LIMITS=[.8,1.25] as const;
/** A pair counts once the meter has held steady this long (within STEADY_SPREAD): after a change of
 *  effort a trainer's smoothing lags a second or two, and those seconds skew the ratio (2% at a
 *  150→300 W step with a 2 s lag). Settled, both read the same effort again. */
const STEADY_MS=3000,STEADY_SPREAD=1.2;
/** The first windows average; after that each moves the ratio a fifth of the way (about 50 s). */
const MIN_GAIN=.2;

const KEY="op:powerMatch";
type Saved=Record<string,{ratio:number;windows:number}>;
function load():Saved{try{const v=JSON.parse(localStorage.getItem(KEY)??"{}");return v&&typeof v==="object"?v:{};}catch{return {};}}

export class PowerMatch {
  private meter=0;private trainer=0;private samples=0;private started=-Infinity;
  /** The meter's recent readings, to know it has settled. */
  private recent:{t:number;w:number}[]=[];
  constructor(readonly key:string,public ratio=1,public windows=0){}
  /** The pair's saved match, or a fresh one. */
  static for(meterId:string,trainerId:string){
    const key=`${meterId}|${trainerId}`,saved=load()[key];
    return saved&&saved.ratio>=SANE[0]&&saved.ratio<=SANE[1]?new PowerMatch(key,saved.ratio,Math.min(5,saved.windows|0)):new PowerMatch(key);
  }
  /** One pair of fresh readings; true when a window closed and moved the ratio. */
  sample(meterWatts:number,trainerWatts:number,now:number):boolean{
    let moved=false;
    if(now-this.started>=MATCH_WINDOW_MS){moved=this.close();this.started=now;this.meter=this.trainer=this.samples=0;}
    this.recent.push({t:now,w:meterWatts});while(this.recent.length&&now-this.recent[0].t>STEADY_MS)this.recent.shift();
    const lo=Math.min(...this.recent.map(r=>r.w)),hi=Math.max(...this.recent.map(r=>r.w)),settled=now-this.recent[0].t>=STEADY_MS-600&&hi<=lo*STEADY_SPREAD;
    if(settled&&meterWatts>=MIN_WATTS&&trainerWatts>=MIN_WATTS){this.meter+=meterWatts;this.trainer+=trainerWatts;this.samples++;}
    return moved;
  }
  private close(){
    if(this.samples<MIN_SAMPLES)return false;
    const window=this.trainer/this.meter;if(!(window>=SANE[0]&&window<=SANE[1]))return false;
    this.windows++;this.ratio+=(window-this.ratio)*Math.max(MIN_GAIN,1/this.windows);
    try{const saved=load();saved[this.key]={ratio:+this.ratio.toFixed(4),windows:this.windows};localStorage.setItem(KEY,JSON.stringify(saved));}catch{}
    return true;
  }
  /** Learned and believable: the ratio to send by. */
  get active(){return this.windows>0&&this.ratio>=MATCH_LIMITS[0]&&this.ratio<=MATCH_LIMITS[1];}
  /** The trainer's watts for a target in the power meter's watts. */
  trainerWatts(watts:number){return this.active?watts*this.ratio:watts;}
}
