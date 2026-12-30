// React entry. Single-page app: / is the home page (routes, rider, setup), /routes every route,
// /profile/rides|rider|account your rides, rider & bike and account, /play?map=… is a ride.
// Server returns the same HTML shell for both routes; the router does the rest.
//
// Map load happens BEFORE we mount React so every component (including HUD bits
// rendered outside the R3F Suspense boundary) can call getMap() / getTrack()
// synchronously without crashing.

// Side-effect import: patches three.js fog ShaderChunks with sun-tinted
// fog. Must run before any material is constructed.
import "./scene/atmosphericFog";
// Side-effect import: three's vertex chunk applies the model matrix before the view matrix, so a
// world tens of kilometres across draws exactly about a render origin (see renderOrigin.ts).
import "./scene/renderOrigin";

import { installErrorReports, reportError } from "./errorReport";
import { installNativeApp } from "./native/install";
import { installRadioKeys } from "./ui/radioKeys";
import { createRoot } from "react-dom/client";
import { refreshAccountUntilReached, useAccount } from "./account";
import { bleManager } from "./ble/manager";
import { BrowserRouter, Routes, Route, Navigate, useLocation,useNavigate,Link } from "react-router-dom";
import { Component, type ReactNode, useEffect, useState } from "react";
import { Landing } from "./pages/Landing";
import { RoutesPage } from "./pages/Routes";
import { Profile } from "./pages/Profile";
import { Play } from "./pages/Play";
import { Terrain } from "./pages/Terrain";
import { DEBUG_TOOLS } from "./debugTools";
import { AnimationLab } from "./pages/AnimationLab";
import { loadMapOnce,cancelMapLoad } from "./mapClient";
import {TerrainLoadError} from "./world/realTerrainClient";
import type {MapData} from "@shared/mapFormat";
import {ControllerNavigation} from "./ui/ControllerNavigation";
import {setMenuPage} from "./music/menuMusic";
import {requestErrorMessage} from "./netError";
import {setPendingResume} from "./rideRecorder";
import {getSavedRide,interruptedRide,ridersRide} from "./world/savedRides";
import {RESUME_WITHIN_MS,finishLeftRides} from "./rideAutosave";
import {isCustomRoute,newRoomCode,ROOM_CODE} from "@shared/protocol";

function App() {
  return (
    <BrowserRouter>
      <ControllerNavigation />
      <MenuMusic />
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/routes" element={<RoutesPage />} />
        <Route path="/profile/:tab?" element={<Profile />} />
        <Route path="/rides" element={<Navigate to="/profile/rides" replace />} />
        <Route path="/play" element={<RideRoute />} />
        {/* The terrain viewer is a debug tool: on the owner's machine only (debugTools.ts). */}
        {DEBUG_TOOLS && <Route path="/terrain" element={<Terrain />} />}
        <Route path="/animation-lab" element={<AnimationLab />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

/** The menus' music plays on the home page, All routes and the profile; a ride stops it. */
function MenuMusic() {
  const { pathname } = useLocation();
  useEffect(() => setMenuPage(pathname === "/" || pathname.startsWith("/routes") || pathname.startsWith("/profile")), [pathname]);
  return null;
}

function dismissSplash() {
  const splash = document.getElementById("boot-splash");
  if (!splash) return;
  splash.style.opacity = "0";
  setTimeout(() => splash.remove(), 230);
}

function RideRoute(){
  const navigate=useNavigate();
  const {search}=useLocation(),hasMap=new URLSearchParams(search).has("map");
  const [retry,setRetry]=useState(0),[status,setStatus]=useState({key:"",ready:false,error:""});
  const [progress,setProgress]=useState("");
  const [fallback,setFallback]=useState<MapData|null>(null);
  useEffect(()=>{
    if(!hasMap)return;
    // Your own route is private: it rides in a room of its own, and its address is the invite.
    const query=new URLSearchParams(search);
    if(isCustomRoute(query.get("map")??"")&&!ROOM_CODE.test(query.get("room")??"")){query.set("room",newRoomCode());navigate({search:`?${query}`},{replace:true});return;}
    let alive=true;setStatus({key:search,ready:false,error:""});setProgress("");setFallback(null);
    // `?resume=` continues a ride saved in this browser; a missing or unreadable save starts fresh.
    // Without it, a ride a crash or reload interrupted on this route minutes ago carries on.
    const params=new URLSearchParams(search),resumeId=params.get("resume");setPendingResume(null);
    // "Ride again" (`?restart=`) is a new ride: the one just left is still being saved as ended.
    const saved=(resumeId?getSavedRide(resumeId):params.has("restart")?Promise.resolve(undefined):interruptedRide(params.get("map")??"",RESUME_WITHIN_MS).then(r=>{const a=useAccount.getState();return r&&ridersRide(r,a.status,a.user?.id)?r:undefined;})).catch(()=>undefined);
    Promise.all([loadMapOnce(message=>{if(alive)setProgress(message);}),saved]).then(([,ride])=>{if(alive){setPendingResume(ride&&!ride.finished?ride:null);setStatus({key:search,ready:true,error:""});}},error=>{if(alive){setStatus({key:search,ready:false,error:requestErrorMessage(error)});if(error instanceof TerrainLoadError)setFallback(error.fallback);}});
    return ()=>{alive=false;cancelMapLoad();};
  },[search,hasMap,retry]);
  if(!hasMap)return <Navigate to={"/"+search} replace />;
  if(status.key===search && status.ready)return <Play key={search} />;
  // Same cockpit card as the world-loading overlay that follows, so the hand-over is seamless.
  return <div className="op-loading route-status" role={status.error?"alert":"status"}>
    <div className="op-loading-content">
      <div className="op-loading-head">
        <span className="op-loading-kicker">{!status.error&&<span className="op-loading-dot" />}{status.error?"ROUTE UNAVAILABLE":"PREPARING ROUTE"}</span>
      </div>
      <h1 className="op-loading-title">{status.error?"Couldn’t load this route":"Loading route"}</h1>
      <p className="route-status-message op-mono">{status.error||progress||"Fetching the route and its road geometry"}</p>
      {!status.error&&<div className="op-loading-progress"><span className="op-loading-progress-fill route-status-indeterminate" /></div>}
      {status.error&&<div className="route-status-actions">
    <button type="button" className="setup-primary" onClick={()=>setRetry(n=>n+1)}>Retry</button>
    {fallback && <button type="button" className="setup-text-button" onClick={async()=>{
      try{setStatus(s=>({...s,error:""}));setProgress("Saving route with generated scenery…");
        const response=await fetch("/api/routes",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(fallback)}),result=await response.json();
        if(!response.ok||!result.ok)throw new Error(result.error||"Could not save the fallback route.");
        const url=new URL(location.href);url.searchParams.set("map",result.map.meta.routeId);navigate(url.pathname+url.search);
      }catch(error){setStatus(s=>({...s,error:requestErrorMessage(error)}));}
    }}>Use generated scenery</button>}
    <Link className="setup-text-button" to="/">Choose a route</Link>
      </div>}
      {!status.error&&<Link className="setup-text-button route-status-back" to="/">Choose a route</Link>}
    </div>
  </div>;
}

// Errors in this browser reach the server log (errorReport.ts), from the first line on.
installErrorReports();
installRadioKeys();
installNativeApp();

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");

/** A crash anywhere must not leave a blank page (riders, search engines and Google's sign-in review
 *  saw nothing at all when the 3D canvas failed): say what OpenPack is and offer a reload. */
class RootBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) { console.error("[app] crashed:", error); reportError(error, "root"); document.getElementById("boot-splash")?.remove(); }
  render() {
    if (!this.state.failed) return this.props.children;
    return <main className="static-home">
      <h1>OpenPack</h1>
      <p className="static-lead">A free indoor cycling game in your browser.</p>
      <p>Something went wrong while starting the game in this browser. Reloading usually helps; OpenPack needs a browser with JavaScript and WebGL.</p>
      <p><button type="button" className="setup-primary" onClick={() => location.reload()}>Reload</button></p>
      <p><a href="/privacy">Privacy Policy</a> · <a href="/terms">Terms of Service</a></p>
    </main>;
  }
}

function mount() {
  // index.html's description (what crawlers and pages without script read) goes at once: the splash
  // left before React's first paint, and that text flashed up in between.
  root!.replaceChildren();
  createRoot(root!).render(<RootBoundary><App /></RootBoundary>);
  // Signed in or a guest: nothing waits for it, riding never needs it.
  // Rides left by closing the tab are finished once they can no longer carry on by themselves.
  refreshAccountUntilReached(()=>void finishLeftRides().catch(()=>{}));
  // The trainer and sensors paired here before, reconnected without a trip to Setup.
  bleManager.autoRestore();
  requestAnimationFrame(dismissSplash);
}

// The route gate also handles failed fetches and SPA route switches.
mount();
