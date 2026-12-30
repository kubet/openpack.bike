// HUD overlay: live stats, nearby riders, minimap, grade profile. Pure DOM/React.
// Reads from the zustand store which the Game updates ~10×/s.

import {rideOnsLine} from "../rideOns";
import { useCoachState, type CoachState } from "../liveCoach";
import {OTHER_TAB} from "../ble/tabLock";
import { RideCue } from "./RideCue";
import { StartHint } from "./StartHint";
import {fetchFitness,fetchTodayRides} from "../accountAnalysis";
import {bestsLine,powerBests} from "../powerBests";
import {listSavedRides} from "../world/savedRides";
import { useShallow } from "zustand/react/shallow";
import { useGame } from "../store";
import { GROUP_NEEDS_ACCOUNT } from "@shared/protocol";
import { useAccount } from "../account";
import { weekLine, weekRidden } from "../weekGoal";
import { raceDistanceLabel, racePlace, raceTime } from "../raceStandings";
import { HudFieldRow } from "./HudFields";
import { VoiceCues } from "./VoiceCues";
import { distance, distanceUnit, fmtClimb, fmtDistance, fmtSpeed, speed, speedUnit, useUnits } from "../units";
import { Minimap } from "./Minimap";
import { GradeProfile } from "./GradeProfile";
import { DebugPanel } from "./DebugPanel";
import { DebugPerf } from "./DebugPerf";
import { SegmentBanner } from "./SegmentBanner";
import { RiderDialog } from "./RiderDialog";
import { AccountDialog } from "./AccountDialog";
import { MiniRideAuto, miniViewOpen } from "./MiniRideWindow";
import { useApplyRidePlan } from "../ridePlanApply";
import { WorkoutPanel } from "./WorkoutPanel";
import { rideSession, useWorkout } from "../workoutPlayer";
import { PhoneLinkDialog } from "./PhoneLink";
import { PowerFire } from "./PowerFire";
import { useHud } from "../hudPrefs";
import { useSimpleRide } from "../renderQuality";
import { RacePanel } from "./RacePanel";
import { checkEffort, MIN_MEASURED_S } from "@shared/honesty";
/** A ride measured as the account counts one (backend minMeasuredShare): its pedalled seconds' share on a trainer or power meter. */
const MEASURED_SHARE = .9;
/** A summary lists this many segments' lines at most (a long ride's seven fold into one). */
const SEGMENT_LINES = 3;
import { stopRemoteLink } from "../remoteLink";
import { NearbyRiders } from "./NearbyRiders";
import { getMap } from "../mapClient";
import { useCallback, useRef, useEffect, useMemo, useState } from "react";
import { currentRecording } from "../rideRecorder";
import { rideXpFrom } from "../rideXp";
import {DeviceDialog} from "./DeviceConnections";
import {selectedTelemetry,useSensors} from "../ble/state";
import {minutesBand,track} from "../umami";
import {liveRef} from "../store";
import {freshMetric} from "../rideEffort";
import {Link,useNavigate} from "react-router-dom";
import {focusRideCanvas,TOUCH_ONLY} from "../input";
import { TouchControls } from "./TouchControls";
import {RideMenu} from "./RideMenu";
import {RidePhotos} from "./RidePhotos";
import {mapTitle} from "../world/routeList";
import {takePhoto} from "../ridePhotos";
import { POWER_WORDS, ridePower } from "../ridePower";
import {formatRideTime,saveCurrentRide,useRideSave} from "./RideSave";
import {RIDE_LOG_MIN_DISTANCE,logRide,readRideLog} from "../world/rideLog";
import { mergeRides, todayPick } from "../todayPick";
import { pickPref } from "../todayPickState";
import type {DeviceRole} from "../ble/types";
import {lapClock} from "../segmentBoards";
import {rankWords,rideSegments} from "../segmentRecords";
import { POWER_ZONES, powerZone } from "../rideAnalysis";

/** Trainer states the rider needs to see (the rest, auto gears, the route's grade, coasting, show in Menu → Setup). */
const TRAINER_ATTENTION=/waiting|stale|lost|spin back up|shift up|released/i;

export function Hud() {
  const navigate=useNavigate();
  const [devicesOpen,setDevicesOpen]=useState(false);
  const [menuOpen,setMenuOpen]=useState(false),[setupRole,setSetupRole]=useState<DeviceRole>("power"),returnToMenu=useRef(false);
  // The fields the HUD shows (not `readings`: every sensor notification would redraw it).
  const sensorState=useSensors(useShallow(s=>({controlLive:s.controlLive,controlError:s.controlError,controlMode:s.controlMode,controlPreference:s.controlPreference,devices:s.devices,gear:s.gear,mode:s.mode,reconnecting:s.reconnecting,lost:s.lost,resistance:s.resistance,sources:s.sources})));
  // A basic trainer's power, estimated from wheel speed, is labelled so.
  const estimatedPower=sensorState.mode==="trainer"&&!!sensorState.devices.find(d=>d.id===sensorState.sources.power)?.estimated;
  const myV = useGame((s) => s.myV);
  const units = useUnits(s => s.units), simple = useSimpleRide(), hud = useHud(), power = useGame((s) => hud.power === "3s" ? s.myPower3s : s.myPower);
  // The power zone: the 3 s power against an FTP the rider set (none on the keyboard: game watts).
  const power3s = useGame(s => s.myPower3s), zoneFtp = useGame(s => s.myFtp), zoneFtpSet = useGame(s => s.myFtpSet);
  const zonesOn = zoneFtpSet && liveRef.inputSource !== "keyboard", zone = zonesOn && power3s > 0 ? powerZone(power3s, zoneFtp) : 0;
  const draftShare = useGame((s) => s.myDraftShare);
  // The free ride's state (the live coach's, liveCoach.ts): its word under the power, and its band.
  const coachState = useCoachState(s => s.state);
  const myS=useGame(s=>s.myS);
  const rideTime=useGame(s=>s.rideTime),rideDistance=useGame(s=>s.rideDistance),rideClimb=useGame(s=>s.rideClimb),reserve=useGame(s=>s.myReserve);
  // Sprint reserve: only while it is in use or refilling, so a steady ride shows nothing extra.
  const showReserve=sensorState.mode!=="trainer"&&(liveRef.attacking||reserve<.99);
  const map=getMap();
  const complete=map.closed===false && myS>=map.length-.05;
  // The ride's ride ons, in a line: who they came from (three names, then how many more), how many given.
  const rideOnsFrom=useGame(s=>s.rideOnsFrom),rideOnsGiven=useGame(s=>s.rideOnsGiven);
  const rideOnsSaid=rideOnsLine(rideOnsFrom,rideOnsGiven);
  const summaryOpen=useGame(s=>s.summaryOpen),rideEnergy=useGame(s=>s.rideEnergy),rideMaxSpeed=useGame(s=>s.rideMaxSpeed),rideLaps=useGame(s=>s.rideLaps),rideBestLapMs=useGame(s=>s.rideBestLapMs);
  const showSummary=complete||summaryOpen;
  // Status only when it needs the rider: a power signal lost (one line), resistance that should be
  // on and isn't (not when the rider switched ride feel off or rides the keyboard, nor at the
  // finish or the summary, where the ride lets the trainer go).
  const powerHint=sensorState.mode==="trainer"&&liveRef.inputSignal!=="live";
  const reason=sensorState.controlLive?.reason??"";
  const resistanceNeeds=sensorState.resistance==="error"||sensorState.resistance==="enabling"
    ||(sensorState.resistance==="off"&&sensorState.mode==="trainer"&&sensorState.controlPreference!=="off"&&!showSummary)
    ||(sensorState.resistance==="on"&&TRAINER_ATTENTION.test(reason)&&!(powerHint&&/waiting|stale|lost/i.test(reason)));
  // The finish line, as a photo (not spaced out like the other moments: it's the one riders want).
  useEffect(()=>{if(complete)void takePhoto("Finish");},[complete]);
  // The honest-numbers check of this ride, when the summary opens.
  // The races this ride: how each went. Its segments: each once, its best time and medal.
  const races=useMemo(()=>showSummary?currentRecording()?.races?.slice()??[]:[],[showSummary]);
  // (An effort the room settles after the summary opened, its line crossed as the route ended, joins it.)
  const lastSegmentTime=useGame(s=>s.lastSegmentTime);
  const segments=useMemo(()=>showSummary?rideSegments(currentRecording()?.efforts??[]):[],[showSummary,lastSegmentTime]);
  // Measured as the account counts a ride: 90 % of its pedalled seconds on a trainer or power meter
  // (backend minMeasuredShare); a ride mostly on the keyboard isn't, whatever its measured minute.
  const honesty=useMemo(()=>{if(!showSummary)return null;const r=currentRecording();if(!r)return null;const pedalled=r.samples.filter(x=>(x.sp??0)>0||(x.p??0)>0),share=pedalled.length?pedalled.filter(x=>x.src?x.src!=="k":x.p!==undefined).length/pedalled.length:0;return{...checkEffort(r.samples,r.weightKg??liveRef.myWeightKg,!!r.weightChanged),estimated:!!r.estimated,powered:r.samples.some(x=>x.p!==undefined),mixed:share<MEASURED_SHARE};},[showSummary]);
  // Each ride is one entry in the local ride log: logged when its summary first shows, and brought
  // up to date (not logged again) when the rider kept riding and ends it later.
  const loggedAt=useRef<number|null>(null),summaryLogged=useRef(false);
  const rideEntry=useCallback(()=>{
    const g=useGame.getState(),rec=currentRecording(),samples=rec?.samples??[];
    // Its share of seconds on measured power; NP kept only for a measured ride (keyboard bursts in the
    // ride's NP would make it read as a hard day for tomorrow's pick, todayPick.ts).
    const measured=samples.length&&!rec?.estimated?Math.round(samples.filter(x=>x.p!==undefined).length/samples.length*100)/100:0;
    // One ride under its recording's id (the account's client id for it), ended at its last second
    // ridden: logged again as it goes on, or after a reload picks it up, it is the same ride.
    return {...(rec?.id?{id:rec.id}:{}),at:samples.at(-1)?.t??Date.now(),route:map.meta.routeId??new URLSearchParams(location.search).get("map")??safeMapName(),title:mapTitle(map,units),distance:Math.round(g.rideDistance),time:Math.round(g.rideTime),climb:Math.round(g.rideClimb),power:Math.round(ridePower({time:g.rideTime,energy:g.rideEnergy,measuredTime:g.rideMeasuredTime,measuredEnergy:g.rideMeasuredEnergy,unpoweredTime:g.rideUnpoweredTime,pedalledTime:g.ridePedalledTime,trainerPedalledTime:g.rideTrainerPedalledTime},!!rec?.estimated).watts),laps:g.rideLaps,
      ...(rideSession()?{session:rideSession()}:{}),...(g.rideNp&&measured>=MEASURED_SHARE?{np:Math.round(g.rideNp)}:{}),...(g.myFtpSet?{ftp:g.myFtp}:{}),measured};
  },[map,units]);
  // The companion's word after a measured ride (todayPick.ts, ahead 1): tomorrow's session, the pick
  // tomorrow's home page will show; one line, as the summary's others.
  const [nextPick,setNextPick]=useState<string|null>(null);
  // And a new power best, counted against the rides saved in this browser (powerBests.ts).
  const [bests,setBests]=useState<string|null>(null);
  useEffect(()=>{
    if(!showSummary){summaryLogged.current=false;setNextPick(null);setBests(null);return;}
    if(summaryLogged.current)return;
    summaryLogged.current=true;
    const g=useGame.getState(),entry=rideEntry();
    if(loggedAt.current===null)track("ride-finished",{minutes:minutesBand(g.rideTime),input:useSensors.getState().mode});
    if(logRide(entry,localStorage,loggedAt.current??undefined))loggedAt.current=entry.at;
    // From all a signed-in rider's rides, as tomorrow's home will make it (this browser's alone without).
    if(pickPref()==="on"&&(entry.measured??0)>=.5)void (useAccount.getState().status==="signedIn"?fetchTodayRides().catch(()=>null):Promise.resolve(null))
      .then(account=>setNextPick(todayPick(account?mergeRides(readRideLog(),account):readRideLog(),Date.now(),g.myFtp,!!useSensors.getState().sources.hr,1).reason));
    const rec=currentRecording();
    if(rec&&(entry.measured??0)>=.5)void Promise.all([listSavedRides(),useAccount.getState().status==="signedIn"?fetchFitness(rec.id).catch(()=>null):null])
      .then(([saved,fit])=>setBests(bestsLine(powerBests(rec,saved.filter(r=>r.id!==rec.id),fit?{rides:fit.powerRides??fit.rides,curve:fit.curveAll}:null)))).catch(()=>{});
  },[showSummary,map]);
  // A ride left without its summary (Home from the menu, a closed tab) is still a ride the companion
  // should know of: from five minutes in, its entry is kept up to date every 30 s.
  useEffect(()=>{
    const id=setInterval(()=>{if(useGame.getState().rideTime<300)return;const entry=rideEntry();if(logRide(entry,localStorage,loggedAt.current??undefined))loggedAt.current=entry.at;},30000);
    return()=>clearInterval(id);
  },[rideEntry]);
  // The summary shows the ride as it stood when it opened: a trainer still driving the rider, or the
  // rider rolling to a stop, must not change its numbers under the rider's eyes.
  const [held,setHeld]=useState<{distance:number;time:number;climb:number;energy:number;measuredTime:number;measuredEnergy:number;unpoweredTime:number;pedalledTime:number;trainerPedalledTime:number;maxSpeed:number;laps:number;bestLapMs:number;kcal:number;kcalFrom:"power"|"heart"|null}|null>(null);
  const rideKcal=useGame(s=>s.rideKcal),rideKcalFrom=useGame(s=>s.rideKcalFrom),routeBadge=useGame(s=>s.routeBadge);
  // Signed in: the XP this ride earned (its kilometres, its climbing and a route badge's, as the
  // account counts them once it has the ride) and a level reached, against the account as it stood
  // when the ride began (before a reload, for a continued ride: rideXp.ts).
  const progress=useAccount(s=>s.progress),rideStart=useGame(s=>s.rideStartTime),xpFrom=useRef<{xp:number;level:number;ride:number}|null>(null);
  // The week against the rider's goal, this ride in it once the account has it (weekGoal.ts).
  const week=useAccount(s=>s.week),weekGoalH=useGame(s=>s.myWeekGoal);
  if(progress&&xpFrom.current?.ride!==rideStart)xpFrom.current={...rideXpFrom(currentRecording()?.id,{xp:progress.xp,level:progress.level}),ride:rideStart};
  useEffect(()=>{
    if(!showSummary){setHeld(null);return;}
    const g=useGame.getState();setHeld({distance:g.rideDistance,time:g.rideTime,climb:g.rideClimb,energy:g.rideEnergy,measuredTime:g.rideMeasuredTime,measuredEnergy:g.rideMeasuredEnergy,unpoweredTime:g.rideUnpoweredTime,pedalledTime:g.ridePedalledTime,trainerPedalledTime:g.rideTrainerPedalledTime,maxSpeed:g.rideMaxSpeed,laps:g.rideLaps,bestLapMs:g.rideBestLapMs,kcal:g.rideKcal,kcalFrom:g.rideKcalFrom});
  },[showSummary]);
  const sum=held??{distance:rideDistance,time:rideTime,climb:rideClimb,energy:rideEnergy,measuredTime:useGame.getState().rideMeasuredTime,measuredEnergy:useGame.getState().rideMeasuredEnergy,unpoweredTime:useGame.getState().rideUnpoweredTime,pedalledTime:useGame.getState().ridePedalledTime,trainerPedalledTime:useGame.getState().rideTrainerPedalledTime,maxSpeed:rideMaxSpeed,laps:rideLaps,bestLapMs:rideBestLapMs,kcal:rideKcal,kcalFrom:rideKcalFrom};
  // Its average power and what it was (a wheel-speed estimate, the keyboard's, mixed or measured), one
  // rule for the summary, its photo card, the pause menu and the HUD's rows (ridePower.ts: a measured
  // ride's from its measured seconds alone; the card said 198 W beside the summary's 190, and the
  // summary "Avg power" beside the menu's "Mixed power").
  const ridden=ridePower(sum,!!(honesty?.estimated||estimatedPower)),powerLabel=POWER_WORDS[ridden.kind],avgWatts=Math.round(ridden.watts);
  // The mode chosen on the home page (a workout, a race, a group ride, a ghost), once the ride is on.
  useApplyRidePlan();
  const connected = useGame((s) => s.connected), workoutOn = useWorkout((s) => !!s.workout);
  const refusedGuest = useGame((s) => s.roomNeedsAccount && !!s.roomRefusal), signedInNow = useAccount((s) => s.status === "signedIn"), needsAccount = refusedGuest && !signedInNow;
  const [appearanceOpen, setAppearanceOpen] = useState(false), [accountOpen, setAccountOpen] = useState(false), [phoneOpen, setPhoneOpen] = useState(false);
  // The phone link ends with the ride.
  useEffect(() => () => stopRemoteLink(), []);
  const saver=useRideSave();
  // The summary saves the ride itself (one long enough to keep, as the autosave): signed in, the
  // account has it, and its XP and week show without a press of Save.
  useEffect(()=>{if(showSummary&&useGame.getState().rideDistance>=RIDE_LOG_MIN_DISTANCE&&!saver.upToDate&&!saver.saving)void saver.save();},[showSummary]);
  // Saved again here with an effort settled after it opened (a ride's efforts stay in this browser:
  // the account would only get the whole ride again).
  const segmentAtSummary=useRef<unknown>(undefined);
  useEffect(()=>{if(!showSummary){segmentAtSummary.current=undefined;return;}if(segmentAtSummary.current===undefined){segmentAtSummary.current=lastSegmentTime;return;}if(lastSegmentTime!==segmentAtSummary.current&&saver.savedAt!==undefined){segmentAtSummary.current=lastSegmentTime;void saveCurrentRide().catch(()=>{});}},[showSummary,lastSegmentTime]);
  // The ride is paused while its menu is up, and in the setup it opened (rider held, clock stopped).
  useEffect(()=>{useGame.setState({paused:menuOpen||(returnToMenu.current&&(devicesOpen||appearanceOpen||accountOpen||phoneOpen))});},[menuOpen,devicesOpen,appearanceOpen,accountOpen,phoneOpen]);
  useEffect(()=>()=>useGame.setState({paused:false}),[]);
  const openSetup=(role:DeviceRole,fromMenu=false)=>{returnToMenu.current=fromMenu;setMenuOpen(false);setAppearanceOpen(false);setSetupRole(role);setDevicesOpen(true);};
  const closeSetup=()=>{setDevicesOpen(false);if(returnToMenu.current)setMenuOpen(true);else focusRideCanvas();};
  const closeAppearance=()=>{setAppearanceOpen(false);if(returnToMenu.current)setMenuOpen(true);else focusRideCanvas();};
  const closeAccount=()=>{setAccountOpen(false);if(returnToMenu.current)setMenuOpen(true);else focusRideCanvas();};
  useEffect(()=>{
    const open=(event:Event)=>{const action=(event as CustomEvent<string>).detail;if(action==="toggle-pause"){if(document.querySelector('[role="dialog"][aria-modal="true"]:not(.ride-menu)'))return;returnToMenu.current=false;setMenuOpen(m=>{if(m)focusRideCanvas();return !m;});return;}if(action==="open-resistance")openSetup("control");if(action==="open-controllers")openSetup("controller");if(action==="open-appearance"){returnToMenu.current=false;setDevicesOpen(false);setMenuOpen(false);setAppearanceOpen(true);}};
    window.addEventListener("openpack:ride-panel",open);return()=>window.removeEventListener("openpack:ride-panel",open);
  },[]);
  // Leaving the tab pauses the ride: the world stops drawing there, so it could not ride on properly.
  useEffect(()=>{
    // A hidden tab pauses the ride, unless a trainer is measuring power: then the rider may be
    // watching something in another tab, and rides on (the mini window shows the numbers). Nor
    // while the mini view is up: keys pressed there reach the ride. It opens as the tab hides
    // (Chrome's automatic picture-in-picture), so the tab is looked at again a moment later.
    let timer=0;
    const away=()=>{if(!document.hidden||miniViewOpen()||document.querySelector('[role="dialog"][aria-modal="true"]')||useGame.getState().summaryOpen)return;if(useSensors.getState().mode==="trainer"&&freshMetric(selectedTelemetry().power,performance.now()))return;returnToMenu.current=false;setMenuOpen(true);};
    const hidden=()=>{clearTimeout(timer);if(document.hidden)timer=window.setTimeout(away,400);};
    document.addEventListener("visibilitychange",hidden);return()=>{clearTimeout(timer);document.removeEventListener("visibilitychange",hidden);};
  },[]);
  // Escape opens the ride menu (dialogs close themselves on Escape first and stop the key).
  useEffect(()=>{
    const key=(event:KeyboardEvent)=>{if(event.key!=="Escape"||event.repeat||document.querySelector('[role="dialog"][aria-modal="true"]'))return;returnToMenu.current=false;setMenuOpen(true);};
    window.addEventListener("keydown",key);return()=>window.removeEventListener("keydown",key);
  },[]);
  // End ride from the menu: its summary takes focus, so Enter or A keeps riding. The finish card does
  // not: a key held at the line (Space brakes) would press whatever took focus.
  const summaryRef=useRef<HTMLElement>(null);
  useEffect(()=>{if(summaryOpen&&!complete)requestAnimationFrame(()=>summaryRef.current?.querySelector<HTMLElement>("[data-summary-resume]")?.focus({preventScroll:true}));},[summaryOpen]);
  useEffect(() => {
    if (!appearanceOpen) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") closeAppearance(); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [appearanceOpen]);


  return (
    <div className="hud" data-summary={showSummary||undefined} style={{ "--hud-scale": hud.scale } as React.CSSProperties}>
      <div className="hud-help">
        <button type="button" className="hud-menu-button" data-controller-menu data-online={connected} onClick={()=>{returnToMenu.current=false;setDevicesOpen(false);setAppearanceOpen(false);setMenuOpen(true);}} aria-expanded={menuOpen} aria-label={`Pause · ride menu${connected?"":" (connecting)"}`} title="Pause · menu (Esc)">
          {/* Pause (it pauses, and holds the menu): not a house, which read as leaving the ride. */}
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5.5v13"/><path d="M15 5.5v13"/></svg>
        </button>
        <MiniRideAuto />
        {sensorState.reconnecting.length>0&&<div className="hud-reconnecting" role="status"><span aria-hidden="true" />{sensorState.reconnecting.join(", ")} dropped · reconnecting</div>}
        {/* Given up on in the background: said until it's back (a lost trainer would leave no load and no word). */}
        {sensorState.lost.length>0&&sensorState.reconnecting.length===0&&<div role="status"><button type="button" className="hud-reconnecting" onClick={()=>openSetup("power")}><span aria-hidden="true" />{sensorState.lost.map(l=>l.name).join(", ")} lost · <b>Reconnect</b></button></div>}
        {/* A friend's group ride refused a guest: riding alone until they sign in (then the room takes them). */}
        {needsAccount&&<div role="status"><button type="button" className="hud-reconnecting hud-needs-account" onClick={()=>{returnToMenu.current=false;setAccountOpen(true);}}><span aria-hidden="true" />{GROUP_NEEDS_ACCOUNT} <b>Sign in</b></button></div>}
      </div>
      {devicesOpen&&<DeviceDialog key={setupRole} initialRole={setupRole} close={closeSetup}/>}
      {menuOpen&&<RideMenu close={()=>{setMenuOpen(false);focusRideCanvas();}} openSetup={role=>openSetup(role,true)} openAppearance={()=>{returnToMenu.current=true;setMenuOpen(false);setAppearanceOpen(true);}} openAccount={()=>{returnToMenu.current=true;setMenuOpen(false);setAccountOpen(true);}} openPhone={()=>{returnToMenu.current=true;setMenuOpen(false);setPhoneOpen(true);}} chooseRoute={()=>navigate("/")} endRide={()=>{setMenuOpen(false);useGame.setState({summaryOpen:true});}} routeName={map.meta.name} connected={connected}/>}
      {appearanceOpen && <RiderDialog close={closeAppearance} />}
      {accountOpen && <AccountDialog close={closeAccount} />}
      {phoneOpen && <PhoneLinkDialog close={()=>{setPhoneOpen(false);if(returnToMenu.current)setMenuOpen(true);else focusRideCanvas();}} />}

      {hud.map && !simple && <Minimap />}
      {hud.riders && <NearbyRiders />}
      <RacePanel />
      <VoiceCues />
      <WorkoutPanel />
      <RideCue />
      <StartHint />
      {/* A workout takes the bottom of the screen: its effort is the trainer's, not the road's. */}
      {hud.profile && !workoutOn && <GradeProfile />}
      {TOUCH_ONLY && sensorState.mode !== "trainer" && !showSummary && <TouchControls />}
      <DebugPanel />
      <DebugPerf />
      <SegmentBanner />
      {showSummary && <section ref={summaryRef} className="route-complete" role="status" aria-label={complete?"Route complete":"Ride summary"}>
        <span className="route-complete-kicker op-mono">{mapTitle(map,units)}</span>
        <strong>{complete?"ROUTE COMPLETE":"RIDE SUMMARY"}</strong>
        <div className="route-complete-stats op-mono">
          <span><i>DISTANCE</i><b>{fmtDistance(sum.distance,units)}</b></span>
          <span><i>MOVING TIME</i><b>{formatRideTime(sum.time)}</b></span>
          <span><i>CLIMBED</i><b>{fmtClimb(sum.climb,units)}</b></span>
          <span><i>AVG SPEED</i><b>{fmtSpeed(sum.time>0?sum.distance/sum.time:0,units)}</b></span>
          <span><i>{powerLabel.toUpperCase()}</i><b>{avgWatts} W</b></span>
          {/* (No best of a lap not ridden round from the line: a continued ride's first, a jump's.) */}
          {sum.laps>0?<span><i>{sum.bestLapMs>0?"LAPS · BEST":"LAPS"}</i><b>{sum.laps}{sum.bestLapMs>0&&<> · {lapClock(sum.bestLapMs)}</>}</b></span>:<span><i>TOP SPEED</i><b>{fmtSpeed(sum.maxSpeed,units)}</b></span>}
        </div>
        {sum.kcalFrom&&sum.kcal>=1&&<p className="ride-kcal op-mono">≈ {Math.round(sum.kcal).toLocaleString()} kcal burned <small>· estimated from your {sum.kcalFrom==="heart"?"heart rate":estimatedPower?"estimated power":"power"}</small></p>}
        {races.map(r=><p key={r.at} className="ride-kcal op-mono">{r.tt?"Time trial":"Race"} {raceDistanceLabel(r.distance,map.length,map.closed!==false,units)} · {racePlace(r)} · {raceTime(r.timeMs)}</p>)}
        {/* A ride over many segments: the medalled ones (three at most) and one line for all, not a line each. */}
        {(segments.length>SEGMENT_LINES?segments.filter(seg=>seg.rank).slice(0,SEGMENT_LINES):segments).map(seg=><p key={seg.id} className="ride-kcal op-mono" data-segment-rank={seg.rank||undefined}>{seg.name}{seg.count>1?` ×${seg.count} · best`:" ·"} {lapClock(seg.bestMs)}{rankWords(seg.rank)?` · ${rankWords(seg.rank)}`:""}</p>)}
        {segments.length>SEGMENT_LINES&&<p className="ride-kcal op-mono" data-segments>{segments.length} segments ridden{(n=>n?` · ${n} personal record${n>1?"s":""}`:"")(segments.filter(seg=>seg.rank===1).length)}</p>}
        {saver.account==="synced"&&progress&&xpFrom.current&&progress.xp>xpFrom.current.xp&&<p className="ride-kcal op-mono" data-xp>+{(progress.xp-xpFrom.current.xp).toLocaleString()} XP · {progress.level>xpFrom.current.level?`level ${progress.level} reached`:progress.nextLevelXp?`${(progress.nextLevelXp-progress.xp).toLocaleString()} to level ${progress.level+1}`:"top level"}</p>}
        {saver.account==="synced"&&weekGoalH!==null&&<p className="ride-kcal op-mono" data-week>This week · {weekLine(weekRidden(week),weekGoalH)}</p>}
        {routeBadge&&<p className="ride-kcal op-mono" data-route-badge>✓ Route badge · first time ridden whole</p>}
        {bests&&<p className="ride-kcal op-mono" data-bests>{bests}</p>}
        {rideOnsSaid&&<p className="ride-kcal op-mono" data-rideons>{rideOnsSaid}</p>}
        {nextPick&&<p className="ride-kcal op-mono" data-next-pick>{nextPick}</p>}
        {honesty&&<p className="ride-honesty" data-state={honesty.estimated||(honesty.powered&&honesty.mixed)?"none":honesty.verified?"ok":honesty.measured?"flagged":"none"}>{honesty.estimated?"Power estimated from wheel speed, so this ride isn't verified.":honesty.powered&&honesty.mixed?"Partly keyboard power, so this ride isn't verified (it needs 90 % of its riding on a trainer or power meter).":honesty.verified?"✓ Honest numbers: measured power, all within what riders hold.":honesty.measured?`Not verified: ${honesty.flags[0].detail}${honesty.flags.length>1?` (+${honesty.flags.length-1} more)`:""}`:honesty.powered?`Too short to check the numbers: they're judged after ${MIN_MEASURED_S>=120?`${Math.round(MIN_MEASURED_S/60)} minutes`:"a minute"} of measured power.`:"Keyboard power isn't measured, so this ride isn't verified."}</p>}
        <div className="route-complete-save">
          <button type="button" className="setup-text-button" data-saved={saver.upToDate} onClick={saver.save} disabled={!saver.canSave||saver.saving}>{saver.saving?"Saving…":saver.upToDate?"✓ Saved in this browser":"Save ride"}</button>
          <button type="button" className="setup-text-button" onClick={saver.download} disabled={!saver.canDownload}>Download .FIT</button>
          <button type="button" className="setup-text-button" onClick={saver.toGarmin} disabled={!saver.canDownload} title="Downloads the .FIT and opens Garmin Connect's import page: choose the file there">Garmin Connect ↗</button>
        </div>
        {saver.error&&<p className="ride-save-note" role="alert" data-error="true">{saver.error}</p>}
        <RidePhotos title={mapTitle(map,units)} kicker={`${complete?"Finish":"Ride"} · ${new Date().toLocaleDateString(undefined,{day:"numeric",month:"short",year:"numeric"})}`}
          stats={[{label:"Distance",value:fmtDistance(sum.distance,units)},{label:"Moving time",value:formatRideTime(sum.time)},{label:"Climbed",value:fmtClimb(sum.climb,units)},
            {label:"Avg speed",value:fmtSpeed(sum.time>0?sum.distance/sum.time:0,units)},{label:powerLabel,value:`${avgWatts} W`},
            sum.kcalFrom&&sum.kcal>=1?{label:"Calories",value:`${Math.round(sum.kcal)} kcal`}:sum.laps>0?{label:"Laps",value:String(sum.laps)}:{label:"Top speed",value:fmtSpeed(sum.maxSpeed,units)}]}
          note={honesty?.verified&&!honesty.estimated&&!honesty.mixed?"✓ Honest numbers: measured power":undefined}/>
        <div className="route-complete-actions">
          {!complete&&<button type="button" className="setup-primary" data-summary-resume onClick={()=>{useGame.setState({summaryOpen:false});focusRideCanvas();}}>Keep riding</button>}
          <button type="button" className={complete?"setup-primary":"setup-text-button"} onClick={()=>{const url=new URL(location.href);url.searchParams.set("restart",String(Date.now()));url.searchParams.delete("resume");navigate(url.pathname+url.search);}}>Ride again</button>
          <Link className="setup-text-button" to="/">Choose a route</Link>
        </div>
      </section>}

      <div className="hud-ride-stats">
        <div className="ride-stat ride-stat-main">
          <span className="label">SPEED</span>
          <span className="value">{speed(myV, units).toFixed(1)}</span>
          <span className="unit">{speedUnit(units)}</span>
        </div>
        <div className="ride-stat">
          {/* The power zone (as MyWhoosh shows it, and as the ride page counts time in it): the 3 s
              power against the rider's own FTP; none on the keyboard (game watts) or without an FTP. */}
          <span className="label">{estimatedPower ? "EST. POWER" : hud.power === "3s" ? "3S POWER" : "POWER"}{zone>0&&<span className="ride-zone" data-zone={zone} title={`Zone ${zone} · ${POWER_ZONES[zone-1].name} · FTP ${zoneFtp} W`}>Z{zone}</span>}</span>
          {/* Green in a draft; on fire when going hard. */}
          <PowerFire><span className="value" data-draft={draftShare>.05||undefined}>{Math.round(power)}</span></PowerFire>
          <span className="unit">W</span>
        </div>
        {coachState&&<div className="ride-stat hud-coach" data-state={coachState.kind} title={`Coach: ${coachState.why}`} aria-label={`Coach: ${COACH_WORDS[coachState.kind].toLowerCase()}, ${coachState.why}`}>
          <span className="value">{COACH_WORDS[coachState.kind]}</span>
          <span className="unit">{coachState.kind==="recover"?"easy":coachState.spin?"spin up":`${coachState.lo}–${coachState.hi} W`}</span>
        </div>}
        {showReserve&&<div className="ride-reserve" data-state={liveRef.attacking?"attack":reserve<.15?"low":"refill"} role="meter" aria-label="Sprint reserve" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(reserve*100)}>
          <span className="ride-reserve-label">{liveRef.attacking?"ATTACK":"SPRINT"}</span>
          <span className="ride-reserve-track"><span style={{width:`${Math.round(reserve*100)}%`}}/></span>
        </div>}
        {/* The rows the rider picked (Menu → HUD → Numbers), in their order; heart rate once there is one
            (a strap, a watch, a trainer that reports it), not a dash all ride. */}
        {hud.fields.filter(field=>field!=="hr"||sensorState.sources.hr).map(field=><HudFieldRow key={field} field={field}/>)}
        {powerHint&&<p className="device-hint">{liveRef.inputSignal==="stale"?"Power signal lost — waiting for fresh data":"Waiting for power data"}</p>}
        {/* The virtual gear, as a number like the others (with where it sits in the range under it), only
            for a rider who chose to shift (Setup → Resistance → Gears): auto gears look after
            themselves. Shifting is the controller's or [ and ] (the owner's: no on-screen buttons). */}
        {sensorState.controlMode==="gears"&&sensorState.controlPreference==="gears"&&<div className="ride-stat hud-gears" data-gear={sensorState.gear} style={{"--gear-at":((sensorState.gear-1)/23).toFixed(3)} as React.CSSProperties}>
          <span className="label">GEAR</span>
          <span className="value">{sensorState.gear}</span>
        </div>}
        {/* The trainer only speaks up when something needs the rider: an error, a lost signal, a spin-up. */}
        {sensorState.sources.control&&resistanceNeeds&&<button className="hud-resistance" data-state={sensorState.resistance} onClick={()=>openSetup("control")}><strong>{sensorState.resistance==="error"?sensorState.controlError===OTHER_TAB?"Trainer in another tab":"Resistance error":sensorState.resistance==="enabling"?"Connecting trainer…":sensorState.resistance==="on"?sensorState.controlLive?.reason:"Resistance off"}</strong><small>{sensorState.resistance==="on"?"Ride feel settings":"Open ride feel settings"}</small></button>}
        {/* Time and distance, as big as the rest (the owner's: no small print): the climbing is the grade
            card's (the hill on or ahead, the height left), and the ride's whole climb its summary's. */}
        <div className="ride-stat" data-field="time"><span className="label">TIME</span><span className="value">{formatRideTime(rideTime)}</span><span className="unit"/></div>
        <div className="ride-stat" data-field="distance"><span className="label">DISTANCE</span><span className="value">{distance(rideDistance,units).toFixed(2)}</span><span className="unit">{distanceUnit(units)}</span></div>
      </div>
    </div>
  );
}

function safeMapName(): string {
  try {
    return getMap().meta.name;
  } catch {
    return "Loading…";
  }
}




/** The coach's state as the HUD says it: the word (its colour only repeats it). */
const COACH_WORDS: Record<CoachState["kind"], string> = { harder: "HARDER", hold: "HOLD", easier: "EASIER", recover: "RECOVER" };
