// Draw on a map (Custom route): a route made the way Strava's route builder makes one. Click the
// map to add a point; the road between points is found by the server's bike router (routePlanner.ts:
// on a road bike, or on gravel), drag a point to move it, click one to take it out. Undo, back to the
// start (a loop), out and back, reverse. The finished line is a GPS track like an imported file's,
// and goes the same way (RouteImporter): real-world scenery or a stylised one, then ride.
import {useEffect,useMemo,useReducer,useRef,useState} from "react";
import {createPortal} from "react-dom";
import type * as MapLibre from "maplibre-gl";
import {climb as toClimb,climbUnit,distance as toDistance,distanceUnit,useUnits} from "../units";
import {routeFromPoints,type RouteImport} from "../world/routeImport";
import {routeStats} from "@shared/routeStats";
import {ElevationCanvas} from "./RouteImporter";
import {TOUCH_ONLY} from "../input";
import {drawnRoute,legKey,samePoint,type DrawPoint,type DrawProfile,type DrawnLeg} from "../world/routeDraw";

/** The map: OpenFreeMap's dark style (OpenStreetMap, key-free; the same data the real-world scenery
 *  is built from), repainted in the HUD's dark (MAP_PAINT): as shipped its streets are #181818 on
 *  #0c0c0c and its water and labels near-black, too faint to plan a route on. */
const MAP_STYLE="https://tiles.openfreemap.org/styles/dark";
/** Paint over the dark style, by layer: the panels' near-black ground, water blue, woods and parks
 *  green, streets in three greys by class, labels light enough to read. Layers a style lacks are skipped. */
const MAP_PAINT:[string,"background-color"|"fill-color"|"line-color"|"text-color",string][]=[
  ["background","background-color","#0b0e13"],["landuse_residential","fill-color","#10141b"],["building","fill-color","#161b23"],
  ["landcover_wood","fill-color","#10201a"],["landuse_park","fill-color","#10201a"],
  ["water","fill-color","#0f2638"],["waterway","line-color","#1a4260"],["water_name","text-color","#6d9cc0"],
  ["highway_path","line-color","#39404a"],["highway_minor","line-color","#3e4550"],
  ["highway_major_casing","line-color","#262b33"],["highway_major_inner","line-color","#5d6672"],["highway_major_subtle","line-color","#3e4550"],
  ["highway_motorway_casing","line-color","#262b33"],["highway_motorway_inner","line-color","#76808d"],["highway_motorway_subtle","line-color","#3e4550"],
  ["railway","line-color","#2c323b"],["railway_minor","line-color","#2c323b"],["railway_transit","line-color","#2c323b"],
  ["highway_name_other","text-color","#8b949e"],["highway_name_motorway","text-color","#9aa3ad"],
  ...["place_other","place_suburb","place_village","place_town","place_city","place_city_large","place_state","place_country_other","place_country_minor","place_country_major"].map(id=>[id,"text-color","#aab3bd"] as [string,"text-color",string]),
];
/** Where the map opens before the rider has drawn anything: the world, waiting for a search. */
const FIRST_VIEW={center:[12,35] as [number,number],zoom:1.6};
const VIEW_KEY="op:drawView",MAX_POINTS=60;
/** Legs asked of the planner at once (it takes four a second per rider), and the wait before a leg
 *  it was too busy for, or couldn't reach, is asked again (ms). */
const MAX_ASKING=4,RETRY_MS=1500;

let maplibre:Promise<typeof MapLibre>|null=null;
/** MapLibre, served by this server from its package (outside the game's bundle: only this tab needs
 *  it), with its stylesheet. */
function loadMapLibre():Promise<typeof MapLibre>{
  if(!maplibre){
    const css=document.createElement("link");css.rel="stylesheet";css.href="/vendor/maplibre-gl/maplibre-gl.css";document.head.appendChild(css);
    // A URL made at run time: the bundler leaves the import to the browser.
    maplibre=import(new URL("/vendor/maplibre-gl/maplibre-gl.mjs",location.href).href) as Promise<typeof MapLibre>;
    maplibre.catch(()=>{maplibre=null;});
  }
  return maplibre;
}

interface Place {name:string;detail:string;lon:number;lat:number;bbox?:[number,number,number,number]}

/** Kept mounted while the workshop is open (`active`: its tab is shown), so a drawing survives a
 *  look at the other tabs and the way back from the importer's preview. */
export function RouteDrawer({active,onUse,footer}:{active:boolean;onUse:(route:RouteImport)=>void;footer:HTMLElement|null}){
  const units=useUnits(s=>s.units);
  const [points,setPoints]=useState<DrawPoint[]>([]),[undo,setUndo]=useState<DrawPoint[][]>([]);
  const [profile,setProfile]=useState<DrawProfile>("road");
  const [error,setError]=useState(""),[mapState,setMapState]=useState<"loading"|"ready"|"failed">("loading");
  const [query,setQuery]=useState(""),[places,setPlaces]=useState<Place[]>([]),[placeName,setPlaceName]=useState("");
  // Legs as the router answers them, by their two ends and the profile; each answer redraws.
  const legs=useRef(new Map<string,DrawnLeg>()),asking=useRef(0),[legsSeen,legArrived]=useReducer((n:number)=>n+1,0);
  const retryTimer=useRef<ReturnType<typeof setTimeout>|null>(null),[retries,retry]=useReducer((n:number)=>n+1,0);
  const box=useRef<HTMLDivElement>(null),map=useRef<MapLibre.Map|null>(null),lib=useRef<typeof MapLibre|null>(null),markers=useRef<MapLibre.Marker[]>([]);
  // A place just picked fills the search box: that isn't a new search.
  const picked=useRef(false);
  // The map's handlers are set once; they read the route as it is now.
  const now=useRef({points});now.current={points};

  const change=(next:DrawPoint[])=>{
    if(next.length>MAX_POINTS){setError(`A route takes up to ${MAX_POINTS} points.`);return;}
    setUndo(u=>[...u.slice(-49),now.current.points]);setPoints(next);setError("");
  };
  const add=(p:DrawPoint)=>{const pts=now.current.points,last=pts[pts.length-1];if(last&&samePoint(last,p))return;change([...pts,p]);};
  /** Point `i` moved (`to`) or taken out (null). A loop's start is also its end: both go together. */
  const edit=(i:number,to:DrawPoint|null)=>{
    const pts=now.current.points,loop=pts.length>2&&samePoint(pts[0],pts[pts.length-1]);
    if(to){const next=pts.slice();next[i]=to;if(loop&&i===0)next[next.length-1]=to;change(next);return;}
    if(loop&&i===0){const rest=pts.slice(1,-1);change(rest.length>1?[...rest,rest[0]]:rest);return;}
    change(pts.filter((_,j)=>j!==i));
  };

  // The map, once.
  useEffect(()=>{
    let live=true;
    loadMapLibre().then(ml=>{
      if(!live||!box.current)return;
      lib.current=ml;
      let view=FIRST_VIEW;try{const kept=JSON.parse(localStorage.getItem(VIEW_KEY)??"null");if(kept&&Number.isFinite(kept.zoom))view=kept;}catch{}
      let m:MapLibre.Map;
      // No WebGL here (a locked-down browser): the map can't be drawn; the other tabs still work.
      try{m=new ml.Map({container:box.current,style:MAP_STYLE,center:view.center,zoom:view.zoom,attributionControl:{compact:true},dragRotate:false,pitchWithRotate:false,touchPitch:false,doubleClickZoom:false});}
      catch{setMapState("failed");return;}
      m.touchZoomRotate.disableRotation();
      m.addControl(new ml.NavigationControl({showCompass:false}),"bottom-right");
      m.on("load",()=>{
        for(const [layer,prop,value] of MAP_PAINT)if(m.getLayer(layer))m.setPaintProperty(layer,prop,value);
        m.addSource("route",{type:"geojson",data:{type:"FeatureCollection",features:[]}});
        m.addLayer({id:"route-casing",type:"line",source:"route",filter:["==",["get","state"],"done"],layout:{"line-cap":"round","line-join":"round"},paint:{"line-color":"#05070b","line-width":8,"line-opacity":.85}});
        m.addLayer({id:"route-line",type:"line",source:"route",filter:["==",["get","state"],"done"],layout:{"line-cap":"round","line-join":"round"},paint:{"line-color":"#f0c93a","line-width":4}});
        m.addLayer({id:"route-wait",type:"line",source:"route",filter:["!=",["get","state"],"done"],layout:{"line-cap":"round"},paint:{"line-color":["case",["==",["get","state"],"failed"],"#ff6b5b","#e6edf3"],"line-width":2.5,"line-dasharray":[1.5,1.5],"line-opacity":.8}});
        setMapState("ready");
      });
      m.on("click",e=>add({lon:+e.lngLat.lng.toFixed(6),lat:+e.lngLat.lat.toFixed(6)}));
      m.on("moveend",()=>{try{const c=m.getCenter();localStorage.setItem(VIEW_KEY,JSON.stringify({center:[+c.lng.toFixed(4),+c.lat.toFixed(4)],zoom:+m.getZoom().toFixed(2)}));}catch{}});
      m.on("error",e=>{if(!m.isStyleLoaded()&&/style|fetch/i.test(String(e.error?.message)))setMapState("failed");});
      map.current=m;
    }).catch(()=>{if(live)setMapState("failed");});
    return()=>{live=false;if(retryTimer.current)clearTimeout(retryTimer.current);markers.current.forEach(k=>k.remove());markers.current=[];map.current?.remove();map.current=null;};
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  // Back on this tab: the map measures its box again (it was hidden).
  useEffect(()=>{if(active)map.current?.resize();},[active]);

  // Ask the router for the legs not yet known, a few at a time. A leg it was too busy for, or that
  // couldn't reach it, is asked again shortly; one with no road stays refused until the points move.
  useEffect(()=>{
    for(let i=1;i<points.length&&asking.current<MAX_ASKING;i++){
      const a=points[i-1],b=points[i],key=legKey(a,b,profile);
      if(samePoint(a,b)||legs.current.has(key))continue;
      legs.current.set(key,{state:"pending"});asking.current++;
      const later=()=>{legs.current.delete(key);if(!retryTimer.current)retryTimer.current=setTimeout(()=>{retryTimer.current=null;retry();},RETRY_MS);};
      const q=new URLSearchParams({profile,from:`${a.lon},${a.lat}`,to:`${b.lon},${b.lat}`});
      fetch(`/api/routes/plan?${q}`).then(r=>r.json().then(j=>({status:r.status,j}))).then(({status,j})=>{
        if(j.ok)legs.current.set(key,{state:"done",...j.leg});
        else if(status===429||status>=500)later();
        else{legs.current.set(key,{state:"failed",error:j.error??"No road found."});setError(j.error??"No road found.");}
      }).catch(later).finally(()=>{asking.current--;legArrived();});
    }
  },[points,profile,legsSeen,retries]);

  const route=useMemo(()=>drawnRoute(points,profile,legs.current),[points,profile,legsSeen]);
  // The route as the game reads a GPS track: its numbers, its profile, ready to ride (or why not).
  const [preview,unrideable]=useMemo<[RouteImport|null,string]>(()=>{
    if(!route.complete||route.coords.length<4)return [null,""];
    try{return [routeFromPoints(placeName?`${placeName} ride`:"Drawn route",route.coords.map(([lon,lat,ele])=>({lon,lat,...(ele===null?{}:{ele})})),"gpx"),""];}
    catch(e){return [null,(e as Error).message];}
  },[route,placeName]);
  const stats=useMemo(()=>preview?routeStats(preview.map):null,[preview]);

  // The line, as legs arrive.
  useEffect(()=>{
    if(mapState!=="ready")return;
    (map.current?.getSource("route") as MapLibre.GeoJSONSource|undefined)?.setData({type:"FeatureCollection",features:route.lines.map(l=>({type:"Feature",properties:{state:l.state},geometry:{type:"LineString",coordinates:l.coords}}))});
  },[route,mapState]);
  // The points, when they change (not with each leg: that would drop a pin being dragged).
  useEffect(()=>{
    const m=map.current,ml=lib.current;if(!m||!ml||mapState!=="ready")return;
    markers.current.forEach(k=>k.remove());
    // A loop's last point is its start: one pin for both.
    const loop=points.length>2&&samePoint(points[0],points[points.length-1]),shown=loop?points.length-1:points.length;
    markers.current=points.slice(0,shown).map((p,i)=>{
      const el=document.createElement("button");el.type="button";el.className="route-draw-pin";
      el.dataset.kind=i===0?"start":i===shown-1&&!loop?"end":"via";
      el.setAttribute("aria-label",i===0?"Start: drag to move, click to remove":`Point ${i+1}: drag to move, click to remove`);
      const k=new ml.Marker({element:el,draggable:true}).setLngLat([p.lon,p.lat]).addTo(m);
      let dragged=false;
      k.on("dragstart",()=>{dragged=true;});
      k.on("dragend",()=>{const at=k.getLngLat();edit(i,{lon:+at.lng.toFixed(6),lat:+at.lat.toFixed(6)});});
      el.addEventListener("click",e=>{e.stopPropagation();if(dragged){dragged=false;return;}edit(i,null);});
      el.addEventListener("dblclick",e=>e.stopPropagation());
      return k;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[points,mapState]);

  // Places: what the rider types, nearest the map's view first.
  useEffect(()=>{
    if(picked.current){picked.current=false;return;}
    const q=query.trim();if(q.length<2){setPlaces([]);return;}
    const owner=new AbortController(),c=map.current?.getCenter();
    const timer=setTimeout(()=>{
      const params=new URLSearchParams({q});if(c)params.set("near",`${c.lng.toFixed(4)},${c.lat.toFixed(4)}`);
      fetch(`/api/places?${params}`,{signal:owner.signal}).then(r=>r.json()).then(j=>setPlaces(j.ok?j.places:[])).catch(()=>{});
    },350);
    return()=>{clearTimeout(timer);owner.abort();};
  },[query]);
  const goTo=(p:Place)=>{
    const m=map.current;picked.current=true;setPlaces([]);setQuery(p.name);setPlaceName(p.name);if(!m)return;
    if(p.bbox)m.fitBounds([[p.bbox[0],p.bbox[1]],[p.bbox[2],p.bbox[3]]],{padding:40,maxZoom:14,duration:900});else m.flyTo({center:[p.lon,p.lat],zoom:13,duration:900});
  };
  const locate=()=>navigator.geolocation?.getCurrentPosition(pos=>map.current?.flyTo({center:[pos.coords.longitude,pos.coords.latitude],zoom:13,duration:900}),()=>setError("Your browser didn't share where you are. Search for a place instead."),{timeout:10000});

  const n=points.length,closed=n>2&&samePoint(points[0],points[n-1]);
  const tools:[string,string,boolean,()=>void][]=[
    ["Undo","Take back the last change",undo.length>0,()=>{setPoints(undo[undo.length-1]);setUndo(u=>u.slice(0,-1));setError("");}],
    ["Back to start","Route from the last point back to the start: a loop",n>=2&&!closed,()=>add(points[0])],
    ["Out and back","Ride back the way you came",n>=2&&!closed&&2*n-1<=MAX_POINTS,()=>change([...points,...points.slice(0,-1).reverse()])],
    ["Reverse","Ride it the other way",n>=2,()=>change(points.slice().reverse())],
    ["Clear","Start again",n>0,()=>change([])],
  ];
  const tap=TOUCH_ONLY?"Tap":"Click",hint=n===0?`${tap} the map where your ride starts.`:n===1?`${tap} where it goes next: the road between is found for you.`:`Drag a point to move it, ${tap.toLowerCase()} one to take it out.`;
  // Steps on the way: not a refusal (the route still rides), but said, so the rider can drag around them.
  const steps=route.steps>0?`The route takes ${Math.round(toClimb(route.steps,units))} ${climbUnit(units)} of steps: drag a point to ride around them.`:"";
  const unpaved=route.length>0?route.unpaved/route.length:0,status=error||unrideable||steps;

  return <div className="route-draw" hidden={!active}>
    <div className="route-draw-map">
      <div ref={box} className="route-draw-canvas" role="application" aria-label="Map: click to add a point to your route"/>
      {mapState!=="ready"&&<p className="route-draw-wait">{mapState==="failed"?"The map didn't load: this browser can't draw it, or the connection dropped. Build a loop or import a file instead.":"Loading the map…"}</p>}
      <div className="route-draw-search">
        <input type="search" className="bare-input" aria-label="Search a place" placeholder="Search a place" value={query} onChange={e=>setQuery(e.target.value)}
          // Escape closes the list, then empties the box, before it closes the workshop.
          data-own-escape={places.length||query?"":undefined}
          onKeyDown={e=>{if(e.key==="Enter"&&places[0])goTo(places[0]);if(e.key==="Escape"){if(places.length)setPlaces([]);else setQuery("");}}}/>
        <button type="button" className="route-draw-locate" onClick={locate} aria-label="Go to where I am" title="Go to where I am">◎</button>
        {places.length>0&&<ul role="listbox" aria-label="Places">{places.map(p=><li key={`${p.lon},${p.lat}`} role="option" aria-selected={false}><button type="button" onClick={()=>goTo(p)}><strong>{p.name}</strong>{p.detail&&<small>{p.detail}</small>}</button></li>)}</ul>}
      </div>
      <div className="route-draw-profile" role="radiogroup" aria-label="Roads">
        {(["road","gravel"] as const).map(p=><button key={p} type="button" role="radio" aria-checked={profile===p} onClick={()=>setProfile(p)}>{p==="road"?"Road":"Gravel"}</button>)}
      </div>
      <p className="route-draw-hint">{hint}</p>
    </div>
    <div className="route-draw-tools">{tools.map(([label,title,on,act])=><button key={label} type="button" className="setup-text-button" title={title} disabled={!on} onClick={act}>{label}</button>)}</div>
    <dl className="route-stats">
      <div><dt>Distance</dt><dd>{toDistance(route.length,units).toFixed(1)}<i>{distanceUnit(units)}</i></dd></div>
      <div><dt>Climb</dt><dd>{stats?Math.round(toClimb(stats.climb,units)).toLocaleString():"—"}<i>{climbUnit(units)}</i></dd></div>
      <div><dt>Max grade</dt><dd>{stats?stats.kickUp.toFixed(1):"—"}<i>%</i></dd></div>
      <div><dt>Off tarmac</dt><dd>{route.length>0?Math.round(unpaved*100):"—"}<i>%</i></dd></div>
    </dl>
    {/* The profile and the status line keep their room, so the map never moves under a click. */}
    <div className="route-preview-visual route-draw-elevation">{preview?<ElevationCanvas map={preview.map}/>:<p className="route-draw-empty">The climbs show here as the route takes shape.</p>}</div>
    <p className="route-draw-status" role={status?"alert":undefined}>{status}</p>
    {active&&footer&&createPortal(<><span>Roads by BRouter · map © OpenStreetMap</span><button type="button" className="setup-primary" disabled={!preview} onClick={()=>preview&&onUse(preview)}>Next: ride it <span aria-hidden="true">▸</span></button></>,footer)}
  </div>;
}
