import {createPortal} from "react-dom";
import { climb as toClimb, climbUnit, distance as toDistance, distanceUnit, fmtDistance, speed as toSpeed, speedUnit, useUnits } from "../units";
import {localDay,plannedWorkouts,type PlannedWorkout} from "../account";
import {notePlannedWorkout} from "../rideRecorder";
import {useModalFocus} from "./useModalFocus";
import {useSensors,type DeviceInfo} from "../ble/state";
import {TOUCH_ONLY} from "../input";
import {autoSummary,CAPPED_FPS,useRenderQuality,type RenderQuality} from "../renderQuality";
import {HUD_FIELD_PRESETS,HUD_FIELDS,HUD_SCALES,useHud,type CoachRide,type PowerShown} from "../hudPrefs";
import {miniViewAvailable,openMiniView} from "./MiniRideWindow";
import {raceDistances} from "../ridePlan";
import {notForTraining} from "../world/routeList";
import {listedGrades} from "@shared/routeStats";
import {HUD_FIELD_LABELS} from "./HudFields";
import type {DeviceRole} from "../ble/types";
import {useEffect,useMemo,useRef,useState} from "react";
import {liveRef,useGame,type GhostChoice} from "../store";
import {getMap,getTrack} from "../mapClient";
import {CREDITS_PAGE,mapCredit} from "../mapCredit";
import {SegmentBoards} from "./SegmentBoards";
import {fileRide,geoToRoute,ghostRouteKey,placeRide,routePoints,saveGhostFile} from "../rideGhost";
import {PACK_FTP,PACK_STRENGTH,PACER_MENU_MAX_WKG,PACER_MIN_WKG,ROOM_CODE,groupWorkoutFits,isBotId,isCustomRoute,newGroupRoomCode,type PackLevel} from "@shared/protocol";
import {currentRecording} from "../rideRecorder";
import {parseFit} from "../world/fitImport";
import {parseGpxRoute} from "../world/routeImport";
import {formatRideTime,savedWhen,useRideSave} from "./RideSave";
import {useAccount} from "../account";
import {BUILT_IN,RAMP_TEST_ID,WORKOUT_GROUPS,builtIn,parseTextWorkout,parseWorkoutFile,rampTest,workoutDuration,type Workout} from "@shared/workout";
import {readPlainWorkout,type Intensity} from "@shared/plainWorkout";
import {readWorkoutWords} from "../accountAnalysis";
import {ftpTestOf,isPlanSession,planSession} from "@shared/plans";
import {planProgress,useTrainingPlan} from "../trainingPlan";
import {GROUP_WORKOUT_ID,startWorkout,stopWorkout,useWorkout} from "../workoutPlayer";
import {useRemoteLink} from "../remoteLink";
import {RACE_NEED_TEXT} from "../raceAccess";
import {useRaceNeed} from "../raceAccessState";
import { POWER_WORDS, ridePower } from "../ridePower";

/** How a zone is said back to the rider (plainWorkout.ts INTENSITIES). */
const ZONE_WORDS:Record<Intensity,string>={recovery:"recovery",endurance:"endurance",tempo:"tempo",sweetspot:"sweet spot",threshold:"threshold",vo2max:"VO2 max",anaerobic:"anaerobic",sprint:"sprint"};

/** A ride file chosen in the menu to race on this route (its recorded ride as the ghost): kept
 *  for the route in this browser, or why it cannot be raced here. */
async function raceFile(file:File):Promise<string|null>{
  const map=getMap(),track=getTrack(),geo=map.meta.geoReference;
  if(!geo)return "This route has no place on the map to race a recorded ride on.";
  if(file.size>10*1024*1024)return "Choose a ride file smaller than 10 MB.";
  let points;
  try{points=/\.fit$/i.test(file.name)?parseFit(await file.arrayBuffer()):parseGpxRoute(await file.text()).points;}catch(error){return (error as Error).message;}
  const ride=fileRide(points);
  if(typeof ride==="string")return ride;
  if(!placeRide(ride,(lat,lon)=>geoToRoute(lat,lon,geo),routePoints(track),track.length/track.samples,track.closed))return "That ride does not follow this route.";
  saveGhostFile(ghostRouteKey(map.meta),{name:file.name.replace(/\.(fit|gpx)$/i,""),ride});
  useGame.setState(state=>({ghostFile:state.ghostFile+1}));
  return null;
}

type MenuTab="ride"|"workout"|"boards"|"setup"|"display";
/** The menu's sections: who and what you ride with, the workout, your devices and you, the screen. */
const MENU_TABS:{id:MenuTab;label:string}[]=[{id:"ride",label:"Ride"},{id:"workout",label:"Workout"},{id:"boards",label:"Boards"},{id:"setup",label:"Setup"},{id:"display",label:"Display"}];
let lastTab:MenuTab|null=null;

/** The pause menu: the ride stands still (clock, totals, rider) while it is up. Stats and Resume
 *  on top, one section at a time in tabs, and saving or ending the ride always at the foot. */
export function RideMenu({close,openSetup,openAppearance,openAccount,openPhone,chooseRoute,endRide,routeName,connected}:{close:()=>void;openSetup:(role:DeviceRole)=>void;openAppearance:()=>void;openAccount:()=>void;openPhone:()=>void;chooseRoute:()=>void;endRide:()=>void;routeName:string;connected:boolean}){
  // One section at a time (the last one chosen, while this page is open; a workout's while one runs).
  // Boards only on a route with timed segments.
  const tabs=useMemo(()=>MENU_TABS.filter(t=>t.id!=="boards"||(getMap().meta.segments?.length??0)>0),[]);
  const refusal=useGame(s=>s.roomRefusal),refusedAccount=useGame(s=>s.roomNeedsAccount);
  const [tab,setTab]=useState<MenuTab>(()=>lastTab&&tabs.some(t=>t.id===lastTab)?lastTab:useWorkout.getState().id?"workout":"ride"),pickTab=(t:MenuTab)=>{lastTab=t;setTab(t);};
  const phone=useRemoteLink();
  const account=useAccount(),signedIn=account.status==="signedIn";
  const hud=useHud(),units=useUnits(s=>s.units);
  const ref=useModalFocus(close),s=useSensors(),quality=useRenderQuality(),ghost=useGame(g=>g.ghostChoice),setGhost=useGame(g=>g.setGhostChoice),sources=useGame(g=>g.ghostSources);
  const fileInput=useRef<HTMLInputElement>(null),[ghostNote,setGhostNote]=useState("");
  const workoutInput=useRef<HTMLInputElement>(null),[workoutNote,setWorkoutNote]=useState(""),workoutId=useWorkout(w=>w.id),ftp=useGame(g=>g.myFtp),ftpSet=useGame(g=>g.myFtpSet);
  // The week's workouts from the rider's intervals.icu calendar (signed in and connected): today's
  // first; any other day's can be ridden today too (the plan moves, riders asked for that).
  const [planned,setPlanned]=useState<PlannedWorkout[]>([]),today=localDay();
  useEffect(()=>{let live=true;plannedWorkouts().then(w=>{if(live)setPlanned(w);}).catch(()=>{});return()=>{live=false;};},[]);
  // A typed workout (intervals.icu's builder syntax), kept for next time.
  const [typing,setTyping]=useState(false),[typed,setTyped]=useState(()=>{try{return localStorage.getItem("op:typedWorkout")??"";}catch{return "";}});
  const [typedRead,setTypedRead]=useState(""),aiWords=useAccount(s=>!!s.plan?.ask),coachPlan=useAccount(s=>!!s.plan?.coach);
  const rideTyped=async()=>{
    let parsed:Workout;
    try{parsed=parseTextWorkout(typed,ftp);}
    catch(error){
      // Plain words ("3x8 at threshold, 4 easy between"): read into step lines to check, never ridden
      // as read. A paid rider's Jev reads an intensity the table doesn't know into one of its zones.
      if(/^\s*-/m.test(typed)){setWorkoutNote((error as Error).message);return;}
      let read=readPlainWorkout(typed),words="";
      if("unknown" in read&&aiWords){const zones=await readWorkoutWords(read.unknown);if(zones&&Object.keys(zones).length){read=readPlainWorkout(typed,zones);words=Object.entries(zones).map(([p,z])=>`“${p}” as ${ZONE_WORDS[z]}`).join(", ");}}
      if("text" in read){setTyped(read.text);setWorkoutNote("");setTypedRead(`Read as ${Math.round(read.seconds/60)} min${words?`, AI-read ${words}`:""}: check the steps, then Ride it.`);return;}
      setTypedRead("");setWorkoutNote("unknown" in read?`Couldn't read “${read.unknown[0]}”: say it as a zone (easy, tempo, threshold, VO2 max) or a share of FTP (90%).`:read.error);
      return;
    }
    const w={...parsed,name:`Your workout · ${Math.round(workoutDuration(parsed)/60)} min`};try{localStorage.setItem("op:typedWorkout",typed);}catch{}setWorkoutNote("");begin("text",w);setTyping(false);setTypedRead("");};
  const chooseWorkout=(id:string)=>{
    setWorkoutNote("");
    const plan=id.startsWith("planned-")?planned.find(p=>`planned-${p.id}`===id):undefined;
    // Only today's pairs the upload with its calendar entry (another day's would mark that day done).
    if(plan){try{const w=parseWorkoutFile(plan.filename,plan.file,ftp);begin(id,{...w,name:plan.name||w.name});if(plan.date.startsWith(today))notePlannedWorkout(plan.id);}catch(error){setWorkoutNote(`That planned workout couldn't be read: ${(error as Error).message}`);}return;}
    if(id==="none")stopWorkout();
    else if(id==="text")setTyping(true);
    else if(id==="file")workoutInput.current?.click();
    else if(id===RAMP_TEST_ID)startWorkout(id,rampTest(ftp));
    else if(isPlanSession(id))begin(id,planSession(id,ftp)!);
    else if(builtIn(id))begin(id,builtIn(id)!);
  };
  const pacer=useGame(g=>g.pacerWkg),setPacer=useGame(g=>g.setPacerWkg),weight=useGame(g=>g.myWeightKg);
  const paces=Array.from({length:Math.round((PACER_MENU_MAX_WKG-PACER_MIN_WKG)*10)+1},(_,i)=>Math.round((PACER_MIN_WKG+i/10)*10)/10);
  const pack=useGame(g=>g.packLevel),setPack=useGame(g=>g.setPackLevel),packHost=useGame(g=>g.packHost),packFtp=(level:Exclude<PackLevel,"off"|"match">)=>`FTP around ${Math.round(PACK_FTP*PACK_STRENGTH[level]/10)*10} W`;
  const controllers=s.devices.filter((d:DeviceInfo)=>d.capabilities.controller).length;
  const power=s.mode==="trainer"?s.devices.find(d=>d.id===s.sources.power)?.estimated?"Estimated power · basic trainer":"Measured power":s.sources.power?"Paired · keyboard input":"Keyboard power · pair a trainer";
  const load=s.resistance==="on"?(s.controlMode==="gears"?`Gear ${s.gear} · grade + wind`:s.controlMode==="erg"?`${s.ergWatts} W target`:"Grade + wind"):s.resistance==="error"?"Check connection":s.controlPreference==="auto"?"Automatic ride feel":"Off";
  const time=useGame(g=>g.rideTime),distance=useGame(g=>g.rideDistance),climb=useGame(g=>g.rideClimb),energy=useGame(g=>g.rideEnergy),measuredTime=useGame(g=>g.rideMeasuredTime),measuredEnergy=useGame(g=>g.rideMeasuredEnergy),unpoweredTime=useGame(g=>g.rideUnpoweredTime),pedalledTime=useGame(g=>g.ridePedalledTime),trainerPedalledTime=useGame(g=>g.rideTrainerPedalledTime),laps=useGame(g=>g.rideLaps),at=useGame(g=>g.myS);
  const map=getMap(),credit=mapCredit(map),notTraining=useMemo(()=>notForTraining({length:map.length,...listedGrades(map)},units),[map,units]),pointToPoint=map.closed===false,share=Math.max(0,Math.min(1,at/(map.length||1))),percent=Math.floor(share*100);
  const saver=useRideSave();
  // Ride together: a private room on this route, reached by a link; the ride carries on into it.
  const query=new URLSearchParams(location.search),roomCode=query.get("room"),privateRoom=roomCode&&ROOM_CODE.test(roomCode)?roomCode:null;
  const together=useGame(g=>g.together),togetherAction=useGame(g=>g.togetherAction),groupAction=useGame(g=>g.groupAction);
  // In a private room with others in it a workout can be everyone's: the room runs it on one clock
  // (an FTP test stays your own). Alone, it's yours.
  const others=useGame(g=>{let n=0;for(const id of g.peers.keys())if(!isBotId(id))n++;return n;}),[forRoom,setForRoom]=useState(true);
  // The training plan's sessions this week (trainingPlan.ts), first in the list.
  const training=planProgress(useTrainingPlan());
  // A group workout another rider leads is on: one picked now is this rider's alone (the room runs
  // one at a time), and the menu says so.
  const led=useGame(g=>{const w=g.group?.workout as {name?:unknown}|undefined;return g.group&&g.group.host!==g.myId?`${g.peers.get(g.group.host)?.name??"Someone"} leads the room in ${typeof w?.name==="string"&&w.name.trim()?w.name.slice(0,80):"a workout"}`:null;});
  // One too big for the room to relay (groupWorkoutFits) is this rider's alone, said so.
  const begin=(id:string,w:Workout)=>{if(privateRoom&&others>0&&forRoom&&!led&&!ftpTestOf(id)){if(groupWorkoutFits(w)){groupAction("start",w);close();return;}setWorkoutNote("Too big to ride together: it's yours alone.");}startWorkout(id,w);};
  // Your own route is always private (there is no open road on it to go back to).
  const mapKey=query.get("map")??"",ownRoute=isCustomRoute(mapKey),[togetherNote,setTogetherNote]=useState("");
  const inviteLink=privateRoom?`${location.origin}/play?map=${encodeURIComponent(mapKey)}&room=${privateRoom}`:"";
  const moveRide=async(room:string|null)=>{
    // Keep the ride (it carries on in the other room), and the address's other options.
    const saved=saver.canSave?await saver.save():false;
    if(saver.canSave&&!saved)return;
    const id=currentRecording()?.id,params=new URLSearchParams(location.search);
    for(const key of ["room","resume","near"])params.delete(key);
    if(room)params.set("room",room);
    if(id&&saved)params.set("resume",id);
    location.assign(`/play?${params}`);
  };
  const copyInvite=()=>navigator.clipboard?.writeText(inviteLink).then(()=>setTogetherNote("Link copied: friends who open it start right next to you."),()=>setTogetherNote(`Copy this link: ${inviteLink}`));
  const saveLine=!saver.canSave?"Starts once you pedal":saver.saving?"Writing to this browser":saver.upToDate?`Saved ${savedWhen(saver.savedAt!)} · ${saver.account==="synced"?"your account":"this browser"}`:saver.savedAt?`Last saved ${savedWhen(saver.savedAt)}`:"Keep it here · continue later";
  return createPortal(<div className="setup-dialog-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)close();}}><section ref={ref} className="setup-dialog ride-menu" role="dialog" aria-modal="true" aria-label="Ride menu">
    <header><div><span className="setup-eyebrow">{routeName} <span className="ride-menu-online" data-online={connected} title={refusal ?? undefined}>· {connected?"Online":refusal?(refusedAccount?"Riding on your own":"Rooms full · riding on your own"):"Connecting"}</span></span><h2>Paused</h2></div><button type="button" data-dialog-close className="setup-close" aria-label="Close ride menu" onClick={close}><span aria-hidden="true">✕</span></button></header>
    <div className="setup-dialog-body">
    <section className="menu-stats" aria-label="This ride so far">
      <dl className="op-mono">
        <div className="menu-stat-time"><dt>Moving</dt><dd>{formatRideTime(time)}</dd></div>
        <div><dt>Distance</dt><dd>{toDistance(distance,units).toFixed(2)}<small>{distanceUnit(units)}</small></dd></div>
        <div><dt>Climb</dt><dd>{Math.round(toClimb(climb,units))}<small>{climbUnit(units)}</small></dd></div>
        <div><dt>Avg speed</dt><dd>{toSpeed(time>0?distance/time:0,units).toFixed(1)}<small>{speedUnit(units)}</small></dd></div>
        {(()=>{const p=ridePower({time,energy,measuredTime,measuredEnergy,unpoweredTime,pedalledTime,trainerPedalledTime},s.mode==="trainer"&&!!s.devices.find(d=>d.id===s.sources.power)?.estimated);return <div><dt>{POWER_WORDS[p.kind]}</dt><dd>{Math.round(p.watts)}<small>W</small></dd></div>;})()}
      </dl>
      <div className="menu-progress op-mono"><span>{pointToPoint?`Route ${percent}% · ${fmtDistance(Math.max(0,map.length-at),units,1)} to go`:`Lap ${laps+1} · ${percent}% round${laps?` · ${laps} done`:""}`}</span>
        <span className="ride-pause-bar" role="progressbar" aria-label={pointToPoint?"Route progress":"Lap progress"} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><i style={{width:`${share*100}%`}}/></span></div>
    </section>
    {/* Back to riding, or out of it: the three ways out of a pause, side by side. */}
    <div className="ride-menu-top">
      <button type="button" className="ride-menu-resume" data-modal-initial onClick={close}><span>Resume</span>{controllers>0&&<kbd>A</kbd>}</button>
      <button type="button" className="ride-menu-exit menu-end" onClick={endRide} title="The ride's summary">End ride</button>
      <button type="button" className="ride-menu-exit" onClick={async()=>{if(saver.unsaved&&!await saver.save())return;chooseRoute();}} title={saver.unsaved?"Saves this ride first, then your routes":"Your routes and the open road"}>Home</button>
    </div>
    <div className="menu-tabs" role="tablist" aria-label="Ride menu sections" onKeyDown={e=>{if(e.key!=="ArrowLeft"&&e.key!=="ArrowRight")return;e.preventDefault();const i=tabs.findIndex(t=>t.id===tab),next=tabs[(i+(e.key==="ArrowRight"?1:tabs.length-1))%tabs.length].id;pickTab(next);document.getElementById(`menu-tab-${next}`)?.focus();}}>
      {tabs.map(t=><button key={t.id} type="button" role="tab" id={`menu-tab-${t.id}`} aria-selected={tab===t.id} aria-controls="menu-panel" tabIndex={tab===t.id?0:-1} onClick={()=>pickTab(t.id)} onFocus={()=>pickTab(t.id)}>{t.label}{t.id==="workout"&&workoutId&&<i className="menu-tab-dot" aria-label="(on)"/>}</button>)}
    </div>
    <div className="menu-panel" role="tabpanel" id="menu-panel" aria-labelledby={`menu-tab-${tab}`}>
    {tab==="ride"&&<>
      <div className="menu-fields">
        <label className="control-field">Pack riders<select aria-label="Pack riders" value={pack} onChange={e=>setPack(e.target.value as PackLevel)}>
          <option value="steady">Steady · {packFtp("steady")}</option>
          <option value="easy">Easy · {packFtp("easy")}</option>
          <option value="strong">Strong · {packFtp("strong")}</option>
          <option value="match">Your level · around {(ftp/weight).toFixed(1)} W/kg{ftpSet?", like you":", from the default FTP"}</option>
          <option value="off">None · ride alone</option>
        </select></label>
        <label className="control-field">Pace partner<select aria-label="Pace partner" value={pacer===null?"off":String(pacer)} onChange={e=>setPacer(e.target.value==="off"?null:Number(e.target.value))}>
          <option value="off">None</option>
          {paces.map(w=><option key={w} value={String(w)}>{w.toFixed(1)} W/kg · {Math.round(w*weight)} W for you</option>)}
        </select></label>
        <label className="control-field">Ghost riders<select aria-label="Ghost riders" value={ghost==="last"||ghost==="best"||ghost==="recorded"?(sources[ghost]?ghost:"auto"):ghost} onChange={e=>{if(e.target.value==="file"){fileInput.current?.click();return;}setGhostNote("");setGhost(e.target.value as GhostChoice);}}>
          <option value="auto">Your last ride, else the recorded one</option>
          <option value="last" disabled={!sources.last}>Your last ride · {sources.last??"none saved here yet"}</option>
          <option value="best" disabled={!sources.best}>Your best ride · {sources.best??"ride 5 minutes here on a trainer or power meter first"}</option>
          <option value="recorded" disabled={!sources.recorded}>Recorded ride · {sources.recorded??"none in this route's file"}</option>
          <option value="file">Race a ride file (.fit, .gpx)…</option>
          <option value="off">Hidden</option>
        </select></label>
      </div>
      <input ref={fileInput} type="file" accept=".fit,.gpx" hidden onChange={async e=>{const file=e.target.files?.[0];e.target.value="";if(!file)return;const problem=await raceFile(file);setGhostNote(problem??"");if(!problem)setGhost("recorded");}}/>
      {ghostNote&&<p className="ride-save-note" role="alert" data-error="true">{ghostNote}</p>}
      {pacer!==null&&<p className="ride-save-note">A bot with your weight, holding {pacer.toFixed(1)} W/kg exactly: no draft either way, never dragged by a group. Stay with it to ride that pace.</p>}
      {packHost&&<p className="ride-save-note">{packHost} was on this route first: the pack rides as they chose.</p>}
      {/* A guest on the public road: one card for what an account opens (a private room, a race), not
          two each saying "sign in". */}
      {!signedIn&&(!privateRoom||refusedAccount)?<div className="ride-together">
        <span><b>Ride together · race</b><small>Private rooms and races are for riders with an account; races, on a smart trainer or a power meter. Signing in is free.</small></span>
        <button type="button" className="setup-text-button" onClick={openAccount}>Sign in</button>
      </div>:<>
      <div className="ride-together">
        <span><b>{ownRoute?"Your route · private":privateRoom?"Private room":"Ride together"}</b><small>{ownRoute?"Private: only friends and people you send the link to can join; they start next to you.":privateRoom?"Just you and whoever has the link; they start next to you.":"A private room on this route: friends with the link start right next to you."}</small></span>
        {privateRoom?<><button type="button" className="setup-text-button" onClick={copyInvite}>Copy invite link</button>{!ownRoute&&<button type="button" className="setup-text-button" onClick={()=>moveRide(null)}>Back to the public road</button>}</>
          :<button type="button" className="setup-text-button" onClick={()=>moveRide(newGroupRoomCode())}>Make a private room</button>}
        {privateRoom&&<label className="control-check together-check"><input type="checkbox" checked={together} onChange={e=>togetherAction(e.target.checked)}/> Keep everyone together<small>Stronger riders are held back and dropped ones pulled up, so the group rides as one (not while racing). Your trainer still feels the road. For everyone in the room.</small></label>}
      </div>
      {togetherNote&&<p className="ride-save-note">{togetherNote}</p>}
      {/* A catalog route races only where its list says (the home page's and the API's rule); your own routes take any. */}
      {!map.meta.modes||map.meta.modes.includes("race")?<RaceSetup close={close} pointToPoint={pointToPoint} length={map.length} at={at}/>
        :<p className="ride-save-note">Races ride on the routes made for them. Pick Race on the home page: it lists them.</p>}
      </>}
    </>}
    {tab==="workout"&&!workoutId&&notTraining&&<p className="ride-save-note">Workouts ride on training roads, where the grade doesn't decide the effort. {notTraining} Pick Workout on the home page: it lists them.</p>}
    {tab==="workout"&&(workoutId||!notTraining)&&<>
      {!workoutId&&<p className="ride-save-note">A built-in, your intervals.icu plan, a file, or one you type. A smart trainer holds each target in ERG; without one, you chase a pace partner at the target.</p>}
      <label className="control-field">Workout<select aria-label="Workout" value={workoutId==="file"?"file-active":workoutId==="text"?"text-active":workoutId??"none"} onChange={e=>{if(e.target.value!=="file-active"&&e.target.value!=="text-active")chooseWorkout(e.target.value);}}>
        <option value="none">None · free ride</option>
        {training&&!training.over&&<optgroup label={`${training.template.name} · week ${training.week}`}>{training.sessions.map(id=><option key={id} value={id}>{training.done.includes(id)?"✓ ":""}{planSession(id,ftp)!.name.replace(/^Week \d+ · /,"")}</option>)}</optgroup>}
        {workoutId===GROUP_WORKOUT_ID&&<option value={GROUP_WORKOUT_ID} disabled>The room's group workout</option>}
        {planned.some(p=>p.date.startsWith(today))&&<optgroup label="Today on intervals.icu">{planned.filter(p=>p.date.startsWith(today)).map(p=><option key={p.id} value={`planned-${p.id}`}>{p.name||"Planned workout"}</option>)}</optgroup>}
        {planned.some(p=>!p.date.startsWith(today))&&<optgroup label="This week on intervals.icu">{planned.filter(p=>!p.date.startsWith(today)).map(p=><option key={p.id} value={`planned-${p.id}`}>{weekday(p.date)} · {p.name||"Planned workout"}</option>)}</optgroup>}
        {WORKOUT_GROUPS.map(g=><optgroup key={g.label} label={g.label}>{g.workouts.map(({id})=><option key={id} value={id}>{id===RAMP_TEST_ID?"Ramp test · find your FTP":BUILT_IN[id].name}</option>)}</optgroup>)}
        {workoutId==="file"&&<option value="file-active">{useWorkout.getState().workout?.name??"Your file"}</option>}
        {workoutId==="text"&&<option value="text-active">{useWorkout.getState().workout?.name??"Your workout"}</option>}
        <option value="text">Type a workout…</option>
        <option value="file">Load a workout file (.zwo, .erg, .mrc, .txt)…</option>
      </select></label>
      {privateRoom&&others>0&&(led?<p className="control-check together-check"><small>{led}: a workout you pick here is yours alone.</small></p>
        :<label className="control-check together-check"><input type="checkbox" checked={forRoom} onChange={e=>setForRoom(e.target.checked)}/> Ride it together<small>Everyone in this room rides the workout you pick, on one clock, each at their own FTP; you lead it (pause, skip, stop). It keeps the group together too.</small></label>)}
      {typing&&<div className="typed-workout">
        <textarea aria-label="Type a workout" rows={7} spellCheck={false} value={typed} onChange={e=>{setTyped(e.target.value);setTypedRead("");}} placeholder={"Warmup\n- 10m ramp 50-75%\n\nMain set 3x\n- 10m 90%\n- 5m 55%\n\nCooldown\n- 5m 50%"}/>
        <small>One step a line: a length (10m, 1m30s) and a target (90%, 250w, ramp 50-75%, free), cadence optional (95rpm). A line ending in 3x repeats the steps under it. Or in words: 10 min warm up, 3x8 at threshold, 4 easy between.</small>
        {typedRead&&<p className="ride-save-note" role="status">{typedRead}</p>}
        <span><button type="button" className="setup-text-button" onClick={()=>{setTyping(false);setWorkoutNote("");}}>Cancel</button><button type="button" className="setup-primary" onClick={rideTyped} disabled={!typed.trim()}>Ride it</button></span>
      </div>}
      <input ref={workoutInput} type="file" accept=".zwo,.erg,.mrc,.txt" hidden onChange={async e=>{const file=e.target.files?.[0];e.target.value="";if(!file)return;
        if(file.size>512*1024){setWorkoutNote("Choose a workout file under 512 KB.");return;}
        try{begin("file",parseWorkoutFile(file.name,await file.text(),ftp));}catch(error){setWorkoutNote((error as Error).message);}}}/>
      {workoutNote&&<p className="ride-save-note" role="alert" data-error="true">{workoutNote}</p>}
      {workoutId&&<p className="ride-save-note">Targets are set from your FTP of {ftp} W (Rider &amp; bike). The workout runs while you ride; the HUD panel skips, switches ERG or chase, and sets intensity.</p>}
    </>}
    {tab==="boards"&&<SegmentBoards/>}
    {tab==="setup"&&<>
      <div className="ride-menu-grid">
        <button type="button" onClick={()=>openSetup("power")}><strong>Sensors &amp; power</strong><small>{power}</small></button>
        <button type="button" onClick={()=>openSetup("control")}><strong>Resistance</strong><small>{load}</small></button>
        <button type="button" onClick={()=>openSetup("controller")}><strong>Controllers</strong><small>{controllers} connected · buttons &amp; navigation</small></button>
        <button type="button" onClick={openAppearance}><strong>Rider &amp; bike</strong><small>Weight, FTP, bike, kit</small></button>
        <button type="button" onClick={openPhone}><strong>Phone</strong><small>{phone.status==="on"&&phone.phones?`${phone.phones} linked · second screen`:"Second screen and remote · scan a code"}</small></button>
        <button type="button" onClick={openAccount}><strong>{signedIn?"Account":"Sign in"}</strong><small>{signedIn?`${account.user!.name} · rides go to your account, friends`:"Guest · saved rides stay in this browser"}</small></button>
      </div>
    </>}
    {tab==="display"&&<>
      <label className="control-field">Graphics<select aria-label="Menu render quality" value={quality.mode} onChange={e=>quality.setMode(e.target.value as RenderQuality)}><option value="auto">Automatic quality</option><option value="sharp">Sharp · full look, full frame rate</option><option value="fast">Light · {CAPPED_FPS} fps, no shadows, for older devices</option><option value="simple">Simple · the map and your numbers, no 3D</option></select>{quality.mode==="auto"&&<small className="control-note">{autoSummary(quality.lowBattery)}</small>}</label>
      <div className="menu-fields">
        <label className="control-field">HUD size<select aria-label="HUD size" value={hud.scale} onChange={e=>hud.setHud({scale:Number(e.target.value)})}>{HUD_SCALES.map(s=><option key={s.value} value={s.value}>{s.label}</option>)}</select></label>
        <label className="control-field">Power<select aria-label="Power shown" value={hud.power} onChange={e=>hud.setHud({power:e.target.value as PowerShown})}><option value="instant">As it happens</option><option value="3s">3-second average (steadier)</option></select></label>
      </div>
      <div className="control-field" role="group" aria-label="On screen"><span className="menu-field-label">On screen</span>
        <span className="hud-toggles">{([["map","Map"],["profile","Climb profile"],["riders","Riders near you"]] as const).map(([k,label])=><label key={k} className="control-check"><input type="checkbox" checked={hud[k]} onChange={e=>hud.setHud({[k]:e.target.checked})}/>{label}</label>)}</span>
      </div>
      {miniViewAvailable()&&<div className="menu-wide menu-mini"><label className="control-check"><input type="checkbox" checked={hud.mini} onChange={e=>hud.setHud({mini:e.target.checked})}/>Mini view · your numbers and the road ahead on top of other windows while you're away from the ride: press M before you switch (Chrome opens it by itself where it allows); back on the ride, it closes</label>{hud.mini&&<button type="button" className="setup-text-button" onClick={openMiniView}>Open it now</button>}</div>}
      <div className="control-field hud-options" role="group" aria-label="HUD">
        <span className="hud-fields" role="group" aria-label="Numbers under speed and power">
          <em>Numbers</em>
          {HUD_FIELD_PRESETS.map(p=><button key={p.id} type="button" className="setup-text-button" aria-pressed={hud.fields.join()===p.fields.join()} onClick={()=>hud.setHud({fields:p.fields})}>{p.label}</button>)}
          <span className="hud-field-chips">{HUD_FIELDS.map(f=>{const at=hud.fields.indexOf(f);return <button key={f} type="button" aria-pressed={at>=0} title={at>=0?"Remove":"Add at the end"} onClick={()=>hud.setHud({fields:at>=0?hud.fields.filter(x=>x!==f):[...hud.fields,f]})}>{at>=0&&<b>{at+1}</b>}{HUD_FIELD_LABELS[f]}</button>;})}</span>
        </span>
      </div>
      <h3 className="menu-heading">Sound</h3>
      <div className="menu-fields">
        {coachPlan&&<label className="control-check menu-wide"><input type="checkbox" checked={hud.coach} onChange={e=>hud.setHud({coach:e.target.checked})}/>Live coach · harder, hold, easier from the road ahead and your legs; spin, the wheel, the heart, food (spoken with spoken cues)</label>}
        {coachPlan&&hud.coach&&<label className="control-field">Free ride<select aria-label="Free ride" value={hud.coachRide} onChange={e=>hud.setHud({coachRide:e.target.value as CoachRide})}>
          <option value="auto">Auto · steady, easy on a tired day</option><option value="easy">Easy</option><option value="steady">Steady</option><option value="hard">Hard</option>
        </select></label>}
        <label className="control-check menu-wide"><input type="checkbox" checked={hud.voice} onChange={e=>hud.setHud({voice:e.target.checked})}/>Spoken cues · workout steps, climbs, races</label>
        <label className="control-field">Spoken numbers<select aria-label="Spoken numbers" value={hud.status} onChange={e=>hud.setHud({status:Number(e.target.value)})}>
          <option value={0}>When asked · key I</option><option value={60}>Every minute</option><option value={120}>Every 2 minutes</option><option value={300}>Every 5 minutes</option>
        </select></label>
      </div>
    </>}
    </div>
    <div className="menu-footer">
      <button type="button" className="menu-save" data-saved={saver.upToDate} onClick={saver.save} disabled={!saver.canSave||saver.saving}><strong>{saver.saving?"Saving…":saver.upToDate?"✓ Saved":saver.savedAt?"Save again":"Save ride"}</strong><small>{saveLine}</small></button>
      <button type="button" onClick={saver.download} disabled={!saver.canDownload}><strong>Download .FIT</strong><small>{saver.canDownload?"Strava · Garmin · TrainingPeaks":"Ride a few seconds first"}</small></button>
    </div>
    {(saver.error||(saver.account&&saver.account!=="synced"))&&<p className="ride-save-note" role="alert" data-error="true">{saver.error||`Saved in this browser; your account didn't take it: ${saver.account}`}</p>}
    {credit&&<footer className="controller-menu-help ride-menu-credit"><a href={CREDITS_PAGE} target="_blank" rel="noreferrer">{credit}</a></footer>}
    {controllers>0&&<footer className="controller-menu-help"><span>↑↓←→ move · A select · B back · Y menu · Esc resume</span></footer>}
    {/* One line of keys: the controller's when one is paired, else the keyboard's as this ride uses
        it (pedalling on the keyboard; the gears when the trainer rides in them). */}
    {!TOUCH_ONLY&&controllers===0&&<footer className="controller-menu-help keyboard-menu-help"><span>{s.mode==="trainer"?"":"W pedal · Shift attack · "}A / D steer · Space brake{s.mode==="trainer"&&s.resistance==="on"&&s.controlMode==="gears"?" · [ / ] gears":""} · Esc resume</span></footer>}
    </div>
  </section></div>,document.body);
}

/** Start the room's race, or join or leave the one counting down. */
function RaceSetup({close,pointToPoint,length,at}:{close:()=>void;pointToPoint:boolean;length:number;at:number}){
  const units=useUnits(s=>s.units);
  const race=useGame(g=>g.race),raceAction=useGame(g=>g.raceAction),myId=useGame(g=>g.myId);
  const options=raceDistances(length,!pointToPoint,units,at);
  const [pick,setPick]=useState(0),distance=options[Math.min(pick,options.length-1)]?.m,[tt,setTt]=useState(false);
  const inRace=!!race?.entrants.some(e=>e.id===myId&&e.finishMs===undefined),open=!race||race.phase==="done",need=useRaceNeed();
  // Not able to race (raceAccess.ts): why, and no start or join.
  const text=need&&!inRace?RACE_NEED_TEXT[need]:open?(options.length?`Everyone here can join in the next 15 seconds, and the pack races too. Measured power is checked.${tt?" A time trial: no one drafts.":""}`:"Not enough road left for a race."):
    race!.phase==="countdown"?(inRace?(race!.event&&!race!.quick?`You're in: it starts at ${new Date(race!.startAt-liveRef.serverOffset).toLocaleTimeString(undefined,{hour:"2-digit",minute:"2-digit"})}.`:"You're in: it starts in a few seconds."):"A race is starting: join now."):
    inRace?"You're racing.":"A race is on: start the next one when it's done.";
  return <div className="ride-together race-setup">
    <span><b>Race</b><small>{text}</small></span>
    {open&&!need&&options.length>0&&<><select aria-label="Race distance" value={Math.min(pick,options.length-1)} onChange={e=>setPick(Number(e.target.value))}>{options.map((o,i)=><option key={o.label} value={i}>{o.label}</option>)}</select>
      <label className="control-check race-tt"><input type="checkbox" checked={tt} onChange={e=>setTt(e.target.checked)}/> Time trial</label>
      <button type="button" className="setup-text-button" onClick={()=>{if(distance){raceAction("start",distance,tt);close();}}}>{tt?"Start a time trial":"Start a race"}</button></>}
    {!open&&!need&&race!.phase==="countdown"&&!inRace&&<button type="button" className="setup-text-button" onClick={()=>{raceAction("join");close();}}>Join the race</button>}
    {!open&&inRace&&<button type="button" className="setup-text-button" onClick={()=>raceAction("leave")}>Leave the race</button>}
  </div>;
}

/** "Thu" for a planned workout's local date ("2026-10-01T00:00:00"). */
function weekday(date:string){const [y,m,d]=date.slice(0,10).split("-").map(Number);return new Date(y,m-1,d).toLocaleDateString(undefined,{weekday:"short"});}
