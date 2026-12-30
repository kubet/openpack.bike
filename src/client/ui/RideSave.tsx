// Save the ride to this browser and download it as a .FIT file: from the pause menu and the ride
// summary. The browser keeps the ride until it is continued or deleted; signed in, the account
// keeps it too (for the plan's window), so it is there on any device.
import {useState} from "react";
import {rideSession,workoutSnapshot} from "../workoutPlayer";
import {useGame} from "../store";
import {getMap} from "../mapClient";
import {currentRecording,type SavedRide} from "../rideRecorder";
import {putSavedRide,downloadFit} from "../world/savedRides";

/** Garmin Connect's page for importing an activity file. */
const GARMIN_IMPORT="https://connect.garmin.com/modern/import-data";
import {RIDE_LOG_MIN_DISTANCE} from "../world/rideLog";
import {syncRide,useAccount} from "../account";

/** Moving time as m:ss, or h:mm:ss from the first hour. */
export function formatRideTime(seconds: number): string {
  const total = Math.floor(seconds), h = Math.floor(total / 3600), m = Math.floor(total / 60) % 60, sec = total % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

/** Writes the ride so far to this browser (the same entry each time) and returns it; null when
 *  nothing has been recorded. Throws when the browser can't store it. */
export async function saveCurrentRide():Promise<SavedRide|null>{
  const r=currentRecording();if(!r||!r.samples.length)return null;
  // Whose ride it is: the account it is first saved on (rideRecorder's owner).
  const account=useAccount.getState();if(!r.owner&&account.status==="signedIn"&&account.user)r.owner=account.user.id;
  const map=getMap(),s=useGame.getState().myS,savedAt=Date.now();
  // The workout under way goes with it (a reload picks it up at its step).
  const workout=workoutSnapshot(),session=rideSession();
  const ride:SavedRide={...r,samples:r.samples.slice(),events:r.events.slice(),savedAt,s,routeLength:map.length,closed:map.closed!==false,finished:map.closed===false&&s>=map.length-.05,stats:rideStats(),workout,...(session?{session}:{})};
  await putSavedRide(ride);r.savedAt=savedAt;
  return ride;
}

function rideStats(){
  const g=useGame.getState();
  return {distance:g.rideDistance,time:g.rideTime,climb:g.rideClimb,energy:g.rideEnergy,measuredTime:g.rideMeasuredTime,measuredEnergy:g.rideMeasuredEnergy,unpoweredTime:g.rideUnpoweredTime,pedalledTime:g.ridePedalledTime,trainerPedalledTime:g.rideTrainerPedalledTime,maxSpeed:g.rideMaxSpeed,laps:g.rideLaps,bestLapMs:g.rideBestLapMs,...(g.rideKcal>0?{kcal:Math.round(g.rideKcal),...(g.rideKcalFrom?{kcalFrom:g.rideKcalFrom}:{})}:{}),...(g.rideMeasured>0?{measured:Math.round(g.rideMeasured)}:{})};
}

export function useRideSave(){
  const [status,setStatus]=useState<{saving:boolean;error:string;savedAt?:number;account?:"synced"|string}>(()=>({saving:false,error:"",savedAt:currentRecording()?.savedAt}));
  // Re-read on each HUD tick so "saved" turns into "save again" once the ride has moved on.
  useGame(s=>s.rideDistance);
  const recording=currentRecording(),samples=recording?.samples.length??0,last=recording?.samples[samples-1];
  const upToDate=!!status.savedAt&&!!last&&last.t<=status.savedAt;
  /** Resolves true once the ride is in this browser. */
  const save=async():Promise<boolean>=>{
    if(!currentRecording()?.samples.length||status.saving)return false;
    setStatus(v=>({...v,saving:true,error:""}));
    try{
      const ride=(await saveCurrentRide())!,savedAt=ride.savedAt;setStatus({saving:false,error:"",savedAt});
      // Signed in, the account keeps it too; the browser copy is already safe.
      if(useAccount.getState().status==="signedIn")syncRide(ride).then(problem=>setStatus(v=>v.savedAt===savedAt?{...v,account:problem??"synced"}:v));
      return true;
    }
    catch(error){setStatus(v=>({...v,saving:false,error:error instanceof Error?error.message:"This browser could not save the ride."}));return false;}
  };
  const download=()=>{
    const r=currentRecording();if(!r||r.samples.length<2)return;
    try{downloadFit({title:r.title,samples:r.samples,events:r.events,stats:rideStats()});}
    catch(error){setStatus(v=>({...v,error:error instanceof Error?error.message:"The .FIT file could not be written."}));}
  };
  /** Garmin Connect takes rides only from partner apps directly (its program is closed to new ones),
   *  so: the .FIT to Downloads, and Garmin's import page opened to pick it (one step, not five). */
  const toGarmin=()=>{window.open(GARMIN_IMPORT,"_blank","noopener");download();};
  // Worth keeping when leaving: a real ride with progress since its last save.
  const unsaved=samples>0&&!upToDate&&useGame.getState().rideDistance>=RIDE_LOG_MIN_DISTANCE;
  return {save,download,toGarmin,saving:status.saving,error:status.error,savedAt:status.savedAt,upToDate,unsaved,canSave:samples>0,canDownload:samples>1,
    /** "synced" once the account has the latest save, else why it could not; undefined signed out or still sending. */
    account:status.account};
}

/** "just now", "4 min ago", or the time of day. */
export function savedWhen(at:number,now=Date.now()){
  const minutes=Math.floor((now-at)/60000);
  return minutes<1?"just now":minutes<60?`${minutes} min ago`:new Date(at).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"});
}
