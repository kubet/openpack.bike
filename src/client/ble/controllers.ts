import {create} from "zustand";
import type {ControllerPacket} from "./types";
import {OBC_ACTIONS} from "./openBikeControl";
export const CONTROL_ACTIONS=["shift-up","shift-down","steer-left","steer-right","brake","attack","confirm","back","menu","up","down","nav-left","nav-right","celebrate","increase-power","decrease-power","open-resistance","open-controllers","open-appearance","choose-route","gear-set","photo","say-numbers","mini-view","ride-on","none"] as const;
export type ControlAction=typeof CONTROL_ACTIONS[number];
export const DEFAULT_MAPPING:Record<string,ControlAction>={"key-KeyP":"photo","key-KeyI":"say-numbers","key-KeyM":"mini-view","key-KeyR":"ride-on",plus:"shift-up",minus:"shift-down","shift-up":"shift-up","shift-down":"shift-down","key-BracketRight":"shift-up","key-BracketLeft":"shift-down","pad-7":"attack",left:"steer-left",right:"steer-right",up:"up",down:"down",a:"confirm",b:"back",y:"menu",z:"celebrate",menu:"menu",celebrate:"celebrate",...Object.fromEntries(Object.entries(OBC_ACTIONS).map(([id,action])=>[`obc-${id}`,action]))};
/** Buttons a rider taught by pressing them: any gamepad button (`pad-N`) and any key (`key-<code>`). */
const LEARNED=/^(pad-\d{1,2}|key-[A-Za-z0-9]{1,24})$/;
const mappable=(button:string)=>Object.hasOwn(DEFAULT_MAPPING,button)||LEARNED.test(button);
function savedMapping():Record<string,ControlAction>{
  const mapping={...DEFAULT_MAPPING};
  try{const value=JSON.parse(localStorage.getItem("op:controllerMap")??"{}");for(const [key,v] of Object.entries(value))if(mappable(key)&&CONTROL_ACTIONS.includes(v as ControlAction))mapping[key]=v as ControlAction;}catch{}
  return mapping;
}
interface Entry {packet:ControllerPacket;seenAt:number;expiresAfter:number}
function savedOptions(){try{const v=JSON.parse(localStorage.getItem("op:controllerOptions")??"{}");return {steering:v.steering!==false,repeatNavigation:v.repeatNavigation!==false};}catch{return {steering:true,repeatNavigation:true};}}
const click2Edges=new Map<string,{id:string;at:number}>();
const subscribers=new Set<(action:ControlAction,value?:number)=>void>();
const buttonInterceptors=new Set<(button:string,packet:ControllerPacket)=>boolean>();
export const useControllers=create<{entries:Record<string,Entry>;mapping:Record<string,ControlAction>;lastAction:string;testing:boolean;steering:boolean;repeatNavigation:boolean;setTesting:(testing:boolean)=>void;setOption:(key:"steering"|"repeatNavigation",value:boolean)=>void;resetMapping:()=>void;setMapping:(button:string,action:ControlAction)=>void}>(set=>({
  entries:{},mapping:savedMapping(),lastAction:"",testing:false,...savedOptions(),
  setTesting:testing=>set({testing}),
  setOption:(key,value)=>set(state=>{const next={steering:state.steering,repeatNavigation:state.repeatNavigation,[key]:value};try{localStorage.setItem("op:controllerOptions",JSON.stringify(next));}catch{}return next;}),
  resetMapping:()=>{try{localStorage.removeItem("op:controllerMap");}catch{}set({mapping:{...DEFAULT_MAPPING}});},
  setMapping:(button,action)=>set(state=>{if(!mappable(button)||!CONTROL_ACTIONS.includes(action))return state;const mapping={...state.mapping,[button]:action};try{localStorage.setItem("op:controllerMap",JSON.stringify(mapping));}catch{}return {mapping};}),
}));
/** Learning a binding: the next pressed button goes here first (before menu navigation), once. */
let learner:((button:string)=>void)|null=null;
export function learnNextButton(callback:((button:string)=>void)|null){learner=callback;}
export function isLearning(){return learner!==null;}
export function onControllerAction(callback:(action:ControlAction,value?:number)=>void){subscribers.add(callback);return()=>{subscribers.delete(callback);};}
export function onControllerButton(callback:(button:string,packet:ControllerPacket)=>boolean){buttonInterceptors.add(callback);return()=>{buttonInterceptors.delete(callback);};}
export function fixedMenuBinding(button:string):ControlAction|undefined{
  const action=DEFAULT_MAPPING[button];return ["confirm","back","menu","up","down","nav-left","nav-right","steer-left","steer-right"].includes(action)?action:undefined;
}
function action(action:ControlAction,value?:number,testFrame=false){if(action==="none")return;useControllers.setState({lastAction:action});if(testFrame){if(action==="menu")useControllers.getState().setTesting(false);return;}for(const fn of subscribers)fn(action,value);}
export function controllerPacket(id:string,packet:ControllerPacket,now=performance.now(),expiresAfter=2500){
  const state=useControllers.getState(),previous=state.entries[id];
  for(const button of packet.buttons)if(!previous||now-previous.seenAt>previous.expiresAfter||!previous.packet.buttons.includes(button)){
    if(packet.model==="Click 2"){
      const last=click2Edges.get(button);
      // Both pods can relay the same physical press. Suppress only cross-pod
      // copies; rapid release/repress events from one pod remain responsive.
      if(last&&last.id!==id&&now>=last.at&&now-last.at<75)continue;
      click2Edges.set(button,{id,at:now});
    }
    if(learner){const take=learner;learner=null;take(button);continue;}
    const testFrame=state.testing||useControllers.getState().testing;
    if(testFrame&&fixedMenuBinding(button)==="menu")useControllers.getState().setTesting(false);
    if(!testFrame&&[...buttonInterceptors].some(fn=>fn(button,packet)))continue;
    const mapped=state.mapping[button]??"none";
    action(mapped,undefined,testFrame);
    if((mapped==="shift-up"||mapped==="shift-down")&&expiresAfter===Infinity){shiftHeld.set(mapped,{since:now,next:now+SHIFT_HOLD_MS});watchShiftHold();}
  }
  if(packet.gear!==undefined)action("gear-set",packet.gear,state.testing||useControllers.getState().testing);
  useControllers.setState(state=>({entries:{...state.entries,[id]:{packet,seenAt:now,expiresAfter}}}));
}
export function controllerHeartbeat(id:string,now=performance.now()){useControllers.setState(state=>state.entries[id]?{entries:{...state.entries,[id]:{...state.entries[id],seenAt:now}}}:state);}
export function controllerDisconnected(id:string){for(const [key,event] of click2Edges)if(event.id===id)click2Edges.delete(key);useControllers.setState(state=>{const entries={...state.entries};delete entries[id];return {entries};});}
export function controllerInput(now=performance.now()){
  let steer=0,brake=0;const state=useControllers.getState();
  if(state.testing)return {steer:0,brake:0};
  for(const entry of Object.values(state.entries)){
    if(now-entry.seenAt>entry.expiresAfter)continue;steer+=entry.packet.steer;brake=Math.max(brake,entry.packet.brake);
    for(const button of entry.packet.buttons){const action=state.mapping[button],value=entry.packet.values?.[button]??1;if(action==="steer-left")steer-=value;if(action==="steer-right")steer+=value;if(action==="brake")brake=Math.max(brake,value);}
  }return {steer:state.steering?Math.max(-1,Math.min(1,steer)):0,brake};
}
/** Attack held on a controller (the keyboard's Shift is the input's own). */
export function controllerAttack(now=performance.now()):boolean{return heldControllerActions(now).has("attack");}

/** Holding a shift button keeps shifting (after HOLD_MS, every REPEAT_MS), on sources that report
 *  release reliably: gamepads and keys (their entries never expire). A Bluetooth button whose
 *  release packet went missing must not run the gears away. */
const SHIFT_HOLD_MS=400,SHIFT_REPEAT_MS=180;
let shiftTimer:ReturnType<typeof setInterval>|null=null;
const shiftHeld=new Map<ControlAction,{since:number;next:number}>();
function watchShiftHold(){
  if(shiftTimer)return;
  shiftTimer=setInterval(()=>{
    const now=performance.now(),state=useControllers.getState(),held=new Set<ControlAction>();
    if(!state.testing)for(const {packet,expiresAfter} of Object.values(state.entries))if(expiresAfter===Infinity)for(const key of packet.buttons){const a=state.mapping[key];if(a==="shift-up"||a==="shift-down")held.add(a);}
    for(const a of [...shiftHeld.keys()])if(!held.has(a))shiftHeld.delete(a);
    for(const a of held){const h=shiftHeld.get(a);if(!h)shiftHeld.set(a,{since:now,next:now+SHIFT_HOLD_MS});else if(now>=h.next){h.next=now+SHIFT_REPEAT_MS;action(a);}}
    if(!held.size&&shiftTimer){clearInterval(shiftTimer);shiftTimer=null;}
  },40);
}

export function heldControllerActions(now=performance.now(),menu=false):Set<ControlAction>{
  const state=useControllers.getState(),actions=new Set<ControlAction>();if(state.testing)return actions;
  for(const {packet,seenAt,expiresAfter} of Object.values(state.entries))if(now-seenAt<=expiresAfter){
    for(const key of packet.buttons){const action=menu?fixedMenuBinding(key)??state.mapping[key]:state.mapping[key];if(action&&action!=="none")actions.add(action);}
    if(packet.steer>.6)actions.add("steer-right");if(packet.steer<-.6)actions.add("steer-left");
  }return actions;
}
