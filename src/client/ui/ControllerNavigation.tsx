import {openMiniView} from "./MiniRideWindow";
import {useEffect} from "react";
import {takePhoto} from "../ridePhotos";
import {useNavigate} from "react-router-dom";
import {onControllerAction,onControllerButton,fixedMenuBinding,heldControllerActions,useControllers,type ControlAction} from "../ble/controllers";
import {startKeyboardController} from "../ble/keyboardController";
import {liveRef} from "../store";
import {FOCUSABLE} from "./useModalFocus";

const DIRECTIONS:Partial<Record<ControlAction,[number,number]>>={up:[0,-1],down:[0,1],"nav-left":[-1,0],"nav-right":[1,0],"steer-left":[-1,0],"steer-right":[1,0]};
function clearFocus(){document.querySelectorAll<HTMLElement>("[data-controller-focus]").forEach(el=>delete el.dataset.controllerFocus);}
function focus(el:HTMLElement){clearFocus();el.dataset.controllerFocus="true";el.focus({preventScroll:true});el.scrollIntoView({block:"nearest",inline:"nearest"});}
function scope(){return document.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]')??document.querySelector<HTMLElement>(".route-complete")??(!document.querySelector(".play-root")?document.body:null);}
function itemsIn(root:HTMLElement){return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(el=>el.getClientRects().length&&!el.closest("[inert]")&&getComputedStyle(el).visibility!=="hidden");}
function moveFocus(items:HTMLElement[],current:HTMLElement,direction:[number,number]){
  if(!items.includes(current)){if(items[0])focus(items[0]);return;}
  const rect=current.getBoundingClientRect(),cx=rect.x+rect.width/2,cy=rect.y+rect.height/2,[dx,dy]=direction;
  let winner:HTMLElement|undefined,best=Infinity;
  for(const item of items){if(item===current)continue;const r=item.getBoundingClientRect(),x=r.x+r.width/2-cx,y=r.y+r.height/2-cy,forward=x*dx+y*dy;
    // A wide control above/below is not a sideways neighbour just because its centre is offset.
    const gap=dx>0?r.left-rect.right:dx<0?rect.left-r.right:dy>0?r.top-rect.bottom:rect.top-r.bottom;
    if(forward<3||gap< -2)continue;
    // Tabs: up or down reaches the open one (the section you're in); left and right go across them.
    if(dy&&item.getAttribute("role")==="tab"&&item.getAttribute("aria-selected")!=="true")continue;
    // Overlapping edges count as aligned. A full-width button should move
    // into the next grid row, rather than skip it for a distant centered field.
    const across=dx?Math.max(0,rect.top-r.bottom,r.top-rect.bottom):Math.max(0,rect.left-r.right,r.left-rect.right);
    const score=forward+across*4+Math.abs(dx?y:x)*.02;if(score<best){winner=item;best=score;}}
  if(!winner){
    // Sideways past the edge: tabs go round their row; anything else stays (a jump elsewhere, a tab
    // opening, would surprise). Up or down past the end goes round the list.
    if(dx){const tabs=current.getAttribute("role")==="tab"?items.filter(i=>i.getAttribute("role")==="tab"):[];if(!tabs.length)return;winner=tabs[(tabs.indexOf(current)+(dx>0?1:-1)+tabs.length)%tabs.length];}
    else{const index=items.indexOf(current);winner=items[(index+(dy>0?1:-1)+items.length)%items.length];}
  }
  focus(winner);
}
function adjustInput(element:HTMLElement,direction:number){
  if(element instanceof HTMLSelectElement){
    const options=Array.from(element.options).filter(o=>!o.disabled),index=options.findIndex(o=>o.value===element.value);
    element.value=options[Math.max(0,Math.min(options.length-1,index+direction))]?.value??element.value;element.dispatchEvent(new Event("change",{bubbles:true}));return true;
  }
  if(element instanceof HTMLInputElement&&(element.type==="range"||element.type==="number")){
    const min=element.min===""?-Infinity:Number(element.min),max=element.max===""?Infinity:Number(element.max),step=Number(element.step)||1;
    const value=Math.max(min,Math.min(max,(Number(element.value)||0)+direction*step));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(element,String(value));element.dispatchEvent(new Event("input",{bubbles:true}));return true;
  }
  return false;
}

export function ControllerNavigation(){
  const navigate=useNavigate();
  useEffect(()=>{
    let recentNavigation=0,repeatAction:ControlAction|undefined,nextRepeat=0;
    const handle=(action:ControlAction)=>{
      const root=scope(),riding=!!document.querySelector(".play-root");
      if(action==="celebrate"&&riding&&!root){liveRef.celebrationRequest++;return;}
      if(action==="photo"){if(riding&&!root)void takePhoto("Photo");return;}
      if(action==="ride-on"){if(riding&&!root)liveRef.rideOnRequest++;return;}
      if(action==="say-numbers"){if(riding)window.dispatchEvent(new Event("openpack:say-numbers"));return;}
      // The mini view, opened before leaving the ride's tab (a key is the gesture a browser needs).
      if(action==="mini-view"){if(riding&&!root)openMiniView();return;}
      if(["open-resistance","open-controllers","open-appearance"].includes(action)){
        if(root&&root!==document.body)root.querySelector<HTMLButtonElement>("[data-dialog-close],[data-controller-back]")?.click();
        requestAnimationFrame(()=>window.dispatchEvent(new CustomEvent("openpack:ride-panel",{detail:action})));return;
      }
      if(action==="choose-route"){navigate("/");return;}
      if(action==="menu"){
        recentNavigation=performance.now();
        const close=root&&root!==document.body?root.querySelector<HTMLButtonElement>("[data-dialog-close],[data-controller-back]"):null;
        if(close){close.click();return;}
        (document.querySelector<HTMLButtonElement>("[data-controller-menu]")??document.querySelector<HTMLButtonElement>("[data-open-devices]"))?.click();return;
      }
      if(action==="back"){
        recentNavigation=performance.now();
        // A summary opened with End ride goes back to riding; the finish card back to the routes.
        if(root?.matches(".route-complete")){const resume=root.querySelector<HTMLButtonElement>("[data-summary-resume]");if(resume)resume.click();else navigate("/");}
        else if(root&&root!==document.body)root.querySelector<HTMLButtonElement>("[data-dialog-close],[data-controller-back]")?.click();
        else if(!riding&&location.pathname!=="/")navigate("/");return;
      }
      if(!root)return;
      const items=itemsIn(root),focused=document.activeElement as HTMLElement;recentNavigation=performance.now();
      if(action==="confirm"){
        if(items.includes(focused)&&focused.matches('button,a,input[type="checkbox"],input[type="radio"],summary'))focused.click();else if(items[0])focus(items[0]);return;
      }
      const direction=DIRECTIONS[action];if(!direction||!items.length)return;
      if(direction[0]&&adjustInput(focused,direction[0])){focus(focused);return;}
      moveFocus(items,focused,direction);
    };
    const trigger=(action:ControlAction)=>{handle(action);if(DIRECTIONS[action]){repeatAction=action;nextRepeat=performance.now()+420;}};
    const unsubscribe=onControllerAction(trigger);
    // Menu navigation stays usable even when riding actions for A/B/arrows are remapped.
    const intercept=onControllerButton(button=>{const binding=fixedMenuBinding(button);if(!scope()||!binding)return false;useControllers.setState({lastAction:binding});trigger(binding);return true;});
    const repeat=setInterval(()=>{
      if(!scope()||!useControllers.getState().repeatNavigation||useControllers.getState().testing){repeatAction=undefined;return;}
      const held=heldControllerActions(performance.now(),true),candidate=[...held].find(a=>!!DIRECTIONS[a]);
      if(!candidate){repeatAction=undefined;return;}
      if(candidate!==repeatAction){repeatAction=candidate;handle(candidate);nextRepeat=performance.now()+420;}
      else if(performance.now()>=nextRepeat){handle(candidate);nextRepeat=performance.now()+140;}
    },70);
    const focused=(event:FocusEvent)=>{if(recentNavigation>0&&performance.now()-recentNavigation<1000&&event.target instanceof HTMLElement){clearFocus();event.target.dataset.controllerFocus="true";}};
    const pointer=()=>{recentNavigation=0;clearFocus();};
    // Keys as a controller ([ and ] shift by default; any key can be taught).
    const keys=startKeyboardController();
    window.addEventListener("focusin",focused);window.addEventListener("pointerdown",pointer);
    return()=>{unsubscribe();intercept();clearInterval(repeat);keys();window.removeEventListener("focusin",focused);window.removeEventListener("pointerdown",pointer);clearFocus();};
  },[navigate]);
  return null;
}
