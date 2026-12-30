// Estimated power for a basic trainer (no power meter, no smart control): the wheel's speed from a
// Bluetooth speed sensor, through the trainer's published speed-to-power curve. What Zwift calls
// zPower and TrainerRoad VirtualPower. An estimate, and marked so: the HUD, the ride summary and
// race results say it wasn't measured. It holds when the trainer is set up the same way each ride
// (tyre pressure, the roller's pressure on the tyre, warmed up).
import {create} from "zustand";
import {TRAINER_CURVES} from "./trainerCurves";

export {TRAINER_CURVES};
/** Tyre circumferences (mm), Garmin's wheel chart; 700×25C is the common road tyre. */
export const TYRES=[
  {label:"700×23C",mm:2096},{label:"700×25C",mm:2105},{label:"700×28C",mm:2136},{label:"700×30C",mm:2146},{label:"700×32C",mm:2155},
  {label:"700×35C",mm:2168},{label:"700×38C",mm:2180},{label:"700×40C",mm:2200},{label:"650×23C",mm:1944},{label:"26×1.95",mm:2050},
  {label:"26×2.10",mm:2068},{label:"29×2.1",mm:2288},{label:"29×2.2",mm:2298},
] as const;
/** Estimates stop here (Zwift's cap for supported trainers): past it a wheel slipping is likelier than a sprint. */
const MAX_WATTS=1200;

const KEY="op:basicTrainer";
interface BasicTrainer {trainer:string|null;tyreMm:number;set(value:Partial<{trainer:string|null;tyreMm:number}>):void}
function saved(){
  try{const v=JSON.parse(localStorage.getItem(KEY)??"{}");
    return {trainer:TRAINER_CURVES.some(t=>t.id===v.trainer)?v.trainer as string:null,tyreMm:Number.isFinite(v.tyreMm)&&v.tyreMm>=1500&&v.tyreMm<=2500?v.tyreMm as number:2105};
  }catch{return {trainer:null,tyreMm:2105};}
}
export const useBasicTrainer=create<BasicTrainer>(set=>({...saved(),
  set:value=>set(s=>{const next={trainer:value.trainer!==undefined?value.trainer:s.trainer,tyreMm:value.tyreMm??s.tyreMm};try{localStorage.setItem(KEY,JSON.stringify(next));}catch{}return next;}),
}));

/** The chosen trainer's curve and the tyre's circumference (m), or null when none is chosen. */
export function basicTrainer():{watts(mps:number):number;wheelM:number}|null{
  const s=useBasicTrainer.getState(),curve=TRAINER_CURVES.find(t=>t.id===s.trainer);
  // Below 1 m/s the wheel is stopping: 0 W (some fits have a constant term).
  return curve?{watts:mps=>mps<1?0:Math.max(0,Math.min(MAX_WATTS,curve.watts(mps))),wheelM:s.tyreMm/1000}:null;
}
