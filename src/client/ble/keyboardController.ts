// Keys as a controller: keys a rider bound (by default [ and ] shift, and a Bluetooth presentation
// clicker's Page Up / Page Down once taught), and any key while a binding is being learned. The
// riding keys stay the keyboard input's own, so a binding can't take pedalling or steering away.
import {controllerPacket,isLearning,useControllers} from "./controllers";

/** Pedal, brake, steer, attack, and the keys menus and dialogs use. */
export const RIDING_KEYS=new Set(["KeyW","KeyA","KeyS","KeyD","ArrowUp","ArrowDown","ArrowLeft","ArrowRight","Space","ShiftLeft","ShiftRight","Escape","Tab","Enter","KeyV"]);

export function startKeyboardController(){
  const down=new Set<string>();
  const send=()=>controllerPacket("keyboard",{model:"Keyboard",buttons:[...down].map(code=>`key-${code}`),steer:0,brake:0},performance.now(),Infinity);
  const keydown=(event:KeyboardEvent)=>{
    if(event.ctrlKey||event.metaKey||event.altKey||RIDING_KEYS.has(event.code))return;
    const target=event.target as HTMLElement|null;if(target?.isContentEditable||target?.closest("input,textarea,select"))return;
    const action=useControllers.getState().mapping[`key-${event.code}`];
    if(!isLearning()&&(!action||action==="none"))return;
    event.preventDefault();
    if(event.repeat||down.has(event.code))return;
    down.add(event.code);send();
  };
  const keyup=(event:KeyboardEvent)=>{if(down.delete(event.code))send();};
  const blur=()=>{if(down.size){down.clear();send();}};
  window.addEventListener("keydown",keydown);window.addEventListener("keyup",keyup);window.addEventListener("blur",blur);
  return()=>{window.removeEventListener("keydown",keydown);window.removeEventListener("keyup",keyup);window.removeEventListener("blur",blur);};
}

/** How a button reads to a rider. */
const KEY_NAMES:Record<string,string>={BracketRight:"]",BracketLeft:"[",PageUp:"Page Up",PageDown:"Page Down",Equal:"=",Minus:"-",Comma:",",Period:".",Slash:"/",Semicolon:";",Quote:"'",Backquote:"`",Backslash:"\\",Home:"Home",End:"End",AudioVolumeUp:"Volume +",AudioVolumeDown:"Volume −",MediaTrackNext:"Next track",MediaTrackPrevious:"Previous track",MediaPlayPause:"Play/pause"};
const NAMES:Record<string,string>={plus:"Click ＋",minus:"Click −","shift-up":"Shift-up paddle","shift-down":"Shift-down paddle",left:"←",right:"→",up:"↑",down:"↓",a:"A",b:"B",y:"Y",z:"Z",menu:"Menu button",celebrate:"Celebrate button"};
export function buttonLabel(button:string,bridge?:(id:number)=>string):string{
  if(button.startsWith("key-")){const code=button.slice(4);return `Key ${KEY_NAMES[code]??code.replace(/^Key|^Digit|^Numpad/,"")}`;}
  if(button.startsWith("pad-"))return `Gamepad button ${button.slice(4)}`;
  if(button.startsWith("obc-"))return `Bridge · ${bridge?.(Number(button.slice(4)))??button.slice(4)}`;
  return NAMES[button]??button.replaceAll("-"," ");
}
