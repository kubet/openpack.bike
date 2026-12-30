import {useEffect,useRef} from "react";

export const FOCUSABLE='button:not(:disabled),a[href],summary,input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]';
export function useModalFocus(close:()=>void){
  const ref=useRef<HTMLElement>(null),latestClose=useRef(close);latestClose.current=close;
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null,root=document.getElementById("root"),wasInert=root?.inert??false;
    const overflow=document.body.style.overflow;
    if(root)root.inert=true;document.body.style.overflow="hidden";
    (ref.current?.querySelector<HTMLElement>('[data-modal-initial]')??ref.current?.querySelector<HTMLElement>('button[aria-pressed="true"]')??ref.current?.querySelector<HTMLElement>(FOCUSABLE))?.focus({preventScroll:true});
    const key=(event:KeyboardEvent)=>{
      // Escape closes the dialog, unless the focused field is using it (a search box closing its list).
      if(event.key==="Escape"&&!(event.target as HTMLElement|null)?.closest?.("[data-own-escape]")){event.preventDefault();event.stopImmediatePropagation();latestClose.current();}
      if(event.key!=="Tab")return;
      const items=Array.from(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE)??[]).filter(el=>el.getClientRects().length);
      const first=items[0],last=items.at(-1);
      if(!first){event.preventDefault();return;}
      if(event.shiftKey&&(document.activeElement===first||!ref.current?.contains(document.activeElement))){event.preventDefault();last?.focus();}
      else if(!event.shiftKey&&(document.activeElement===last||!ref.current?.contains(document.activeElement))){event.preventDefault();first.focus();}
    };
    window.addEventListener("keydown",key,true);
    return()=>{window.removeEventListener("keydown",key,true);if(root)root.inert=wasInert;document.body.style.overflow=overflow;const canvas=document.querySelector<HTMLCanvasElement>(".play-root canvas[data-engine]");if(canvas){canvas.tabIndex=0;canvas.focus({preventScroll:true});}else if(previous?.isConnected)previous.focus({preventScroll:true});};
  },[]);
  return ref;
}
