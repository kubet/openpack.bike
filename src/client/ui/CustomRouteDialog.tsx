import {useEffect,useMemo,useRef,useState} from "react";
import {climb as toClimb,climbUnit,distance as toDistance,distanceUnit,useUnits} from "../units";
import {createPortal} from "react-dom";
import {buildCustomRoute,DEFAULT_CUSTOM_ROUTE,type CustomRouteOptions} from "@shared/customRoute";
import type {MapData} from "@shared/mapFormat";
import {rememberRoute} from "../world/savedRoutes";
import {useModalFocus} from "./useModalFocus";
import {RouteImporter,RouteMapCanvas} from "./RouteImporter";
import {RouteDrawer} from "./RouteDrawer";
import type {RouteImport} from "../world/routeImport";
import {routeStats} from "@shared/routeStats";
import {requestErrorMessage} from "../netError";

export function CustomRouteDialog({close,onRide,initialTab="draw"}:{close:()=>void;onRide:(id:string)=>void;initialTab?:"draw"|"build"|"import"}){
  const units=useUnits(s=>s.units);
  const [tab,setTab]=useState<"draw"|"build"|"import">(initialTab),[drawn,setDrawn]=useState<RouteImport|null>(null),[options,setOptions]=useState<CustomRouteOptions>({...DEFAULT_CUSTOM_ROUTE});
  const [busy,setBusy]=useState(false),[importing,setImporting]=useState(false),[error,setError]=useState("");
  const request=useRef<AbortController|null>(null),locked=busy||importing;
  // The active tab renders its actions into the dialog footer, which never scrolls.
  const [footer,setFooter]=useState<HTMLElement|null>(null);
  const ref=useModalFocus(()=>{if(!locked)close();});
  const preview=useMemo(()=>{try{return buildCustomRoute(options);}catch{return null;}},[options]);
  const stats=useMemo(()=>preview?routeStats(preview):null,[preview]);
  useEffect(()=>()=>request.current?.abort(),[]);
  // The alert sits under the settings in the scrolling body; the button that failed is in the footer.
  const alert=useRef<HTMLParagraphElement>(null);
  useEffect(()=>{if(error)alert.current?.scrollIntoView({block:"nearest",behavior:"smooth"});},[error]);
  async function save(){
    const owner=new AbortController();request.current=owner;
    setBusy(true);setError("");try{const response=await fetch("/api/routes/custom",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(options),signal:owner.signal}),result=await response.json();if(owner.signal.aborted)return;if(!response.ok||!result.ok||!result.map?.meta.routeId)throw new Error(result.error||"Could not build route.");rememberRoute(result.map);onRide(result.map.meta.routeId);}catch(error){if(!owner.signal.aborted){setError(requestErrorMessage(error));setBusy(false);}}
  }
  const ride=(map:MapData)=>{rememberRoute(map);onRide(map.meta.routeId!);};
  const change=<K extends keyof CustomRouteOptions>(key:K,value:CustomRouteOptions[K])=>setOptions(old=>({...old,[key]:value}));
  return createPortal(<div className="setup-dialog-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget&&!locked)close();}}>
    <section ref={ref} className="setup-dialog route-workshop" data-tab={tab} role="dialog" aria-modal="true" aria-label="Custom route">
      <header><div><span className="setup-eyebrow">YOUR NEXT RIDE</span><h2>Custom route</h2></div><button type="button" data-dialog-close className="setup-close" aria-label="Close custom route" disabled={locked} onClick={close}><span aria-hidden="true">✕</span></button></header>
      <div className="setup-tabs" role="tablist" aria-label="Route source">
        <button type="button" role="tab" disabled={locked} aria-selected={tab==="draw"} aria-pressed={tab==="draw"} onClick={()=>setTab("draw")}>Draw on a map</button>
        <button type="button" role="tab" disabled={locked} aria-selected={tab==="build"} aria-pressed={tab==="build"} onClick={()=>setTab("build")}>Build a loop</button>
        <button type="button" role="tab" disabled={locked} aria-selected={tab==="import"} aria-pressed={tab==="import"} onClick={()=>setTab("import")}>Import GPX / FIT</button>
      </div>
      <div className="setup-dialog-body">
      <RouteDrawer active={tab==="draw"} footer={footer} onUse={route=>{setDrawn(route);setTab("import");}}/>
      {tab==="draw"?null:tab==="import"?<RouteImporter onRide={ride} onBusyChange={setImporting} footer={footer} drawn={drawn}/>:<>
        <div className="route-preview-visual"><RouteMapCanvas map={preview}/></div>
        {stats&&<dl className="route-stats">
          <div><dt>Distance</dt><dd>{toDistance(stats.distanceKm*1000,units).toFixed(1)}<i>{distanceUnit(units)}</i></dd></div>
          <div><dt>Climb</dt><dd>{Math.round(toClimb(stats.climb,units)).toLocaleString()}<i>{climbUnit(units)}</i></dd></div>
          <div><dt>Max grade</dt><dd>{stats.kickUp.toFixed(1)}<i>%</i></dd></div>
          <div><dt>Type</dt><dd>Loop</dd></div>
        </dl>}
        <fieldset disabled={busy} className="route-settings-grid">
          <label className="route-field is-wide">Name<input aria-label="Custom route name" maxLength={80} value={options.name} onChange={e=>change("name",e.target.value)}/></label>
          <label className="route-field">Scenery<select aria-label="Custom route scenery" value={options.world} onChange={e=>change("world",e.target.value)}><option value="alpine">Green mountains</option><option value="fjord">Coast & conifers</option><option value="desert">Desert</option><option value="sunset_dunes">Sunset dunes</option><option value="volcanic">Volcanic</option></select></label>
          <label className="route-field">Seed<input aria-label="Custom route seed" type="number" min={0} max={2147483647} value={options.seed} onChange={e=>change("seed",Number(e.target.value))}/></label>
          <label className="route-field">Distance <output>{units==="imperial"?`${toDistance(options.distanceKm*1000,units).toFixed(1)} mi`:`${options.distanceKm} km`}</output><input aria-label="Custom route distance" type="range" min={1} max={200} step={1} value={options.distanceKm} onChange={e=>change("distanceKm",Number(e.target.value))}/></label>
          <label className="route-field">Hills <output>{options.hilliness<.15?"Flat":options.hilliness<.65?"Rolling":"Climbing"}</output><input aria-label="Custom route hills" type="range" min={0} max={1} step={.05} value={options.hilliness} onChange={e=>change("hilliness",Number(e.target.value))}/></label>
          <label className="route-field is-wide">Corners <output>{options.twistiness<.3?"Flowing":"Twisting"}</output><input aria-label="Custom route corners" type="range" min={0} max={1} step={.05} value={options.twistiness} onChange={e=>change("twistiness",Number(e.target.value))}/></label>
        </fieldset>
        {error&&<p ref={alert} className="route-alert" role="alert">{error}</p>}
        {footer&&createPortal(<><span>Saved alongside your routes · shareable ride link</span><button type="button" className="setup-primary" disabled={busy||!preview} onClick={save}>{busy?"Building…":<>Create & ride <span aria-hidden="true">▸</span></>}</button></>,footer)}
      </>}
      </div>
      <footer ref={setFooter} className="setup-dialog-footer"/>
    </section>
  </div>,document.body);
}
