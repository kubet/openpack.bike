import {EMPTY_CAPABILITIES,type ConnectedSensor,type ControllerPacket} from "./types";
import {controllerPacket,controllerDisconnected} from "./controllers";

/** A standard pad's buttons by their names (the ride's defaults); every other button, and every
 *  button of a pad the browser can't lay out (cheap remotes, odd pads), is `pad-N`, for the rider to
 *  bind by pressing it. */
const STANDARD:Record<number,string>={0:"a",1:"b",2:"z",3:"y",4:"shift-down",5:"shift-up",8:"b",9:"menu",12:"up",13:"down",14:"left",15:"right"};
export function gamepadPacket(pad:Pick<Gamepad,"buttons"|"axes">&{mapping?:GamepadMappingType}):ControllerPacket{
  const standard=pad.mapping===undefined||pad.mapping==="standard",buttons:string[]=[];
  pad.buttons.forEach((button,index)=>{
    if(!button?.pressed||(standard&&index===6))return;
    const name=standard?STANDARD[index]??`pad-${index}`:`pad-${index}`;
    if(!buttons.includes(name))buttons.push(name);
  });
  const axis=pad.axes[0]??0,steer=Math.abs(axis)<.15?0:Math.sign(axis)*Math.min(1,(Math.abs(axis)-.15)/.85);
  return {model:"Gamepad",buttons,steer,brake:standard?Math.max(0,Math.min(1,pad.buttons[6]?.value??0)):0};
}
export function startGamepads(connected:(sensor:ConnectedSensor)=>void,disconnected:(id:string)=>void){
  const active=new Map<string,string>(),ignored=new Set<string>();let frame=0,closed=false;
  const poll=()=>{
    if(closed)return;const present=new Set<string>();
    for(const pad of navigator.getGamepads()){
      if(!pad?.connected)continue;
      const id=`gamepad:${pad.index}:${pad.id}`;present.add(id);if(ignored.has(id))continue;
      if(!active.has(id)){active.set(id,"");connected({id,name:pad.id,kind:"controller",protocol:pad.mapping==="standard"?"Standard Gamepad":"Gamepad",capabilities:{...EMPTY_CAPABILITIES,controller:true},async disconnect(){ignored.add(id);active.delete(id);controllerDisconnected(id);}});}
      const packet=gamepadPacket(pad),signature=JSON.stringify(packet);
      // Refresh held input without forcing React to render on every animation frame.
      if(signature!==active.get(id)){active.set(id,signature);controllerPacket(id,packet,performance.now(),Infinity);}
    }
    for(const id of active.keys())if(!present.has(id)){active.delete(id);controllerDisconnected(id);disconnected(id);}
    for(const id of ignored)if(!present.has(id))ignored.delete(id);
    frame=requestAnimationFrame(poll);
  };
  frame=requestAnimationFrame(poll);
  return()=>{closed=true;cancelAnimationFrame(frame);for(const id of active.keys()){controllerDisconnected(id);disconnected(id);}};
}
