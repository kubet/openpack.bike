import {create} from "zustand";
import type {DeviceRole} from "./types";
import {supportsRole,useSensors,type DeviceInfo} from "./state";
interface SavedDevice {id:string;name:string;roles:DeviceRole[]}
interface SavedSetup {devices:SavedDevice[];sources:Partial<Record<Exclude<DeviceRole,"controller">,string|null>>}
const roles:DeviceRole[]=["power","cadence","hr","control","controller"];
function load():SavedSetup{
  try{const data=JSON.parse(localStorage.getItem("op:deviceSetup")??"null");
    if(Array.isArray(data?.devices))return {devices:data.devices.filter((d:any)=>typeof d.id==="string"&&typeof d.name==="string"&&Array.isArray(d.roles)&&d.roles.every((r:DeviceRole)=>roles.includes(r))).slice(0,12),
      sources:Object.fromEntries(Object.entries(data.sources??{}).filter(([r,id])=>roles.includes(r as DeviceRole)&&r!=="controller"&&(id===null||typeof id==="string")))};
  }catch{}return {devices:[],sources:{}};
}
export const useSavedSetup=create<SavedSetup>(()=>load());
function save(setup:SavedSetup){useSavedSetup.setState(setup);try{localStorage.setItem("op:deviceSetup",JSON.stringify(setup));}catch{}}
export function rememberDevice(device:DeviceInfo){
  const saved=useSavedSetup.getState(),sources={...saved.sources};
  const state=useSensors.getState();
  if(!state.restoring)for(const [role,id] of Object.entries(state.sources))if(id===device.id)sources[role as Exclude<DeviceRole,"controller">]=id;
  save({devices:[...saved.devices.filter(d=>d.id!==device.id),{id:device.id,name:device.name,roles:roles.filter(r=>supportsRole(device,r))}].slice(-12),sources});
}
export function rememberSource(role:Exclude<DeviceRole,"controller">,id:string|null){const saved=useSavedSetup.getState();save({...saved,sources:{...saved.sources,[role]:id}});}
export function forgetSetup(){save({devices:[],sources:{}});}
