import { useEffect,useRef } from "react";
import { useFrame,useThree } from "@react-three/fiber";
import { useRenderQuality,resolutionDecision,resolutionState,useLiteRendering } from "../renderQuality";
import { useLoading,selectReady } from "../loadingStore";
import { perfRef } from "../perfRef";

/** Frames per decision window. */
const WINDOW = 90;
const median = (a: Float32Array) => { const s = a.slice().sort(); return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2; };

/** Geometry is constant; Auto adjusts render targets in small, infrequent steps, down and back up. */
export function AdaptiveResolution({cap}:{cap:number|null}){
  const {gl,setDpr}=useThree(),mode=useRenderQuality(s=>s.mode),lite=useLiteRendering(),ready=useLoading(selectReady);
  const window=useRef({frames:new Float32Array(WINDOW),cpu:new Float32Array(WINDOW),count:0,time:0,wait:3}),control=useRef(resolutionState());
  // Light renders at 1 at most: Auto's steps back up stop there too (they climbed to 1.5 on a weak device).
  const maximum=lite?Math.min(1,globalThis.devicePixelRatio||1):Math.min(1.5,globalThis.devicePixelRatio||1);
  useEffect(()=>{
    const target=maximum;
    setDpr(target);useRenderQuality.setState({scale:target});
    window.current.count=window.current.time=0;window.current.wait=3;control.current=resolutionState();
  },[mode,lite,maximum,setDpr]);
  // Frame times against a capped frame's budget read as 60 fps ones: 33 ms held at 30 fps is calm,
  // 40 ms is the overload that 20 ms is uncapped.
  const pace=cap?cap/60:1;
  useFrame((_,dt)=>{
    const sample=window.current;
    if(mode!=="auto" || !ready || document.hidden || dt>.1){sample.count=sample.time=0;return;}
    if(sample.wait>0){sample.wait-=dt;return;}
    sample.frames[sample.count]=dt*1000*pace;sample.cpu[sample.count]=perfRef.cpuFrameMs;sample.count++;sample.time+=dt;
    if(sample.count<WINDOW)return;
    const current=gl.getPixelRatio(),next=resolutionDecision(control.current,current,maximum,median(sample.frames),median(sample.cpu),sample.time);
    sample.count=sample.time=0;
    // perf: 2 s to settle after a change (was 4), so an overloaded GPU recovers within seconds.
    if(next!==current){setDpr(next);useRenderQuality.setState({scale:next});sample.wait=2;}
  });
  return null;
}
