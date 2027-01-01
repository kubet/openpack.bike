// Landing — cockpit shell over a cinematic procedural biome.
//
// The WebGL background is a per-biome procedural scene (alpine / fjord /
// desert / sunset_dunes / volcanic) that renders instantly. The biome
// matches the route currently highlighted in the rail; on selection the
// drone camera lifts into the sky, the biome swaps at the apex (hidden by
// a CSS focus-pull blur), then descends onto the new biome's road —
// physically arcing between worlds rather than hard-cutting.

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { climb as toClimb, climbUnit, distance as toDistance, distanceUnit, fmtClimb, fmtDistance, speed as toSpeed, useUnits, type Units } from "../units";
import { useLocation, useNavigate } from "react-router-dom";
import { Canvas } from "@react-three/fiber";
import { BiomeBackdrop, resolveBiome } from "../scene/Backdrop";
import { canDraw3d, useLiteRendering } from "../renderQuality";
import { AssetBoundary } from "../scene/AssetBoundary";
import type { MapData } from "@shared/mapFormat";
import {DeviceConnections} from "../ui/DeviceConnections";
import {useSavedRoutes,forgetRoute,measureKeptRoutes,routeKindLabel,type SavedRoute} from "../world/savedRoutes";
import {ghostRoutes} from "../world/savedRides";
import {modeRail,orderRoutes,routeSuits,routeTitle,weatherLabel} from "../world/routeList";
import {coachMissing} from "../coach";
import {useSensors} from "../ble/state";
import {track} from "../umami";
import {isCustomRoute} from "@shared/protocol";
import {readCoachId} from "@shared/coachPlan";
import {readRideLog} from "../world/rideLog";
import {routeBadges} from "../routeBadges";
import {CustomRouteDialog} from "../ui/CustomRouteDialog";
import {TrainerCheck} from "../ui/TrainerCheck";
import {windForWeather} from "@shared/ridePhysics";
import {routeStats} from "@shared/routeStats";
import {TopBar} from "../ui/TopBar";
import { CREDITS_PAGE } from "../mapCredit";
import {ModeDetail,ModeTabs,useRaceLength,type ModeEvents} from "../ui/ModePanel";
import {getEvent,quickRace,type RideEvent} from "../events";
import {RIDE_MODES,planParams,raceDistances,useRidePlan,type RidePlan} from "../ridePlan";
import {useAccount, type Friend} from "../account";
import {weekRidden, weekTicker} from "../weekGoal";
import {useGame} from "../store";
import type {MapListing} from "../world/catalog";
import { useRaceNeed } from "../raceAccessState";
import { lapClock } from "../segmentBoards";

/** `byMap`: people riding each route's open room now (the Go API's lobbies). */
interface LiveStatus { riding: number; pack: number; ping: number[]; online: boolean; byMap: Record<string, number> }

/** Server status and measured round-trip, polled while the page is open. */
function useLiveStatus(): LiveStatus {
  const [status, setStatus] = useState<LiveStatus>({ riding: 0, pack: 0, ping: [], online: true, byMap: {} });
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      const t0 = performance.now();
      try {
        const r = await fetch("/api/status", { cache: "no-store" }), j = await r.json() as { ok: boolean; riding: number; pack: number };
        const rtt = performance.now() - t0;
        const lobbies = await fetch("/api/v1/lobbies", { cache: "no-store" }).then(r => r.ok ? r.json() as Promise<{ lobbies: { map: string; riders: number }[] }> : null).catch(() => null);
        const byMap: Record<string, number> = {};
        for (const l of lobbies?.lobbies ?? []) byMap[l.map] = (byMap[l.map] ?? 0) + l.riders;
        if (alive && j.ok) setStatus(s => ({ riding: j.riding, pack: j.pack, online: true, ping: [...s.ping, rtt].slice(-PING_KEPT), byMap: JSON.stringify(byMap) === JSON.stringify(s.byMap) ? s.byMap : byMap }));
      } catch { if (alive) setStatus(s => ({ ...s, online: false })); }
    };
    poll();
    const id = setInterval(poll, 3000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  return status;
}

/** Your routes shown on the home page's list (the rest are a click away, in All routes). */
const YOURS_IN_RAIL = 3;

function storedNumber(key: string): number { try { return Number(localStorage.getItem(key)) || 0; } catch { return 0; } }

/** A phone, upright or sideways (the home page's phone layout, styles.css "Phones"). */
const PHONE_WIDTH = typeof matchMedia === "function" && matchMedia("(max-width: 720px), (pointer: coarse) and (max-height: 500px)").matches;

export function Landing() {
  const lite = useLiteRendering(), webgl = canDraw3d();
  const nav = useNavigate();
  const [maps, setMaps] = useState<MapListing[]>([]);
  const savedRoutes=useSavedRoutes(s=>s.routes);
  // Your routes kept before their grades were measured: measured now, so the modes can match them.
  useEffect(()=>{void measureKeptRoutes();},[]);
  const live = useLiveStatus();
  // How often each route has been ridden on this device (from the ride log).
  const ridden = useMemo(() => { const counts = new Map<string, number>(); for (const r of readRideLog()) counts.set(r.route, (counts.get(r.route) ?? 0) + 1); return counts; }, []);
  // The catalog routes ridden whole (routeBadges.ts): ticked in the rail; read again once the
  // account answers (its badges from other devices join them).
  const accountStatus = useAccount(s => s.status), badges = useMemo(() => routeBadges(), [accountStatus]);
  const allMaps=useMemo(()=>[...savedRoutes,...maps.filter(m=>!savedRoutes.some(r=>r.name===m.name))],[maps,savedRoutes]);
  // In order (routeList.ts): your routes, newest first; then the open road, with the routes people
  // ride now first, then the ones you ride most, then shortest first.
  const ordered=useMemo(()=>orderRoutes(allMaps,new Map(Object.entries(live.byMap)),ridden),[allMaps,live.byMap,ridden]);
  // The rail: your newest few routes, then the open road. All routes (search, time and terrain,
  // rename) are on their own page.
  // Only the routes the mode can be ridden on (routeList.ts): a workout's training roads, a ghost
  // race's ridden ones; yours as well as the open road.
  const mode=useRidePlan(s=>s.mode);
  // Routes with a ride of yours to race (saved rides, the ghost's own source); null while read.
  const [ghostsKept,setGhostsKept]=useState<ReadonlyMap<string,readonly number[]>|null>(null),ghosts=useMemo(()=>ghostsKept??new Map<string,number[]>(),[ghostsKept]);
  const accountId=useAccount(a=>a.user?.id);
  useEffect(()=>{let live=true;void ghostRoutes(accountStatus,accountId).then(g=>{if(live)setGhostsKept(g);});return()=>{live=false;};},[accountStatus,accountId]);
  const suits=useMemo(()=>routeSuits(mode,ghosts),[mode,ghosts]);
  const rail=useMemo(()=>modeRail(mode,ordered.open,ghosts),[mode,ordered,ghosts]);
  const yoursFit=useMemo(()=>suits?ordered.yours.filter(suits):ordered.yours,[ordered,suits]);
  const railYours=yoursFit.slice(0,YOURS_IN_RAIL),railMaps=useMemo(()=>[...railYours,...rail.routes],[yoursFit,rail]);
  // The route you rode last is selected when you come back.
  const [selected, setSelected] = useState<string>(() => { try { return localStorage.getItem("openpack:map") ?? ""; } catch { return ""; } });
  const [previewMap, setPreviewMap] = useState<MapData | null>(null);
  // Lifetime distance on this device, in the rider's units.
  const units = useUnits(s => s.units), totalMetres = useMemo(() => storedNumber("op:totalMetres"), []), totalKm = Math.floor(toDistance(totalMetres, units));
  // Dialogs on this page; `/?setup=route|import` opens the route workshop directly.
  const { search } = useLocation();
  const setupParam = new URLSearchParams(search).get("setup");
  const [routeDialog, setRouteDialog] = useState<"draw" | "import" | null>(() => setupParam === "import" ? "import" : setupParam === "route" ? "draw" : null);
  const [checkOpen, setCheckOpen] = useState(false);
  // Back from connecting an app (Strava's sign-in returns here): the profile's Account tab says how it went.
  useEffect(() => {
    const q = new URLSearchParams(location.search), connected = q.get("connected"), problem = q.get("connect_error");
    if (!connected && !problem) return;
    const back = new URLSearchParams();
    if (connected) back.set("connected", connected);
    if (problem) back.set("connect_error", problem);
    nav(`/profile/account?${back}`, { replace: true });
  }, []);
  useEffect(() => { if (setupParam === "import" || setupParam === "route") setRouteDialog(setupParam === "import" ? "import" : "draw"); }, [setupParam]);
  const closeRouteDialog = () => { setRouteDialog(null); if (setupParam) nav("/", { replace: true }); };

  // Fetch map catalog; while the server is unreachable, keep retrying.
  useEffect(() => {
    let alive = true, retry = 0;
    const load = () => fetch("/api/maps")
      .then((r) => r.json())
      .then((j: { ok: boolean; maps?: MapListing[] }) => {
        if (!alive) return;
        if (!j.ok || !j.maps) throw new Error("catalog unavailable");
        setMaps(j.maps);
      })
      .catch(() => { if (alive) retry = window.setTimeout(load, 3000); });
    load();
    return () => { alive = false; clearTimeout(retry); };
  }, []);

  // The route you chose, when the mode can be ridden on it; else the first that suits the mode (none:
  // nothing to start). Your choice is kept for the modes that take it.
  const active = useMemo(() => allMaps.find((m) => m.name === selected && (!suits || suits(m))) ?? (suits ? railMaps[0] : allMaps[0]), [allMaps, selected, suits, railMaps]);
  // Fetch the active route's preview track.
  useEffect(() => {
    const name = active?.name;
    // Nothing to ride in this mode: no route shown, not the last one's (nor while the next loads).
    setPreviewMap(null);
    if (!name) return;
    let alive = true;
    fetch(`/api/maps/${encodeURIComponent(name)}`)
      .then((r) => r.json())
      .then((j: { ok: boolean; map?: MapData }) => {
        if (alive && j.ok && j.map) setPreviewMap(j.map);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [active?.name]);
  const biome = useMemo(() => resolveBiome(active?.world, active?.biome), [active?.world, active?.biome]);
  const profile = useMemo(() => previewMap ? routeStats(previewMap) : null, [previewMap]);
  // Ticker: facts about you and the pack — nothing invented, and nothing the page already shows (the
  // route is its card; importing a GPX, the Custom route button).
  // The week against the rider's goal (weekGoal.ts), first: the line the home opens on.
  const week = useAccount(s => s.week), streak = useAccount(s => s.progress?.streakWeeks ?? 0), goal = useGame(g => g.myWeekGoal);
  const ticker = useMemo(() => {
    const items: { tag: string; body: string }[] = [];
    const weekBody = accountStatus === "signedIn" ? weekTicker(weekRidden(week), goal, streak) : null;
    if (weekBody) items.push({ tag: "WEEK", body: weekBody });
    const pb = active ? storedNumber(`op:pb:${active.title}`) || storedNumber(`op:pb:${active.name}`) : 0;
    if (pb) items.push({ tag: "PB", body: `${active!.title} · ${lapClock(pb)}` });
    if (live.riding) items.push({ tag: "LIVE", body: `${live.riding} ${live.riding === 1 ? "RIDER" : "RIDERS"} ON THE ROAD NOW` });
    if (live.pack) items.push({ tag: "PACK", body: `${live.pack} PACK RIDERS ROLL WITH YOU · SIT ON A WHEEL, SAVE UP TO 40%` });
    if (totalKm) items.push({ tag: "YOU", body: `${totalKm.toLocaleString()} ${distanceUnit(units).toUpperCase()} RIDDEN ON OPENPACK` });
    // Route badges (routeBadges.ts): how many of the catalog's are ridden whole, and the shortest still to do.
    const catalog = ordered.open.filter(m => !("saved" in m)), done = catalog.filter(m => badges[m.name]).length;
    const next = catalog.filter(m => !badges[m.name]).sort((a, b) => a.length - b.length)[0];
    if (catalog.length) items.push({ tag: "BADGES", body: !done ? "RIDE A ROUTE WHOLE ON A TRAINER OR POWER METER: IT'S TICKED OFF ✓" : next ? `${done} OF ${catalog.length} ROUTES RIDDEN WHOLE · NEXT: ${next.title.toUpperCase()}, ${fmtDistance(next.length, units, 1).toUpperCase()}` : `ALL ${catalog.length} ROUTES RIDDEN WHOLE` });
    return items;
  }, [active, live.riding, live.pack, totalKm, units, ordered.open, badges, accountStatus, week, goal, streak]);

  // The mode the ride starts with (ridePlan.ts); a group ride's private room has its code from here,
  // so its invite link can go out before the ride.
  const plan = useRidePlan(), room = plan.room;
  // A loop or not, from the listing (the route chosen, not the last one's map while this one loads).
  const closed = typeof active?.closed === "boolean" ? active.closed : previewMap ? previewMap.closed !== false : true;
  const race = useRaceLength(active?.length, closed);
  const invite = active ? `${location.origin}/play?map=${encodeURIComponent(active.name)}&room=${room}` : "";
  // Work me out needs a smart trainer (and a heart-rate strap for the hardest): until then it says so.
  useSensors(s => s.devices); useSensors(s => s.sources);
  const coachNeeds = plan.mode === "coach" ? (c => c ? coachMissing(c.goal, c.minutes) : null)(readCoachId(plan.coach)) : null;
  // A race needs an account and measured power (raceAccess.ts): signed out, the button signs you in.
  const raceNeeds = useRaceNeed(), raceBlocked = plan.mode === "race" ? raceNeeds : null;
  // A group ride needs an account too (the owner's call): signed out, the button signs you in.
  const groupBlocked = plan.mode === "group" && accountStatus !== "signedIn";
  /** `made`: a route just made in the workshop (not the rail's): it takes the mode only if it suits it
   *  (a hilly drawing in Workout rides free), and a race a length that fits it. */
  const starting = useRef(false);
  async function startRide(mapName?: string, made?: boolean) {
    const target = mapName ?? active?.name;
    if (!target || coachNeeds || raceBlocked || groupBlocked || starting.current) return;
    localStorage.setItem("openpack:map", target);
    let ridePlan: RidePlan = { ...plan, raceM: race.chosen };
    if (made) {
      const kept = useSavedRoutes.getState().routes.find(r => r.name === target);
      if (!kept || (suits && !suits(kept))) ridePlan = { mode: "free" };
      else if (plan.mode === "race") ridePlan = { ...plan, raceM: raceDistances(kept.length, kept.closed ?? false, units)[0]?.m };
    }
    // A race rides in a room of its own (quick races); a group ride in the invite's.
    starting.current = true;
    const raceRoom = ridePlan.mode === "race" && ridePlan.raceM && !isCustomRoute(target) ? (await quickRace(target, ridePlan.raceM, ridePlan.tt))?.room : undefined;
    starting.current = false;
    const params = new URLSearchParams({ map: target, ...planParams(ridePlan), ...(ridePlan.mode === "group" ? { room } : raceRoom ? { room: raceRoom } : {}) });
    track("ride-start", { mode: ridePlan.mode, route: made || isCustomRoute(target) ? "custom" : "catalog", input: useSensors.getState().mode });
    // Same-document navigation retains paired Bluetooth devices.
    nav(`/play?${params}`);
  }
  // A scheduled ride: its link (/?event=…) shows it on its tab, its route chosen; Ride goes into its room.
  const [eventShown, setEventShown] = useState<RideEvent | null>(null);
  const eventParam = new URLSearchParams(search).get("event");
  useEffect(() => {
    if (!eventParam) return;
    let live = true;
    getEvent(eventParam).then(e => {
      if (!live || !e) return;
      setEventShown(e);
      plan.setPlan(e.kind === "race" ? { mode: "race", raceM: e.distance } : { mode: "group", together: !!e.together });
      setSelected(e.map);
    });
    return () => { live = false; };
  }, [eventParam]);
  const events: ModeEvents = {
    titleOf: map => { const m = allMaps.find(x => x.name === map); return m ? routeTitle(m, units) : map.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase()); },
    routeOf: map => { const m = allMaps.find(x => x.name === map); return m && { length: m.length, closed: m.closed !== false }; },
    ride: e => { localStorage.setItem("openpack:map", e.map); nav(`/play?${new URLSearchParams({ map: e.map, room: e.room })}`); },
    focus: eventShown,
  };
  // A friend riding now: next to them, in their room when it is a private one.
  const joinFriend = (f: Friend) => {
    const params = new URLSearchParams({ map: f.riding!, near: f.id });
    if (f.ridingRoom) params.set("room", f.ridingRoom);
    nav(`/play?${params}`);
  };

  // ENTER starts the ride; ↑ / ↓ move through the route list (not on a chip row or tabs: their own).
  useEffect(() => {
    const fn = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"][aria-modal="true"]') || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement;
      if (target?.closest?.("input,textarea,select,[contenteditable=true]")) return;
      if ((e.key === "ArrowDown" || e.key === "ArrowUp") && target?.closest?.('[role="radiogroup"],[role="tablist"]')) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!railMaps.length) return;
        e.preventDefault();
        const index = Math.max(0, railMaps.findIndex(m => m.name === active?.name)), next = railMaps[(index + (e.key === "ArrowDown" ? 1 : railMaps.length - 1)) % railMaps.length];
        setSelected(next.name);
        requestAnimationFrame(() => document.querySelector(".op-rail-row.active")?.scrollIntoView({ block: "nearest" }));
        return;
      }
      if (e.key === "Enter" && !target?.closest?.("button,a")) {
        e.preventDefault();
        startRide();
      }
    };
    window.addEventListener("keydown", fn);
    return () => window.removeEventListener("keydown", fn);
  }, [active?.name, railMaps]);

  return (
    <div className="op-shell op-shell-landing">
      {/* WebGL BACKDROP — procedural biome that swaps with the rail
          selection. Drone camera lifts at apex of every transition. */}
      <div className="op-bg">
        {/* Without WebGL, or with WebGL drawn by the CPU (servers: Google's sign-in review), the page
            goes on without the backdrop: a failed canvas took the whole page down with it. */}
        {webgl && <AssetBoundary name="backdrop" fallback={null}><Canvas
          gl={{ antialias: true, powerPreference: "high-performance" }}
          // Riders throw sun shadows on the road (Backdrop PelotonSun); lighter rendering skips them.
          shadows={!lite}
          // A phone sees the backdrop only between solid panels: one pixel per CSS pixel is plenty.
          dpr={PHONE_WIDTH ? 1 : [1, 1.75]}
          camera={{ fov: 50, near: 0.1, far: 8000, position: [0, 80, 80] }}
        >
          <BiomeBackdrop biome={biome} />
        </Canvas></AssetBoundary>}
        {/* Focus-pull blur overlay — re-mounts on biome change so the
            CSS animation restarts and masks the apex swap moment. */}
        <div className="op-bg-defocus" key={biome} />
        <div className="op-bg-haze" />
        <div className="op-bg-scanlines" />
        <div className="op-bg-vignette" />
        {/* Corner crosshair brackets, like a viewfinder. */}
        <span className="op-viewfinder op-vf-tl" />
        <span className="op-viewfinder op-vf-tr" />
        <span className="op-viewfinder op-vf-bl" />
        <span className="op-viewfinder op-vf-br" />
      </div>

      <TopRail ticker={ticker} />

      <main className="op-stage">
        <div className="op-left">
        {/* How to ride first, the route's card under it: the choice the launch button reads. The mode
            strip is its cards alone (the owner's: no title), leaning like them; what a mode asks for
            (a workout, a race's length, a group's link) in a card of its own under it. */}
        <section className="op-mode-card op-card op-card-bracket op-slant" aria-label="Mode">
          <header className="op-mode-head">
            <ModeTabs />
          </header>
        </section>
        <ModeDetail route={active} closed={closed} invite={invite} join={joinFriend} events={events} />

        <section className="op-hero op-card op-card-bracket">
          <h1 className="op-display">
            {/* No route to show (a mode with none to ride yet, or the list loading): one line that says so. */}
            {active ? routeTitle(active, units) : mode === "ghost" ? "NO GHOST YET" : mode === "workout" || mode === "coach" ? (maps.length ? "NO TRAINING ROAD YET" : "LOADING ROUTES…") : "RIDE WITH THE PACK"}
          </h1>
          <div className="op-display-sub">
            <span>{active ? (active.world ?? active.biome).replace("_", " ") : "openpack"}</span>
            <span className="op-dim">·</span>
            <span>{active ? weatherLabel(active.weather) : "BETA"}</span>
          </div>

          <BadassTrackPreview map={previewMap} />

          <div className="op-hero-meta">
            <Meter label="DISTANCE" value={active ? toDistance(active.length, units).toFixed(1) : "—"} unit={distanceUnit(units)} />
            {/* The listing's numbers (the route chosen, at once); its map's while an older saved route has none. */}
            <Meter label="CLIMB" value={active?.climb !== undefined ? Math.round(toClimb(active.climb, units)) : profile ? Math.round(toClimb(profile.climb, units)) : "—"} unit={climbUnit(units)} />
            <Meter label="MAX GRADE" value={active?.kickUp !== undefined ? active.kickUp.toFixed(1) : profile ? profile.kickUp.toFixed(1) : "—"} unit="%" />
            <Meter label="SEGMENTS" value={active?.segmentCount ?? "—"} />
          </div>

          <div className="op-secondary-row">
            <button className="op-link" type="button" onClick={() => nav("/profile/rider")}>
              RIDER &amp; BIKE
            </button>
            <button className="op-link" type="button" onClick={() => setCheckOpen(true)}>
              TEST MY TRAINER
            </button>
            {/* Your fitness, from the home (it lives under Rides: the rail's clock was too easy to miss). */}
            {accountStatus === "signedIn" && <button className="op-link" type="button" onClick={() => nav("/profile/rides", { state: { fitness: true } })}>
              YOUR FITNESS
            </button>}
          </div>
        </section>
        </div>

        <aside className="op-rail op-card op-card-bracket">
          <header className="op-rail-head">
            <span><i>02</i> ROUTES</span>
            <button type="button" className="op-rail-all op-mono" onClick={() => nav("/routes")}>ALL {allMaps.length} ▸</button>
          </header>
          <button type="button" className="custom-route-entry" onClick={()=>setRouteDialog("draw")}><span aria-hidden="true">+</span><span><strong>Custom route</strong><small>Draw on a map · loop · GPX / FIT</small></span><span aria-hidden="true">▸</span></button>
          <div className="op-rail-list">
            {railYours.length > 0 && <div className="op-rail-group op-mono"><span>YOUR ROUTES</span>{ordered.yours.length > railYours.length && <button type="button" onClick={() => nav("/routes")}>ALL {ordered.yours.length} ▸</button>}</div>}
            {railMaps.map((m, i) => (
              <Fragment key={m.name}>
              {i === railYours.length && <div className="op-rail-group op-mono"><span>{rail.heading}</span></div>}
              <div className="op-rail-item">
              <button
                type="button"
                className={"op-rail-row" + (active?.name === m.name ? " active" : "")}
                aria-pressed={active?.name === m.name}
                onClick={() => setSelected(m.name)}
                onDoubleClick={() => startRide(m.name)}
              >
                {badges[m.name] && !("saved" in m) ? <span className="op-rail-num" data-badge title="Route badge: ridden whole">✓</span> : <span className="op-rail-num">{(i + 1).toString().padStart(2, "0")}</span>}
                <span className="op-rail-name">
                  <strong>{routeTitle(m, units)}</strong>
                  <small>{routeLabel(m, units, ridden.get(m.name) ?? 0)}{(live.byMap[m.name] ?? 0) > 0 && <i className="op-rail-live"> · {live.byMap[m.name]} RIDING</i>}</small>
                </span>
                <span className="op-rail-dist op-mono">{toDistance(m.length, units).toFixed(1)}<i>{distanceUnit(units).toUpperCase()}</i></span>
                <span className="op-rail-cursor">▸</span>
              </button>
              {"saved" in m && <button type="button" className="op-rail-forget" aria-label={`Remove ${routeTitle(m as SavedRoute, units)} from your routes`} title="Remove from your routes" onClick={() => { forgetRoute(m.name); if (selected === m.name) setSelected(""); }}>✕</button>}
              </div>
              </Fragment>
            ))}
            {maps.length === 0 ? <div className="op-rail-empty">{live.online ? "syncing route catalog…" : "server offline · retrying…"}</div> : !railMaps.length && (mode !== "ghost" || ghostsKept) && <div className="op-rail-empty">{rail.none}</div>}
          </div>
          <footer className="op-rail-foot op-mono op-dim">
            ↑↓ NAVIGATE · DBL-CLICK RIDE
          </footer>
        </aside>

        <DeviceConnections compact />

        {/* Primary CTA — anchored bottom-right, same width as the routes
            rail. Sits below the setup strip in the right column. */}
        <button className="op-launch" type="button" disabled={!!coachNeeds || raceBlocked === "power" || !active} onClick={() => raceBlocked === "account" || groupBlocked ? nav("/profile/account") : startRide()}>
          <span className="op-launch-glyph">▸</span>
          <span className="op-launch-text">
            <strong>{coachNeeds ? `Needs ${coachNeeds}`.toUpperCase() : raceBlocked === "account" ? "SIGN IN TO RACE" : groupBlocked ? "SIGN IN TO RIDE TOGETHER" : raceBlocked === "power" ? "NEEDS A TRAINER OR POWER METER" : !active ? (mode === "ghost" ? "NO GHOST YET" : mode === "workout" || mode === "coach" ? (maps.length ? "NO TRAINING ROAD YET" : "LOADING ROUTES…") : "LOADING ROUTES…") : plan.mode === "race" && plan.tt ? "START TIME TRIAL" : (RIDE_MODES.find(m => m.id === plan.mode)?.start ?? "Start riding").toUpperCase()}</strong>
          </span>
          <span className="op-launch-key">
            <kbd>ENTER</kbd>
          </span>
          <span className="op-launch-sweep" />
        </button>

      </main>

      {routeDialog && <CustomRouteDialog initialTab={routeDialog} close={closeRouteDialog} onRide={id => startRide(id, true)} />}
      {checkOpen && <TrainerCheck close={() => setCheckOpen(false)} />}

      <BottomTelemetry
        live={live}
        weather={active?.weather ?? "—"}
      />
    </div>
  );
}


/** Sign in, or the account's tier: opens Account & friends. */
// ─────────────────────────────────────────────────────────────────────
// Top rail — UTC clock + brand + session + events ticker.
// ─────────────────────────────────────────────────────────────────────

function TopRail({ ticker }: { ticker: { tag: string; body: string }[] }) {
  // Rotate the cycling-event ticker every ~4s. The fade is purely CSS
  // driven via `key` change so the strip restarts its slide-in animation
  // each time the index advances.
  const [evIdx, setEvIdx] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setEvIdx((i) => i + 1), 4200);
    return () => clearInterval(id);
  }, []);
  const ev = ticker[evIdx % Math.max(1, ticker.length)] ?? { tag: "OPENPACK", body: "RIDE WITH ANYONE" };

  return <TopBar
    besideLogo={<>
      <a className="op-pill op-project-link op-github" href="https://github.com/kubet/openpack.bike" target="_blank" rel="noopener noreferrer" aria-label="OpenPack source on GitHub (opens in a new tab)" title="View source on GitHub">
        <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" /></svg>
        <span>GitHub</span>
      </a>
      <a className="op-pill op-project-link" href={CREDITS_PAGE} target="_blank" rel="noopener noreferrer" aria-label="Credits (opens in a new tab)">Credits</a>
    </>}
    center={
      <div className="op-ticker" key={evIdx}>
        <span className="op-ticker-tag">{ev.tag}</span>
        <span className="op-ticker-body op-mono">{ev.body}</span>
      </div>
    }
  />;
}

// ─────────────────────────────────────────────────────────────────────
// Bottom telemetry — rolling ping sparkline + status cells.
// ─────────────────────────────────────────────────────────────────────

/** The status strip: what the route's card doesn't say (the wind its weather brings, the line to
 *  the server). */
function BottomTelemetry({
  live,
  weather,
}: {
  live: LiveStatus;
  weather: string;
}) {
  const history = live.ping;
  const ping = history.length ? Math.round(history[history.length - 1]) : null;
  // The ride's own wind model for this weather, reported as where it blows from.
  const wind = windForWeather(weather), fromEast = -Math.cos(wind.direction), fromNorth = Math.sin(wind.direction);
  const bearing = (Math.atan2(fromEast, fromNorth) * 180 / Math.PI + 360) % 360;
  const compass = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(bearing / 45) % 8];
  return (
    <footer className="op-bottom op-mono">
      <span className="op-bottom-cell"><i>WIND</i> {useUnits.getState().units === "imperial" ? `${toSpeed(wind.speed, "imperial").toFixed(0)} MPH` : `${wind.speed.toFixed(1)} M/S`} {compass}</span>
      <span className="op-bottom-cell op-bottom-grow">
        <i>PING</i> <span className="op-ping-val">{ping == null ? "—" : `${ping}ms`}</span>
        <PingSparkline history={history} />
      </span>
      <span className="op-bottom-cell op-bottom-legal"><i>BETA</i> <a href="/terms">TERMS</a> · <a href="/privacy">PRIVACY</a></span>
      <span className="op-bottom-cell" data-online={live.online}><i>SRV</i> {live.online ? "ONLINE ●" : "OFFLINE ○"}</span>
    </footer>
  );
}

/** Pings kept for the sparkline. */
const PING_KEPT = 40;

function PingSparkline({ history }: { history: number[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const w = 120;
    const h = 18;
    const dpr = window.devicePixelRatio || 1;
    c.width = w * dpr;
    c.height = h * dpr;
    c.style.width = `${w}px`;
    c.style.height = `${h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (history.length < 2) return;
    // Scale to the measured range so a fast local server is not a flat line.
    const min = 0;
    const max = Math.max(20, ...history) * 1.2;
    ctx.strokeStyle = "rgba(240, 201, 58, 0.7)";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    // A slot a sample (PING_KEPT across), the newest at the right: two samples are a short step
    // there, not a slash across the width.
    history.forEach((v, i) => {
      const x = w - (history.length - 1 - i) * (w / (PING_KEPT - 1));
      const y = h - ((v - min) / (max - min)) * h;
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.stroke();
    // baseline
    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h - 0.5);
    ctx.lineTo(w, h - 0.5);
    ctx.stroke();
  }, [history.length, history[history.length - 1]]);
  return <canvas ref={ref} className="op-ping-spark" />;
}

// Derive elevation gain (sum of positive Δy) + max gradient (%) from
// the route's control points. Both numbers are headline cycling info —
// "how much climbing?" is the first thing any cyclist asks about a route.

/** Row subtitle: kind of route, how much it climbs (the first thing a rider asks of a route; the
 *  weather is on its card), and how often you rode it. */
function routeLabel(m: MapListing | SavedRoute, units: Units, rides = 0): string {
  const kind = routeKindLabel(m), base = m.climb !== undefined ? `${kind} · ↑ ${fmtClimb(m.climb, units)}` : kind;
  return rides ? `${base} · ridden ${rides}×` : base;
}

function Meter({ label, value, unit, variant }: { label: string; value: string | number; unit?: string; variant?: "text" }) {
  return (
    <div className="op-meter">
      <span className="op-meter-label">{label}</span>
      <span className={"op-meter-value" + (variant === "text" ? " op-meter-text" : "")}>
        {value}
        {unit && <i>{unit}</i>}
      </span>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────
// Subtle top-down track preview. No decorations, no animated peloton —
// the cycling identity belongs in the 3D backdrop. Here we just show
// the route's XZ shape cleanly: dark halo + yellow core stroke, small
// start dot, distance label. Single static draw per map change (no
// continuous rAF loop).
// ─────────────────────────────────────────────────────────────────────

function BadassTrackPreview({ map }: { map: MapData | null }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;

    const draw = () => {
      // The size the page lays it out at (styles.css: shorter on short screens and phones).
      const w = canvas.clientWidth || 540, H = canvas.clientHeight || 158;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, H);

      // very faint grid — gives a sense of scale without competing.
      ctx.strokeStyle = "rgba(255,255,255,0.025)";
      ctx.lineWidth = 1;
      const G = 32;
      for (let x = (w / 2) % G; x < w; x += G) {
        ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H); ctx.stroke();
      }
      for (let y = (H / 2) % G; y < H; y += G) {
        ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(w, y + 0.5); ctx.stroke();
      }

      const pts = map?.controlPoints;
      if (!pts?.length) {
        ctx.fillStyle = "rgba(255,255,255,0.30)";
        ctx.font = "10px 'JetBrains Mono', monospace";
        ctx.textAlign = "left";
        ctx.fillText("awaiting route…", 14, H / 2 + 4);
        return;
      }

      // project XZ to canvas
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const p of pts) {
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
        minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
      }
      const pad = 22;
      const sx = (w - pad * 2) / Math.max(1, maxX - minX);
      const sz = (H - pad * 2) / Math.max(1, maxZ - minZ);
      const scale = Math.min(sx, sz);
      const cx = (w - pad * 2 - (maxX - minX) * scale) / 2;
      const cz = (H - pad * 2 - (maxZ - minZ) * scale) / 2;
      const projected = pts.map((p) => ({
        x: pad + (p.x - minX) * scale + cx,
        y: pad + (p.z - minZ) * scale + cz,
      }));
      // Only loops close: a point-to-point route drawn back to its start reads as a loop.
      const closed = map?.closed !== false;
      if (closed) projected.push(projected[0]);

      const tracePath = () => {
        ctx.beginPath();
        ctx.moveTo(projected[0].x, projected[0].y);
        for (let i = 1; i < projected.length; i++) ctx.lineTo(projected[i].x, projected[i].y);
      };

      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      // dark halo for legibility against any panel background
      tracePath();
      ctx.strokeStyle = "rgba(8, 10, 14, 0.85)";
      ctx.lineWidth = 4.5;
      ctx.stroke();

      // yellow core line — restrained, no glow
      tracePath();
      ctx.strokeStyle = "#f0c93a";
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // small static start dot
      const s = projected[0];
      ctx.beginPath();
      ctx.arc(s.x, s.y, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = "#f0c93a";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(s.x, s.y, 3.2, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(8, 10, 14, 0.95)";
      ctx.lineWidth = 1;
      ctx.stroke();
      // …and a square at the finish of a point-to-point route.
      if (!closed) {
        const f = projected[projected.length - 1];
        ctx.fillStyle = "#f0c93a";
        ctx.fillRect(f.x - 3, f.y - 3, 6, 6);
        ctx.strokeRect(f.x - 3, f.y - 3, 6, 6);
      }

    };

    draw();
    const onResize = () => draw();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [map]);

  return <canvas ref={ref} className="op-track-preview" style={{ width: "100%" }} />;
}
