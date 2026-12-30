/** Shared mean-wind and road-load model. SI units throughout.
 * Force equations and gearing references: RESISTANCE_MODEL.md. */
/** ROLLING_RESISTANCE: good road tyres on tarmac, 0.004 (Zwift's pavement value; FortiusANT's and the
 *  FE-C default too). */
export const GRAVITY=9.80665,AIR_DENSITY=1.225,ROLLING_RESISTANCE=.004,FRONTAL_AREA=.45,DRIVETRAIN_EFFICIENCY=.97;
/** The most of the air resistance drafting takes off (the rooms' draft: a line of wheels ahead,
 *  50%, and someone on the rider's own wheel, 2% more). */
export const DRAFT_MAX_SHARE=.52;
/** One wheel ahead (the research is in src/server/room.ts): gaps are wheel to wheel, the route gap
 *  less a bike length; the draft is full to half a metre and gone 6 m back. */
export const DRAFT_BIKE_LEN_M=1.7,DRAFT_FULL_M=.5,DRAFT_END_M=6,DRAFT_ONE=.38;
/** The share of the air one wheel ahead takes off at this wheel gap (m). */
export function draftOneWheel(wheelGapM:number):number{
  if(!(wheelGapM>=0)||wheelGapM>DRAFT_END_M)return 0;
  return wheelGapM<=DRAFT_FULL_M?DRAFT_ONE:DRAFT_ONE*(DRAFT_END_M-wheelGapM)/(DRAFT_END_M-DRAFT_FULL_M);
}
export interface RideWind {direction:number;speed:number;gust:number}
export function windForWeather(weather:string):RideWind{
  switch(weather){
    case "wind":case "windy":return {direction:Math.PI*.7,speed:12,gust:.6};
    case "rain":case "rainy":return {direction:Math.PI*.3,speed:8,gust:.4};
    case "overcast":return {direction:Math.PI*.5,speed:4,gust:.2};
    case "snow":case "snowy":return {direction:Math.PI*.6,speed:6,gust:.3};
    default:return {direction:Math.PI*.25,speed:2,gust:.1};
  }
}
/** Wind direction is flow-to in world X/Z. Positive result is a headwind. */
export function headwindForHeading(wind:RideWind,x:number,z:number):number{
  const length=Math.hypot(x,z);return length>1e-8?-wind.speed*(Math.cos(wind.direction)*x+Math.sin(wind.direction)*z)/length:0;
}
export function aerodynamicForce(speedMps:number,headwindMps:number,cdA:number):number{
  const airspeed=speedMps+headwindMps;
  return .5*AIR_DENSITY*cdA*airspeed*Math.abs(airspeed);
}
/** Rolling resistance by surface, road tyres (Zwift Insider's measured values): tarmac, paving
 *  (brick, setts, slabs), gravel and dirt tracks. */
export const CRR_PAVING=.0055,CRR_GRAVEL=.012;
/** `crr`: the surface's rolling resistance (tarmac's by default). */
/** The height gained over `along` metres of road at `grade` (rise over run): the road's own length
 *  is the slope's, so the rise is its sine's share (grade × along overcounted a 10 % climb by half a
 *  per cent, a 20 % one by 2 %: 684 m for a route of 679). */
export const rise = (grade: number, along: number) => along * grade / Math.hypot(1, grade);

export function roadLoadForce(speedMps:number,grade:number,massKg:number,cdA:number,headwindMps=0,draftWatts=0,crr=ROLLING_RESISTANCE):number{
  const normal=1/Math.sqrt(1+grade*grade),aero=aerodynamicForce(speedMps,headwindMps,cdA);
  const drag=aero>0?Math.max(0,aero-Math.max(0,draftWatts)/Math.max(.5,speedMps)):aero;
  return massKg*GRAVITY*normal*(grade+crr)+drag;
}
/** Seconds a rider takes to match the speed it wants (a wheel's, closing or opening a gap). */
/** Kept together, the group's pull forward (`towN`) helps the back of it along: a rider is on their
 *  own legs while they push half what the road takes or as hard as the group pulls, not while the
 *  group carries them (a dropped-out 0 W). Their metres count as measured then (route badges; room.go
 *  measuredM). (Half the road alone: into every climb the speed carried pays the rest; the pull
 *  alone: a rider pulled back up to speed after a pause.) */
export function onOwnLegs(towN:number,driveN:number,resistanceN:number):boolean{
  return towN<=0||driveN>=Math.min(towN,.5*resistanceN);
}
/** The trainer's side of keep together: while the group pulls the rider forward (`towN` > 0) the
 *  ride's speed is the group's, not the legs': the gears' freehub doesn't read it. (Not onOwnLegs:
 *  on smart gears the legs' push is the load the trainer was just sent, and the two fed each other:
 *  a 76 W load, own legs, the freehub let go at the group's speed, 0 W, towed, 76 W again.) */
export function towedAlong(towN:number):boolean{
  return towN>0;
}
export const HOLD_S=1.5;
/** The power (W) that takes a rider from `speedMps` to `wantMps` in HOLD_S on this road: the rooms'
 *  integration (drive = power × efficiency ÷ speed) inverted. */
export function holdPower(speedMps:number,wantMps:number,grade:number,massKg:number,cdA:number,headwindMps:number,draftWatts:number,crr=ROLLING_RESISTANCE):number{
  return Math.max(0,(roadLoadForce(speedMps,grade,massKg,cdA,headwindMps,draftWatts,crr)+massKg*(wantMps-speedMps)/HOLD_S)*Math.max(speedMps,.5)/DRIVETRAIN_EFFICIENCY);
}
/** The wheel gap (m) a keyboard rider sits at on a wheel. */
export const SIT_GAP_M=.6;
/** Sitting in: the speed a keyboard rider closing on a wheel `gapM` ahead along the road (riding at
 *  `wheelMps`) holds, settling SIT_GAP_M behind it instead of riding into it. */
export function sitInSpeed(gapM:number,wheelMps:number):number{
  return wheelMps+Math.max(-1,Math.min(1.2,.35*(gapM-DRAFT_BIKE_LEN_M-SIT_GAP_M)));
}
