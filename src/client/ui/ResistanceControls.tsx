import {bleManager} from "../ble/manager";
import {useSensors,type ControlPreference} from "../ble/state";
import type {GearSteps} from "../ble/virtualGears";
import {fmtSpeed,useUnits} from "../units";
import {HR_TARGET_MAX,HR_TARGET_MIN} from "../ble/heartRateHold";

export function ResistanceControls(){
  const units=useUnits(s=>s.units);
  const state=useSensors(),device=state.devices.find(d=>d.id===state.sources.control),live=state.controlLive;
  const preference=state.controlPreference,mode=state.controlMode,busy=state.resistance==="enabling";
  const target=live?.appliedTarget??live?.target;
  const value=target===undefined?"—":live?.unit==="%"?`${(target*100).toFixed(1)}%`:`${Math.round(target)} W`;
  return <section className="resistance-panel" aria-label="Ride resistance">
    <div className="resistance-status" data-control-state={state.resistance}><i/><span>{busy?"Requesting trainer control…":state.resistance==="on"?"Control active":state.resistance==="error"?"Control needs attention":device&&preference==="auto"?"Ready · starts with your ride":"Resistance off"}</span>{state.resistance==="on"&&<><strong>{value}</strong><button type="button" className="setup-text-button" aria-label="Release trainer load" onClick={()=>bleManager.configureControl("off",false).catch(()=>{})}>Release load</button></>}</div>
    <label className="control-field">Ride feel<select aria-label="Resistance mode" disabled={!device} value={preference} onChange={e=>bleManager.configureControl(e.target.value as ControlPreference).catch(()=>{})}>
      <option value="auto">Automatic · auto-shifting</option><option value="gears" disabled={!device?.capabilities.erg}>Smart gears · manual shifting</option><option value="route" disabled={!device?.capabilities.simulation}>Follow route · trainer simulation</option><option value="erg" disabled={!device?.capabilities.erg}>ERG · fixed target watts</option><option value="off">Off · sensors only</option>
    </select></label>
    <p className="control-explanation">{preference==="auto"?`Shifts for you, keeping you at ${state.autoCadence} rpm with a cadence sensor and an ERG-capable trainer: into a climb at once, as many gears as it takes. Shift by hand and it rides the cadence you settle at. Falls back to route simulation, or fixed ERG if simulation is unavailable.`:preference==="gears"?"You choose the gear with + / −. Cadence, grade and wind determine the load. Descents and spinning out unload the pedals.":preference==="route"?"The trainer follows route grade and wind. Use your physical gears, or choose Smart gears for the handlebar buttons.":preference==="erg"?state.hrTarget!==null?"Holds the watts that keep your heart at its target. + / − moves the target by a beat. Grade and wind do not change it.":"Holds your target power while pedalling. + / − adjusts it by 5 W. Grade and wind do not change an ERG target.":"Power and cadence are still measured. Trainer load control is off."}</p>
    {preference==="erg"&&state.hrTarget===null&&<label className="control-field">Target power <output>{state.ergWatts} W</output><input aria-label="ERG target power" type="range" min={0} max={Math.min(600,device?.powerRange?.max??600)} step={5} value={state.ergWatts} onChange={e=>state.setControlTuning({ergWatts:Number(e.target.value)})}/></label>}
    {preference==="erg"&&<HeartRateTarget/>}
    {/* A simulation's (Follow route): virtual gears ride the real road, its climbs and wind (easier gears make a climb easier, as on a bike). */}
    {(preference==="route"||state.controlMode==="route")&&<div className="control-tuning"><label className="control-field">Hill feel <output>{Math.round(state.difficulty*100)}%</output><input aria-label="Hill feel" type="range" min={0} max={1} step={.05} value={state.difficulty} onChange={e=>state.setControlTuning({difficulty:Number(e.target.value)})}/></label><label className="control-check"><input type="checkbox" checked={state.windEnabled} onChange={e=>state.setControlTuning({windEnabled:e.target.checked})}/> Feel headwinds and tailwinds</label></div>}
    {preference==="auto"&&device?.capabilities.erg&&<label className="control-field">Cadence<select aria-label="Auto gears cadence" value={state.autoCadence} onChange={e=>state.setControlTuning({autoCadence:Number(e.target.value)})}>
      {[60,65,70,75,80,85,90,95,100,105,110,115,120].map(r=><option key={r} value={r}>{r} rpm{r===85?" · most riders":r<=75?" · a big gear, more torque":r>=95?" · spinning, light legs":""}</option>)}
    </select></label>}
    {(preference==="gears"||preference==="auto")&&device?.capabilities.erg&&<label className="control-field">Gear steps<select aria-label="Gear steps" value={state.gearSteps} onChange={e=>state.setControlTuning({gearSteps:e.target.value as GearSteps})}>
      <option value="close">Close · about 6 % a gear</option><option value="standard">Standard · Zwift's 24 gears</option><option value="wide">Wide · about 10 % a gear</option>
    </select></label>}
    {(mode==="gears"||preference==="gears")&&<div className="device-gears"><button type="button" aria-label="Shift down" onClick={()=>bleManager.shift(-1)}>−</button><span>{preference==="auto"?"AUTO GEAR":"GEAR"} <b>{state.gear}</b> / 24</span><button type="button" aria-label="Shift up" onClick={()=>bleManager.shift(1)}>＋</button></div>}
    {live&&<div className="control-live" aria-live="polite"><div><span>{live.reason}</span><strong>{value}</strong></div><small>{(live.grade*100).toFixed(1)}% grade · {units==="imperial"?fmtSpeed(Math.abs(live.headwind),units,1):`${Math.abs(live.headwind).toFixed(1)} m/s`} {live.headwind>=0?"headwind":"tailwind"}</small>{live.match&&<small className="control-match">{matchText(live.match)}</small>}<small>{live.ackAt!==null?"Command acknowledged by trainer":"Waiting for command acknowledgement"}{live.coasting&&live.requiredRpm!==undefined?` · ${Math.round(live.requiredRpm)} rpm engages this gear`:""}</small></div>}
    {device?.calibrates&&<SpinDown id={device.id}/>}
    {!state.rideActive&&state.resistance!=="on"&&device&&preference!=="off"&&<button type="button" className="setup-primary" disabled={busy} onClick={()=>bleManager.startResistance().catch(()=>{})}>Start resistance now</button>}
    {state.controlError&&<p role="alert" className="setup-error">{state.controlError}</p>}
  </section>;
}

/** Power match, in words: learning, applied, or too far apart to trust. */
function matchText(m:{ratio:number;active:boolean;learning:boolean;meter:string}){
  const pct=Math.round(Math.abs(m.ratio-1)*100);
  if(m.learning)return `Matching the trainer to ${m.meter}…`;
  if(!m.active)return `${m.meter} and the trainer differ by ${pct}%: calibrate one of them. Targets are the trainer's.`;
  return `Targets follow ${m.meter} · the trainer reads ${pct?`${pct}% ${m.ratio<1?"low":"high"}`:"the same"}`;
}

/** The trainer's own calibration, step by step: speed up past its band, then coast to a stop. */
function SpinDown({id}:{id:string}){
  const c=useSensors(s=>s.calibration),speed=useSensors(s=>s.readings[id]?.speed?.value),units=useUnits(s=>s.units);
  const kmh=(v:number)=>fmtSpeed(v/3.6,units,0);
  if(!c)return <div className="spin-down"><button type="button" className="setup-text-button" onClick={()=>bleManager.calibrate().catch(()=>{})}>Calibrate trainer (spin-down)</button><small>After a 10 minute warm-up, so the trainer's reading holds.</small></div>;
  const text=c.step==="starting"?"Asking the trainer…":c.step==="speed-up"?`Pedal up past ${c.high?kmh(c.high):"the trainer's target speed"}, then stop pedalling when it says so.`:c.step==="coast"?"Stop pedalling. Let the flywheel coast to a stop.":c.step==="done"?"Calibrated.":c.message??"The spin-down failed.";
  const over=c.step==="done"||c.step==="failed";
  return <div className="spin-down" data-step={c.step} aria-live="polite"><span>{text}</span>{c.step==="speed-up"&&speed!==undefined&&<strong>{fmtSpeed(speed,units,0)}</strong>}
    <button type="button" className="setup-text-button" onClick={()=>over?useSensors.setState({calibration:null}):bleManager.cancelCalibration()}>{over?"OK":"Cancel"}</button></div>;
}

/** ERG by heart rate: the trainer's watts follow the heart toward a target (heartRateHold.ts). */
function HeartRateTarget(){
  const target=useSensors(s=>s.hrTarget),hr=useSensors(s=>s.sources.hr),setTuning=useSensors(s=>s.setControlTuning);
  return <div className="hr-target">
    <label className="control-check"><input type="checkbox" checked={target!==null} disabled={!hr&&target===null} onChange={e=>setTuning({hrTarget:e.target.checked?135:null})}/> Hold a heart rate instead<small>{hr?"The watts rise or ease, slowly, to keep your heart at the target: Zone 2 without watching the numbers.":"Pair a heart-rate strap or watch first."}</small></label>
    {target!==null&&<label className="control-field">Heart rate <output>{target} bpm</output><input aria-label="Heart-rate target" type="range" min={HR_TARGET_MIN} max={HR_TARGET_MAX} step={1} value={target} onChange={e=>setTuning({hrTarget:Number(e.target.value)})}/></label>}
  </div>;
}
