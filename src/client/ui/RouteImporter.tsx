import {useEffect,useMemo,useRef,useState} from "react";
import {climb as toClimb,climbUnit,distance as toDistance,distanceUnit,fmtClimb,useUnits} from "../units";
import {createPortal} from "react-dom";
import type {MapData} from "@shared/mapFormat";
import type {TerrainProgress} from "@shared/realTerrain";
import {importRouteFile,selectRoutePart,MAX_ROUTE_FILE_BYTES,type RouteImport} from "../world/routeImport";
import {prepareTerrainRoute} from "../world/realTerrainClient";
import {requestErrorMessage} from "../netError";
import {TOUCH_ONLY} from "../input";
import {routeStats} from "@shared/routeStats";

const STYLES=[["alpine","Green countryside"],["fjord","Coast & conifers"],["desert","Desert"],["sunset_dunes","Sunset dunes"],["volcanic","Volcanic"]] as const;
type WorldMode="real"|"stylized";
const PREP_STEPS=[["map","Map data"],["match","Street matching"],["tiles","Elevation"],["road","Road profile"],["world","World build"]] as const;
type PrepStep=typeof PREP_STEPS[number][0];
interface PrepState {step:PrepStep;completed:number;total:number}


function useCanvas(draw:(ctx:CanvasRenderingContext2D,w:number,h:number)=>void,deps:unknown[]){
  const ref=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const canvas=ref.current;if(!canvas)return;
    const paint=()=>{const w=canvas.clientWidth,h=canvas.clientHeight,dpr=Math.min(3,window.devicePixelRatio||1);if(!w||!h)return;
      canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);const ctx=canvas.getContext("2d");if(!ctx)return;ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);draw(ctx,w,h);};
    // Labels use the web fonts: repaint once they are ready, not with a fallback face.
    paint();document.fonts?.ready.then(paint).catch(()=>{});const observer=new ResizeObserver(paint);observer.observe(canvas);return()=>observer.disconnect();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },deps);
  return ref;
}

/** Crisp, DPR-aware plan view with start, finish and direction of travel. */
export function RouteMapCanvas({map,className}:{map:MapData|null;className?:string}){
  const ref=useCanvas((ctx,w,h)=>{
    ctx.strokeStyle="rgba(255,255,255,0.035)";ctx.lineWidth=1;
    for(let x=(w/2)%24;x<w;x+=24){ctx.beginPath();ctx.moveTo(Math.round(x)+.5,0);ctx.lineTo(Math.round(x)+.5,h);ctx.stroke();}
    for(let y=(h/2)%24;y<h;y+=24){ctx.beginPath();ctx.moveTo(0,Math.round(y)+.5);ctx.lineTo(w,Math.round(y)+.5);ctx.stroke();}
    const pts=map?.controlPoints;if(!pts?.length)return;
    let minX=Infinity,maxX=-Infinity,minZ=Infinity,maxZ=-Infinity;
    for(const p of pts){minX=Math.min(minX,p.x);maxX=Math.max(maxX,p.x);minZ=Math.min(minZ,p.z);maxZ=Math.max(maxZ,p.z);}
    const pad=22,scale=Math.min((w-pad*2)/Math.max(1,maxX-minX),(h-pad*2)/Math.max(1,maxZ-minZ));
    const ox=(w-(maxX-minX)*scale)/2,oz=(h-(maxZ-minZ)*scale)/2,X=(x:number)=>ox+(x-minX)*scale,Y=(z:number)=>oz+(z-minZ)*scale;
    const trace=()=>{ctx.beginPath();pts.forEach((p,i)=>i?ctx.lineTo(X(p.x),Y(p.z)):ctx.moveTo(X(p.x),Y(p.z)));if(map!.closed!==false)ctx.closePath();};
    ctx.lineCap="round";ctx.lineJoin="round";
    trace();ctx.strokeStyle="rgba(4,6,10,0.9)";ctx.lineWidth=6;ctx.stroke();
    trace();ctx.strokeStyle="#f0c93a";ctx.lineWidth=2;ctx.stroke();
    // One direction arrow a short way after the start.
    const total=(()=>{let d=0;for(let i=1;i<pts.length;i++)d+=Math.hypot(X(pts[i].x)-X(pts[i-1].x),Y(pts[i].z)-Y(pts[i-1].z));return d;})();
    for(let i=1,d=0;i<pts.length;i++){
      const ax=X(pts[i-1].x),ay=Y(pts[i-1].z),bx=X(pts[i].x),by=Y(pts[i].z);d+=Math.hypot(bx-ax,by-ay);
      if(d<Math.min(34,total*.08))continue;const a=Math.atan2(by-ay,bx-ax);
      ctx.save();ctx.translate(bx,by);ctx.rotate(a);ctx.beginPath();ctx.moveTo(6,0);ctx.lineTo(-4,-5);ctx.lineTo(-4,5);ctx.closePath();
      ctx.fillStyle="#f0c93a";ctx.strokeStyle="#0b0e13";ctx.lineWidth=1.5;ctx.fill();ctx.stroke();ctx.restore();break;
    }
    const s=pts[0],e=pts[pts.length-1];
    if(map!.closed===false){ctx.fillStyle="#e6edf3";ctx.strokeStyle="#0b0e13";ctx.lineWidth=2;ctx.beginPath();ctx.rect(X(e.x)-4.5,Y(e.z)-4.5,9,9);ctx.fill();ctx.stroke();}
    ctx.beginPath();ctx.arc(X(s.x),Y(s.z),5.5,0,Math.PI*2);ctx.fillStyle="#f0c93a";ctx.fill();ctx.lineWidth=2.5;ctx.strokeStyle="#0b0e13";ctx.stroke();
    ctx.font="700 9px 'JetBrains Mono', monospace";ctx.fillStyle="rgba(230,237,243,0.8)";ctx.textAlign="left";
    // A→B rides that end near their start get one label; otherwise each marker is labelled on
    // the side away from the other, so the two never overlap.
    const open=map!.closed===false,close=open&&Math.hypot(X(e.x)-X(s.x),Y(e.z)-Y(s.z))<48;
    // A label on its side unless it would run off the canvas (a start at the right edge: to its left).
    const label=(text:string,x:number,y:number,awayX:number)=>{const width=ctx.measureText(text).width,right=x>=awayX?x+10+width<=w-4:x-10-width<4;ctx.textAlign=right?"left":"right";ctx.fillText(text,x+(right?10:-10),y+3);};
    if(close)label("START · FINISH",X(s.x),Y(s.z),-Infinity);
    else{
      label("START",X(s.x),Y(s.z),open?X(e.x):-Infinity);
      if(open)label("FINISH",X(e.x),Y(e.z),X(s.x));
    }
  },[map]);
  return <canvas ref={ref} className={className??"route-map-canvas"} aria-label="Route map preview" role="img"/>;
}

export function ElevationCanvas({map}:{map:MapData|null}){
  const units=useUnits(s=>s.units);
  const ref=useCanvas((ctx,w,h)=>{
    const pts=map?.controlPoints;if(!pts?.length)return;
    const base=map!.meta.geoReference?.elevationOrigin??0,dist=[0];
    for(let i=1;i<pts.length;i++)dist.push(dist[i-1]+Math.hypot(pts[i].x-pts[i-1].x,pts[i].z-pts[i-1].z));
    let lo=Infinity,hi=-Infinity;for(const p of pts){lo=Math.min(lo,p.y);hi=Math.max(hi,p.y);}
    const span=Math.max(20,hi-lo),top=12,bottom=h-4,X=(d:number)=>d/dist.at(-1)!*w,Y=(y:number)=>bottom-(y-lo)/span*(bottom-top);
    const gradient=ctx.createLinearGradient(0,top,0,bottom);gradient.addColorStop(0,"rgba(240,201,58,0.34)");gradient.addColorStop(1,"rgba(240,201,58,0.02)");
    ctx.beginPath();ctx.moveTo(0,bottom);pts.forEach((p,i)=>ctx.lineTo(X(dist[i]),Y(p.y)));ctx.lineTo(w,bottom);ctx.closePath();ctx.fillStyle=gradient;ctx.fill();
    ctx.beginPath();pts.forEach((p,i)=>i?ctx.lineTo(X(dist[i]),Y(p.y)):ctx.moveTo(0,Y(p.y)));ctx.strokeStyle="#f0c93a";ctx.lineWidth=1.4;ctx.stroke();
    ctx.font="700 9px 'JetBrains Mono', monospace";ctx.fillStyle="rgba(230,237,243,0.55)";ctx.textAlign="left";
    const units=useUnits.getState().units;ctx.fillText(fmtClimb(hi+base,units).toUpperCase(),6,11);ctx.fillText(fmtClimb(lo+base,units).toUpperCase(),6,h-7);
  },[map,units]);
  return <canvas ref={ref} className="route-elevation-canvas" aria-label="Elevation profile" role="img"/>;
}

function stageFor(progress:TerrainProgress):PrepState{
  return "completed" in progress?{step:progress.stage,completed:progress.completed,total:progress.total}:{step:progress.stage,completed:0,total:0};
}

export function RouteImporter({onRide,onBusyChange,footer,drawn}:{onRide:(map:MapData)=>void;onBusyChange?:(busy:boolean)=>void;footer?:HTMLElement|null;drawn?:RouteImport|null}){
  const units=useUnits(s=>s.units);
  const inputRef=useRef<HTMLInputElement>(null);
  const [error,setError]=useState<string|null>(null),[reading,setReading]=useState(false),[drag,setDrag]=useState(false);
  const [preview,setPreview]=useState<RouteImport|null>(null),[fileLabel,setFileLabel]=useState("");
  const [worldMode,setWorldMode]=useState<WorldMode>("real"),[scenery,setScenery]=useState("alpine"),[part,setPart]=useState(0);
  const [prep,setPrep]=useState<PrepState|null>(null),[saving,setSaving]=useState(false);
  const preparation=useRef<AbortController|null>(null),alive=useRef(true);
  const busy=reading||saving;
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;preparation.current?.abort();};},[]);
  useEffect(()=>{onBusyChange?.(saving);},[saving,onBusyChange]);
  // A route drawn on the map (RouteDrawer) comes in as a file would.
  useEffect(()=>{if(!drawn)return;preparation.current?.abort();preparation.current=null;setError(null);setPart(0);setPrep(null);setPreview(drawn);setFileLabel(`DRAWN ON THE MAP · ${toDistance(drawn.map.length,useUnits.getState().units).toFixed(1)} ${distanceUnit(useUnits.getState().units).toUpperCase()}`);},[drawn]);
  // The alert sits under the preview in the scrolling body; the button that failed is in the footer.
  useEffect(()=>{if(error)inputRef.current?.parentElement?.querySelector(".route-alert")?.scrollIntoView({block:"nearest",behavior:"smooth"});},[error]);
  const stats=useMemo(()=>preview?routeStats(preview.map):null,[preview]);
  const canReal=!!preview?.map.meta.geoReference;
  // Off the map (a ride recorded in Zwift): Stylized is the way it rides.
  useEffect(()=>{if(preview&&!canReal)setWorldMode("stylized");},[preview,canReal]);

  async function onFile(file:File){
    preparation.current?.abort();preparation.current=null;
    setError(null);setReading(true);setPreview(null);setPart(0);setPrep(null);
    try{
      const result=await importRouteFile(file);
      if(!alive.current)return;
      setPreview(result);setFileLabel(`${file.name.toLowerCase().endsWith(".fit")?"FIT":"GPX"} · ${result.map.meta.imported?.sourcePoints.toLocaleString()??"—"} GPS POINTS`);
    }catch(e){if(alive.current)setError((e as Error).message);}
    finally{if(alive.current)setReading(false);}
  }

  async function ride(mode:WorldMode=worldMode){
    if(!preview)return;
    const owner=new AbortController();preparation.current=owner;
    setSaving(true);setError(null);setPrep(mode==="real"?{step:"map",completed:0,total:0}:null);
    try{
      const input={...preview.map,meta:{...preview.map.meta,world:mode==="real"?"alpine":scenery}};
      let saved:MapData;
      if(mode==="real"&&canReal){
        saved=await prepareTerrainRoute(input,owner.signal,progress=>{if(alive.current&&preparation.current===owner)setPrep(old=>laterStep(old,stageFor(progress)));});
      }else{
        const response=await fetch("/api/routes",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input),signal:owner.signal});
        const result=await response.json() as {ok:boolean;map?:MapData;error?:string};
        if(!response.ok||!result.ok||!result.map?.meta.routeId)throw new Error(result.error||"Route could not be saved. Retry when the server is reachable.");
        saved=result.map;
      }
      if(!alive.current||owner.signal.aborted)return;
      onRide(saved);
    }catch(e){
      if(alive.current&&preparation.current===owner){setError((e as Error).name==="AbortError"?null:requestErrorMessage(e));setSaving(false);setPrep(null);}
    }finally{if(preparation.current===owner)preparation.current=null;}
  }
  const cancel=()=>{preparation.current?.abort();preparation.current=null;setSaving(false);setPrep(null);};

  const input=<input ref={inputRef} type="file" hidden accept=".gpx,.fit,application/gpx+xml,application/vnd.ant.fit,text/xml" onChange={e=>{const f=e.target.files?.[0];if(f)onFile(f);e.target.value="";}}/>;
  const dropProps={
    onDragOver:(e:React.DragEvent)=>{e.preventDefault();if(!busy)setDrag(true);},
    onDragLeave:(e:React.DragEvent)=>{if(e.currentTarget===e.target)setDrag(false);},
    onDrop:(e:React.DragEvent)=>{e.preventDefault();setDrag(false);const f=e.dataTransfer.files?.[0];if(f&&!busy)onFile(f);},
  };

  if(!preview)return <div className="route-importer" {...dropProps}>
    {input}
    <button type="button" className={`route-dropzone${drag?" is-dragging":""}`} disabled={reading} onClick={()=>inputRef.current?.click()} data-modal-initial>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/></svg>
      <strong>{reading?"READING ROUTE…":drag?"DROP TO IMPORT":TOUCH_ONLY?"CHOOSE A GPX OR FIT FILE":"DROP A GPX OR FIT FILE"}</strong>
      <span>{reading?"Checking points, gaps and elevation":TOUCH_ONLY?"tap to browse your files":"or click to browse your files"}</span>
      <small>Strava · Garmin · Komoot · Wahoo exports · up to {MAX_ROUTE_FILE_BYTES/1024/1024} MB</small>
    </button>
    {error&&<p className="route-alert" role="alert">{error}</p>}
  </div>;

  return <div className={`route-importer has-preview${drag?" is-dragging":""}`} {...dropProps}>
    {input}
    <div className="route-preview-head">
      <h3>{preview.map.meta.name}</h3>
      <div className="route-preview-file"><span>{fileLabel}</span><button type="button" className="setup-text-button" disabled={busy} onClick={()=>inputRef.current?.click()}>Replace file</button></div>
    </div>
    <div className="route-preview-visual">
      <RouteMapCanvas map={preview.map}/>
      <ElevationCanvas map={preview.map}/>
    </div>
    {stats&&<dl className="route-stats">
      <div><dt>Distance</dt><dd>{toDistance(stats.distanceKm*1000,units).toFixed(1)}<i>{distanceUnit(units)}</i></dd></div>
      <div><dt>Climb</dt><dd>{Math.round(toClimb(stats.climb,units)).toLocaleString()}<i>{climbUnit(units)}</i></dd></div>
      <div><dt>Max grade</dt><dd>{stats.kickUp.toFixed(1)}<i>%</i></dd></div>
      <div><dt>Type</dt><dd>{stats.loop?"Loop":"A → B"}</dd></div>
    </dl>}
    {preview.parts&&preview.parts.length>1&&<label className="route-field">Rideable part<select aria-label="GPX route part" disabled={busy} value={part} onChange={event=>{const i=Number(event.target.value);setPart(i);setPreview(selectRoutePart(preview,i));setError(null);}}>{preview.parts.map((p,i)=><option key={i} value={i}>{p.label}</option>)}</select></label>}

    {prep?<section className="route-prep" aria-live="polite" aria-label="Preparing the real world">
      <ol>{PREP_STEPS.map(([id,label],i)=>{const current=PREP_STEPS.findIndex(s=>s[0]===prep.step),state=i<current?"done":i===current?"active":"todo";
        return <li key={id} data-state={state}><i aria-hidden="true"/><span>{label}</span><b>{state==="done"?"OK":state==="active"?(prep.total?`${prep.completed}/${prep.total}`:"…"):""}</b></li>;})}</ol>
      <div className="route-prep-bar"><span style={{width:`${Math.round(prepFraction(prep)*100)}%`}}/></div>
      <button type="button" className="setup-text-button" onClick={cancel}>Cancel</button>
    </section>:<>
      <fieldset className="route-world-choice" disabled={busy}>
        <legend>World</legend>
        <label className={worldMode==="real"?"is-selected":""} data-disabled={!canReal}>
          <input type="radio" name="route-world" value="real" checked={worldMode==="real"} disabled={!canReal} onChange={()=>{setWorldMode("real");setError(null);}}/>
          <strong>Real world</strong><span>Your GPS snapped to the real streets. Buildings, rivers, forests and hills from map data.</span>
        </label>
        <label className={worldMode==="stylized"?"is-selected":""}>
          <input type="radio" name="route-world" value="stylized" checked={worldMode==="stylized"} onChange={()=>{setWorldMode("stylized");setError(null);}}/>
          <strong>Stylized</strong><span>Procedural scenery shaped by your recorded elevation. Loads instantly.</span>
        </label>
      </fieldset>
      {worldMode==="stylized"&&<label className="route-field">Scenery<select aria-label="Scenery style" disabled={busy} value={scenery} onChange={event=>setScenery(event.target.value)}>{STYLES.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>}
      {!!preview.warnings.length&&<ul className="route-notes">{preview.warnings.filter(w=>worldMode!=="real"||!/^(No elevation|Missing elevation|Elevation spikes)/.test(w)).map(w=><li key={w}>{w}</li>)}</ul>}
    </>}
    {error&&<div className="route-alert" role="alert"><p>{error}</p>{worldMode==="real"&&!busy&&<button type="button" className="setup-text-button" onClick={()=>{setWorldMode("stylized");ride("stylized");}}>Ride with stylized scenery</button>}</div>}
    {footer&&createPortal(<>
      <span>Saved on this server · share the ride link to ride together</span>
      <button type="button" className="setup-primary" disabled={busy} onClick={()=>ride()}>{saving?(prep?"Preparing…":"Saving…"):<>Ride this route <span aria-hidden="true">▸</span></>}</button>
    </>,footer)}
  </div>;
}

/** The server reports the road profile complete after the world build started: the list never steps back. */
function laterStep(old:PrepState|null,next:PrepState){
  const at=(p:PrepState)=>PREP_STEPS.findIndex(s=>s[0]===p.step);
  return old&&at(next)<at(old)?old:next;
}

function prepFraction(prep:PrepState){
  const index=PREP_STEPS.findIndex(s=>s[0]===prep.step),within=prep.total?prep.completed/prep.total:.35;
  return Math.min(1,(index+within)/PREP_STEPS.length);
}
