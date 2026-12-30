import {useEffect,useState,type ReactNode} from "react";
import {createPortal} from "react-dom";
import {bleManager,type ControllerTransport} from "../ble/manager";
import {useSensors,supportsRole,type DeviceInfo} from "../ble/state";
import {CONTROL_ACTIONS,useControllers,type ControlAction} from "../ble/controllers";
import {ControllerBindings} from "./ControllerBindings";
import {BluetoothUnavailable} from "./BluetoothUnavailable";
import {freshMetric} from "../rideEffort";
import type {DeviceRole} from "../ble/types";
import {useModalFocus} from "./useModalFocus";
import {OBC_ACTIONS} from "../ble/openBikeControl";
import {deviceDiagnostics} from "../ble/diagnostics";
import {forgetSetup,useSavedSetup} from "../ble/savedSetup";
import {ResistanceControls} from "./ResistanceControls";
import {TRAINER_CURVES,TYRES,useBasicTrainer} from "../ble/basicTrainer";

const ROLES:{id:DeviceRole;label:string;short:string;code:string;hint:string;unit?:string;path:string}[]=[
  {id:"power",label:"Power",short:"Power",code:"PWR",hint:"Choose the watts that drive your ride. A power meter, smart bike or trainer can supply them.",unit:"W",path:"m13 2-9 12h7l-1 8 10-12h-7l1-8Z"},
  {id:"cadence",label:"Cadence",short:"Cadence",code:"CAD",hint:"Use measured pedal RPM, or leave this empty to estimate cadence from power.",unit:"rpm",path:"M20 8a9 9 0 1 0 1 7M20 3v5h-5M12 7v5l3 2"},
  {id:"hr",label:"Heart rate",short:"Heart",code:"HR",hint:"Add a heart-rate strap or optical sensor, or a watch that broadcasts heart rate.",unit:"bpm",path:"M20 5c-3-3-7-1-8 1-1-2-5-4-8-1-5 5 3 11 8 15 5-4 13-10 8-15Z"},
  {id:"control",label:"Trainer control",short:"Resistance",code:"LOAD",hint:"Choose the device that changes resistance. It can be different from your power source.",path:"M5 4v16M12 4v16M19 4v16M2 8h6M9 16h6M16 10h6"},
  {id:"controller",label:"Controllers",short:"Controls",code:"CTRL",hint:"Shift, steer and navigate with your preferred controls.",path:"M7 7h10c3 0 4 9 3 11-1 2-4-2-5-2H9c-1 0-4 4-5 2-1-2 0-11 3-11ZM7 10v4M5 12h4M15 11h.1M18 14h.1"},
];
function RoleIcon({role}:{role:DeviceRole}){return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ROLES.find(r=>r.id===role)!.path}/></svg>;}
function useDeviceClock(){const [,tick]=useState(0);useEffect(()=>{const timer=setInterval(()=>tick(n=>n+1),500);return()=>clearInterval(timer);},[]);return performance.now();}
function readingFor(device:DeviceInfo|undefined,role:DeviceRole,now:number){
  if(!device)return null;
  if(role==="controller")return useControllers.getState().entries[device.id]?"Input seen":"Press a button";
  if(role==="control"){const s=useSensors.getState();return s.sources.control===device.id&&s.resistance==="on"?({route:"Route",erg:`${s.ergWatts} W`,gears:`Gear ${s.gear}`,off:"Off"}[s.controlMode]):s.controlPreference==="auto"?"Auto · ready":"Off";}
  const reading=useSensors.getState().readings[device.id]?.[role];
  return freshMetric(reading,now,role==="hr"?5000:3500)?`${Math.round(reading!.value)} ${ROLES.find(r=>r.id===role)!.unit}`:reading?"Signal lost":"Waiting…";
}
/** Short status for a strip slot; the full reading stays in the tooltip. */
function slotStatus(device:DeviceInfo|undefined,role:DeviceRole,now:number):{text:string;live:boolean}{
  if(!device)return {text:"PAIR",live:false};
  if(role==="controller")return {text:useControllers.getState().entries[device.id]?"READY":"PRESS",live:!!useControllers.getState().entries[device.id]};
  if(role==="control"){const s=useSensors.getState();if(s.sources.control===device.id&&s.resistance==="on")return {text:s.controlMode==="erg"?`${s.ergWatts}W`:s.controlMode==="gears"?`G${s.gear}`:s.controlMode==="route"?"ROUTE":"OFF",live:true};return {text:s.controlPreference==="auto"?"AUTO":s.controlPreference==="off"?"OFF":s.controlPreference.toUpperCase(),live:false};}
  const reading=useSensors.getState().readings[device.id]?.[role];
  if(freshMetric(reading,now,role==="hr"?5000:3500))return {text:`${Math.round(reading!.value)}${role==="power"?"W":""}`,live:true};
  return {text:reading?"LOST":"WAIT",live:false};
}
export function DeviceConnections({compact=false}:{compact?:boolean}){
  const state=useSensors(),now=useDeviceClock(),[open,setOpen]=useState<DeviceRole|null>(null);
  useEffect(()=>{const handle=(event:Event)=>{const action=(event as CustomEvent<string>).detail;if(action==="open-resistance")setOpen("control");if(action==="open-controllers")setOpen("controller");};window.addEventListener("openpack:ride-panel",handle);return()=>window.removeEventListener("openpack:ride-panel",handle);},[]);
  const paired=ROLES.filter(role=>state.devices.some(d=>role.id==="controller"?d.capabilities.controller:d.id===state.sources[role.id])).length;
  return <section className={`op-setup-strip op-card op-card-bracket${compact?" is-compact":""}`} aria-label="Ride devices">
    <header><span className="op-setup-strip-title"><i>{compact?"03":"00"}</i> SETUP</span><span className="op-setup-strip-mode" data-mode={state.mode}>{state.mode==="keyboard"?"KEYBOARD":"MEASURED"} · {paired}/5</span><button type="button" data-open-devices onClick={()=>setOpen("power")}>CONFIGURE <span aria-hidden="true">▸</span></button></header>
    <div className="op-setup-slots">{ROLES.map(role=>{
      const device=state.devices.find(d=>role.id==="controller"?d.capabilities.controller:d.id===state.sources[role.id]),status=slotStatus(device,role.id,now);
      return <button type="button" key={role.id} className={`op-setup-slot${device?" is-paired":""}${status.live?" is-live":""}`} data-device-role={role.id} onClick={()=>setOpen(role.id)} aria-label={`${role.label}: ${device?readingFor(device,role.id,now):"not paired"}. Manage`} title={device?`${device.name} · ${readingFor(device,role.id,now)}`:`Pair ${role.label.toLowerCase()}`}>
        <RoleIcon role={role.id}/><span className="op-setup-slot-code">{role.code}</span><span className="op-setup-slot-state">{!device&&<b aria-hidden="true">+</b>}{status.text}</span>
      </button>;
    })}</div>
    {open&&<DeviceDialog initialRole={open} close={()=>setOpen(null)}/>}
  </section>;
}

export function DeviceDialog({initialRole="power",close}:{initialRole?:DeviceRole;close:()=>void}){
  const state=useSensors(),controllers=useControllers(),now=useDeviceClock(),[role,setRole]=useState(initialRole);
  const [manageOpen,setManageOpen]=useState(false);
  const saved=useSavedSetup(),[restoring,setRestoring]=useState(false),[transport,setTransport]=useState<ControllerTransport|"gamepad">("auto"),[gamepadWaiting,setGamepadWaiting]=useState(false),[copied,setCopied]=useState(false);
  useEffect(()=>{if(role!=="controller")useControllers.getState().setTesting(false);return()=>useControllers.getState().setTesting(false);},[role]);
  const ref=useModalFocus(close),unavailable=role==="controller"&&transport==="gamepad"?(typeof navigator.getGamepads==="function"?null:"Gamepads are unavailable in this browser."):bleManager.unavailableReason(),busy=state.status!=="idle"||restoring||state.restoring;
  const info=ROLES.find(r=>r.id===role)!,devices=state.devices.filter(d=>supportsRole(d,role));
  const selected=role==="controller"?null:state.sources[role];
  const control=state.devices.find(d=>d.id===state.sources.control);
  const bridgeMapping=devices.some(d=>d.protocol.startsWith("Controller bridge"));
  const directMapping=!devices.length||devices.some(d=>!d.protocol.startsWith("Controller bridge"));
  const heldButtons=new Set(devices.flatMap(d=>controllers.entries[d.id]?.packet.buttons??[]));
  const pair=(reconnect=false,all=false)=>{
    setManageOpen(true);
    if(role==="controller"&&transport==="gamepad"){try{bleManager.enableGamepads();setGamepadWaiting(true);}catch(error){useSensors.setState({error:(error as Error).message});}return;}
    (reconnect?bleManager.reconnect(role):bleManager.requestAndConnect(role,false,all,role==="controller"?transport as ControllerTransport:undefined)).catch(()=>{});
  };
  const select=(id:string|null)=>{if(role!=="controller")bleManager.selectSource(role,id).catch(error=>useSensors.setState({error:error.message}));};
  return createPortal(<div className="setup-dialog-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)close();}}>
    <section ref={ref} className="setup-dialog devices-dialog" role="dialog" aria-modal="true" aria-label="Ride setup">
      <header><div><span className="setup-eyebrow">READY WHEN YOU ARE</span><h2>Your setup</h2></div><button type="button" data-dialog-close className="setup-close" aria-label="Close setup" onClick={close}><span aria-hidden="true">✕</span></button></header>
      <div className="setup-dialog-body">
      {!!saved.devices.length&&saved.devices.some(d=>!state.devices.some(live=>live.id===d.id))&&<div className="device-restore"><span>{saved.devices.length} saved {saved.devices.length===1?"device":"devices"}</span><button type="button" disabled={busy||!!bleManager.unavailableReason()} onClick={()=>{setRestoring(true);bleManager.restoreSetup().catch(error=>useSensors.setState({error:error.message})).finally(()=>setRestoring(false));}}>{restoring?"Reconnecting…":"Reconnect saved setup"}</button></div>}
      <nav className="device-role-tabs" aria-label="Device roles">{ROLES.map(r=><button type="button" key={r.id} aria-pressed={role===r.id} onClick={()=>setRole(r.id)}><RoleIcon role={r.id}/><span>{r.short}</span><i className={state.devices.some(d=>supportsRole(d,r.id))?"paired":""} aria-hidden="true"/></button>)}</nav>
      <div className="device-role-intro"><h3>{info.label}</h3><p>{role==="control"&&devices.length?"Set how the road, wind and your gears feel on the trainer.":role==="controller"&&devices.length?"Configure buttons, steering and menu navigation.":info.hint}</p></div>
      <PairingSection collapsed={(role==="control"||role==="controller")&&devices.length>0} open={manageOpen} onToggle={setManageOpen} title={role==="control"?control?.name??"Choose trainer":`${devices.length} ${devices.length===1?"controller":"controllers"} connected`} detail={role==="control"?control?.protocol??"Select a resistance source":devices.map(d=>d.protocol).join(" · ")}>
      {role==="controller"&&<div className="controller-transport"><label>Controller type<select aria-label="Controller connection" disabled={busy} value={transport} onChange={e=>setTransport(e.target.value as typeof transport)}><option value="auto">Bluetooth · Automatic</option><option value="click2">Zwift Click 2 · two pods</option><option value="gamepad">Gamepad · USB / Bluetooth</option></select></label>
        {transport==="gamepad"?<p>Enable, then press a gamepad button. Left stick steers, shoulders shift and the left trigger brakes.</p>:<>
          <p>{transport==="click2"?"Native Click 2 connection. Pair a pod, then press a button to verify input. Add the second pod if it appears separately.":"Pair your handlebar buttons separately from your trainer. The controller protocol is detected automatically."}</p>
          <div className="controller-pair-guide"><strong><i/> Blue blinking means ready to pair</strong><p>Wake the buttons, close other apps connected to them, then choose <b>Pair controller</b>. Press a button after selecting the device.</p></div>
        </>}
      </div>}
      <div className="device-source-list" aria-label={`${info.label} sources`}>
        {devices.map(device=><div className="device-source" key={device.id} data-device-id={device.id}>
          <button type="button" className="device-source-choice" aria-pressed={role==="controller"||selected===device.id} onClick={()=>select(device.id)}>
            <span className="device-source-check">{(role==="controller"||selected===device.id)?"✓":""}</span><span><strong>{device.name}</strong><small>{device.protocol}</small></span><b>{readingFor(device,role,now)}</b>
          </button><button type="button" className="device-disconnect" aria-label={`Disconnect ${device.name}`} title="Disconnect device from all roles" onClick={()=>bleManager.disconnect(device.id).catch(error=>useSensors.setState({error:error.message}))}>×</button>
        </div>)}
        {!devices.length&&<div className="device-empty"><RoleIcon role={role}/><span><strong>No {info.label.toLowerCase()} source</strong><small>{role==="power"?"Riding with keyboard power until you pair one.":role==="cadence"?"Cadence is estimated from power.":role==="hr"?"Heart rate stays blank. Garmin watch: Heart rate → Broadcast heart rate, then pair it here. Apple Watch: open OpenPack HR and tap Start, then pair \"OpenPack HR\".":role==="control"?"Your trainer keeps its own resistance.":"Keyboard and on-screen controls stay active."}</small></span></div>}
      </div>
      <div className="device-pair-actions"><button type="button" className="setup-primary" disabled={!!unavailable||busy} onClick={()=>pair()}>{state.pairing===role?(state.status==="scanning"?"Choose a device…":role==="controller"?"Connecting · press a button…":"Connecting…"):role==="controller"?transport==="gamepad"?"Enable gamepad":"＋ Pair controller":`＋ Pair ${info.label.toLowerCase()}`}</button>
        {bleManager.canReconnect(role)&&<button type="button" className="setup-text-button" disabled={!!unavailable||busy} onClick={()=>pair(true)}>Reconnect</button>}
        {role==="controller"&&transport!=="gamepad"&&<button type="button" className="setup-text-button" disabled={!!unavailable||busy} onClick={()=>pair(false,true)}>Search all Bluetooth devices</button>}
        {selected&&<button type="button" className="setup-text-button" onClick={()=>select(null)}>Clear source</button>}
      </div>
      {role==="controller"&&transport==="gamepad"&&gamepadWaiting&&!devices.some(d=>d.protocol==="Standard Gamepad")&&<p className="setup-note" role="status">Listening. Press a gamepad button to make it visible to the browser.</p>}
      </PairingSection>
      {state.error?<p role="alert" className="setup-error">{state.error}</p>:unavailable&&(role==="controller"&&transport==="gamepad"?<p className="setup-error">{unavailable}</p>:<BluetoothUnavailable reason={unavailable}/>)}
      {role==="controller"&&<><div className="controller-tester" aria-label="Controller button test"><header><strong>Test your buttons</strong><button type="button" className="setup-text-button" aria-pressed={controllers.testing} onClick={()=>controllers.setTesting(!controllers.testing)}>{controllers.testing?"End test · Y":"Start input-only test"}</button></header><div>{[["left","←"],["up","↑"],["right","→"],["down","↓"],["minus","−"],["y","Y"],["z","Z"],["a","A"],["b","B"],["plus","＋"]].map(([key,label])=><span key={key} data-controller-button={key} data-pressed={heldButtons.has(key)}>{label}</span>)}</div><output aria-live="polite">{controllers.lastAction?controllers.lastAction.replaceAll("-"," "):"Waiting for a press"}</output>{controllers.testing&&<p className="setup-note">Test mode: ride and menu actions are paused. Y ends the test.</p>}</div><div className="controller-options"><label className="control-check"><input type="checkbox" checked={controllers.steering} onChange={e=>controllers.setOption("steering",e.target.checked)}/> Steer while riding</label><label className="control-check"><input type="checkbox" checked={controllers.repeatNavigation} onChange={e=>controllers.setOption("repeatNavigation",e.target.checked)}/> Hold arrows to navigate menus</label><p>Y menu · A select · B back · ↑↓ navigate · ←→ adjust</p></div></>}
      {role==="control"&&<ResistanceControls/>}
      {role==="power"&&<BasicTrainerSetup/>}
      {role==="controller"&&<details className="device-mapping"><summary>Button mapping <small>{controllers.lastAction?`Last: ${controllers.lastAction.replaceAll("-"," ")}`:"Press a button to test"}</small></summary>
        <ControllerBindings/>
        <details className="device-mapping-all"><summary>Every button</summary><div>{Object.entries(controllers.mapping).filter(([button])=>button.startsWith("obc-")?bridgeMapping:directMapping).map(([button,action])=>{const bridge=button.startsWith("obc-"),name=bridge?OBC_ACTIONS[Number(button.slice(4)) as keyof typeof OBC_ACTIONS]:button,label=`${bridge&&directMapping?"Bridge · ":""}${name.replaceAll("-"," ")}`;return <label key={button}><span>{label}</span><select aria-label={`Map ${bridge&&directMapping?"bridge ":""}${name}`} value={action} onChange={e=>controllers.setMapping(button,e.target.value as ControlAction)}>{CONTROL_ACTIONS.filter(a=>a!=="gear-set").map(a=><option key={a} value={a}>{a.replaceAll("-"," ")}</option>)}</select></label>;})}</div></details>
        <button type="button" className="setup-text-button" onClick={()=>controllers.resetMapping()}>Reset button mapping</button>
      </details>}
      {/* (On Power with nothing paired, the empty source above already says it: keyboard until you pair one.) */}
      <div className="device-mode"><span>Ride input<small>{state.sources.power?"Choose what moves your rider.":role==="power"&&!devices.length?"":"Pair a power source to ride on measured watts."}</small></span><div role="group" aria-label="Ride input"><button type="button" aria-pressed={state.mode==="keyboard"} onClick={()=>bleManager.setInputMode("keyboard").catch(()=>{})}>Keyboard</button><button type="button" aria-pressed={state.mode==="trainer"} disabled={!state.sources.power} onClick={()=>bleManager.setInputMode("trainer").catch(()=>{})}>{state.devices.find(d=>d.id===state.sources.power)?.estimated?"Estimated power":"Measured power"}</button></div></div>
      <details className="device-diagnostics"><summary>Connection details & diagnostics</summary><dl>{ROLES.filter(r=>r.id!=="controller").map(r=><div key={r.id}><dt>{r.label}</dt><dd>{state.devices.find(d=>d.id===state.sources[r.id as Exclude<DeviceRole,"controller">])?.name??"Not assigned"}{r.id==="control"?` · ${state.resistance==="on"?state.controlMode:"off"}`:""}</dd></div>)}</dl><p>Latest raw notifications · kept locally in this tab</p><pre>{deviceDiagnostics().slice(-8).map(d=>`${new Date(d.at).toLocaleTimeString()} ${state.devices.find(s=>s.id===d.id)?.name??d.id}\n${d.event}${d.hex?`  ${d.hex}`:""}`).join("\n")||"No device traffic yet."}</pre><div><button type="button" className="setup-text-button" onClick={async()=>{try{await navigator.clipboard.writeText(JSON.stringify({capturedAt:new Date().toISOString(),sources:state.sources,devices:state.devices,inputMode:state.mode,rideActive:state.rideActive,control:{preference:state.controlPreference,mode:state.controlMode,status:state.resistance,error:state.controlError,live:state.controlLive,gear:state.gear,ergWatts:state.ergWatts,hillFeel:state.difficulty,windEnabled:state.windEnabled},controllers:{mapping:controllers.mapping,steering:controllers.steering,repeatNavigation:controllers.repeatNavigation,testing:controllers.testing},readings:state.readings,events:deviceDiagnostics()},null,2));setCopied(true);}catch{useSensors.setState({error:"Clipboard unavailable. Select the diagnostic text to copy it."});}}}>{copied?"Copied":"Copy diagnostics"}</button>{!!saved.devices.length&&<button type="button" className="setup-text-button" onClick={forgetSetup}>Forget saved setup</button>}</div></details>
      <footer><a href="/trainer-setup.html" target="_blank" rel="noreferrer">Connection guide ↗</a>{role!=="controller"&&<details className="device-discovery"><summary>Device not listed?</summary><p>Wake it, close other connected apps, then try all nearby devices.</p><button type="button" className="setup-text-button" disabled={!!unavailable||busy} onClick={()=>pair(false,true)}>Search all devices</button></details>}</footer>
      </div>
    </section>
  </div>,document.body);
}
function PairingSection({collapsed,open,onToggle,title,detail,children}:{collapsed:boolean;open:boolean;onToggle:(open:boolean)=>void;title:string;detail:string;children:ReactNode}){
  if(!collapsed)return <>{children}</>;
  return <details className="paired-device-details" open={open} onToggle={e=>onToggle(e.currentTarget.open)}><summary><span><strong>{title}</strong><small>{detail}</small></span><em>Manage</em></summary><div>{children}</div></details>;
}

/** No power meter: a basic trainer's curve and the tyre, for power estimated from a speed sensor. */
function BasicTrainerSetup(){
  const b=useBasicTrainer(),brands=[...new Set(TRAINER_CURVES.map(t=>t.brand))];
  return <details className="basic-trainer" open={!!b.trainer}>
    <summary>No power meter? A basic trainer and a speed sensor</summary>
    <p>Choose your trainer, then pair the speed sensor on your rear wheel with <b>＋ Pair power</b>. Power is estimated from wheel speed through the trainer's published curve, as Zwift and TrainerRoad do: set its resistance as shown, and keep tyre pressure and the roller's tension the same every ride. Rides are marked estimated, and races are for measured power.</p>
    <label className="control-field">Trainer<select aria-label="Basic trainer" value={b.trainer??""} onChange={e=>b.set({trainer:e.target.value||null})}>
      <option value="">None · I have a power meter or smart trainer</option>
      {brands.map(brand=><optgroup key={brand} label={brand}>{TRAINER_CURVES.filter(t=>t.brand===brand).map(t=><option key={t.id} value={t.id}>{t.brand} {t.name}{t.setting?` · resistance ${t.setting}`:""}</option>)}</optgroup>)}
    </select></label>
    {b.trainer&&<label className="control-field">Tyre<select aria-label="Tyre size" value={b.tyreMm} onChange={e=>b.set({tyreMm:Number(e.target.value)})}>
      {TYRES.map(t=><option key={t.mm} value={t.mm}>{t.label} · {t.mm} mm</option>)}
    </select></label>}
  </details>;
}
