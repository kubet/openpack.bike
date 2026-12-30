// The ride itself: the connection, input, the rider's physics and the trainer, peers' interpolation,
// laps, segments, the HUD's numbers and the recording. Independent of drawing: the 3D scene
// steps it every frame, and when frames stop (a hidden tab, the simple mode without 3D) a worker's clock steps it, so the ride and the trainer carry on.

import { J_PER_KCAL, metabolicWattsFromHeartRate, metabolicWattsFromPower } from "@shared/calories";
import { useUnits } from "../units";
import { mapTitle } from "../world/routeList";
import { followGroup } from "../workoutPlayer";
import type { Workout } from "@shared/workout";
import type { Jersey } from "@shared/protocol";
import { jerseyNote } from "../jerseys";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRideGhost } from "../rideGhostLive";
import { inputMean, normalizedPower } from "../hudPrefs";
import * as THREE from "three";
import { getTrack } from "../mapClient";
import { Net } from "../network";
import { KeyboardSource } from "../input";
import { useGame, liveRef, type PeerState } from "../store";
import type { RiderMotionState } from "./Rider";
import { KEYBOARD_RIDER_KG, KEYBOARD_THRESHOLD_W, riderCdA, systemMass } from "@shared/bikes";
import { startWind, stopWind, updateWind, updateFreewheel } from "../audio";
import { getMap, getRequestedMap } from "../mapClient";
import { updateWindFromWeather } from "./windState";
import { appearanceForSeed, normalizeAppearance, type CyclistAppearance } from "@shared/appearance";
import { routeDelta, routeStation } from "@shared/routeCurve";
import { RoomClock, rideFrozen } from "../roomClock";
import { SEGMENT_EDGE_M, onSegment } from "@shared/segments";
import { IN_LINE_M, laneTargets } from "./laneLayout";
import { rideOnTarget } from "../rideOns";
import { normalizeBikeAppearance, type BikeAppearance } from "@shared/bikeAppearance";
import {resolveRideEffort, trainerMessage} from "../rideEffort";
import { outAtTheGun } from "../raceAccess";
import { keyboardAttack, RESERVE_J } from "@shared/attack";
import {selectedTelemetry,useSensors} from "../ble/state";
import {bleManager} from "../ble/manager";
import {controllerAttack,controllerInput} from "../ble/controllers";
import {rideHeld} from "../rideHold";
import { useLoading } from "../loadingStore";
import {rise,windForWeather,headwindForHeading,aerodynamicForce,roadLoadForce,DRIVETRAIN_EFFICIENCY,DRAFT_MAX_SHARE,DRAFT_BIKE_LEN_M,DRAFT_END_M,holdPower,onOwnLegs,towedAlong,sitInSpeed} from "@shared/ridePhysics";
import {beginRecording,recordTick,pendingResumeFor, noteWeight, noteEstimated, noteSegmentEffort, amendSegmentEffort } from "../rideRecorder";
import { recordEffort } from "../segmentRecords";
import { SegmentOfficials, type SegmentDone } from "../segmentOfficials";
import { BADGE_SHARE, earnBadge, lapRecord, lapStartOf, wholeLap } from "../routeBadges";
import { clearPhotos, takePhoto } from "../ridePhotos";
import {leaveRide,startAutosave} from "../rideAutosave";
import {every} from "../metronome";
import {resumeWorkout,stopWorkout,tickWorkout,useWorkout} from "../workoutPlayer";
import { useAccount } from "../account";
import {tickCoach} from "../coach";
import { tickWheel } from "../wheelGame";
import {crrAt} from "../surfaceRolling";
import {freshMetric} from "../rideEffort";
import {worldToGeo,inLongitudeRange} from "@shared/geography";

function rideInput(keyboard:{pedal:number;brake:number;steer:number;attack?:boolean}){
  // Held while the world loads, while the ride is paused and while an End ride summary is up.
  if(rideHeld())return {pedal:0,brake:1,steer:0,attack:false};
  if(document.querySelector('[role="dialog"][aria-modal="true"]'))return {pedal:0,brake:0,steer:0,attack:false};
  const controller=controllerInput();
  return {...keyboard,attack:!!keyboard.attack||controllerAttack(),brake:Math.max(keyboard.brake,controller.brake),steer:Math.max(-1,Math.min(1,keyboard.steer+controller.steer))};
}

interface PeerEntry {
  id: string;
  name: string;
  appearance: CyclistAppearance;
  bikeAppearance:BikeAppearance;
  /** The segment jersey they wear. */
  jersey?: Jersey;
  bufS: number[];
  bufT: number[];
  v: number;
  power: number;
  lap: number;
  // Mutable, used by Rider to render this frame.
  state: RiderMotionState;
}

// Lateral movement bounds + speed. Lateral offsets follow `TrackPath.positionAt`: positive is
// LEFT of the direction of travel, so steering right (D, →) lowers the offset.
const RIGHT = -1;
const STEER_SPEED = 3.0;    // m/s lateral when steer = 1.0
const STEER_RECENTER = 0.6; // gentle pull back to the riding line (m/s) when not steering
/** Riders keep to the riding line of the road they are on (`TrackPath.ridingLineAt`: the right
 *  lane of a street, the middle of a cycle track or path) and within its width
 *  (`lateralLimitAt`); the pack rides two or three abreast about that line (m, left positive). */
const PACK_LINES = [.9, -.1, -1];

// Reusable buffer for grade sampling (avoids allocation in hot path).
const GRADE_TAN = new THREE.Vector3();
const RECORD_POS = new THREE.Vector3();

const INTERP_DELAY_MS = 100;
/** After a teleport, snapshots the room sent before it saw the jump are let go (ms). */
const TELEPORT_GRACE_MS = 250;
const INPUT_SEND_HZ = 20;
const HUD_REFRESH_HZ = 10;
/** How often the worker clock steps the ride when frames have stopped. */
const STEP_HZ = 30;

export type RideEngine = ReturnType<typeof useRideEngine>;

export function useRideEngine() {
  const track = useMemo(() => getTrack(), []);
  const map = useMemo(() => getMap(), []);
  const segments = useMemo(() => map.meta.segments ?? [], [map]);
  const myName = useGame((s) => s.myName);
  const myAppearance = useGame((s) => s.myAppearance);
  const myBikeAppearance=useGame(s=>s.myBikeAppearance);
  const setMyId = useGame((s) => s.setMyId);
  const setConnected = useGame((s) => s.setConnected);
  const setPing = useGame((s) => s.setPing);
  const setTrackLength = useGame((s) => s.setTrackLength);
  const setWeather = useGame((s) => s.setWeather);
  const setActiveSegment = useGame((s) => s.setActiveSegment);
  // A saved ride carried on: the rider starts where it stopped, with its totals.
  const [resume] = useState(() => pendingResumeFor(new URLSearchParams(location.search).get("map") ?? ""));
  const resumeS = resume ? routeStation(resume.s, track.length, track.closed) : 0;

  // Refs for non-reactive hot data.
  const peersRef = useRef<Map<string, PeerEntry>>(new Map());
  const myStateRef = useRef<RiderMotionState>({ s: resumeS, v: 0, lat: track.ridingLineAt(resumeS), power: 0, celebrating: false });
  const myIdRef = useRef<string | null>(null);
  /** The room's newest word on this rider, and when it was sent (this machine's clock). */
  const ownSnapRef = useRef<{ s: number; v: number; sentAt: number } | null>(null);
  const power3s = useRef<{ input?: string; samples: [number, number][] }>({ samples: [] });
  // This ride's normalized power, from the power while the ride clock runs.
  const np = useRef(normalizedPower(1 / HUD_REFRESH_HZ));
  const trackLenRef = useRef(track.length);
  // Re-render trigger when peers list changes (sparse — on join/leave).
  const peersVersion = useRef(0);

  // We avoid React state for high-freq fields; we use a force-update for adds/removes.
  const forceTick = useForceTick();

  const inputRef = useRef<KeyboardSource | null>(null);
  const netRef = useRef<Net | null>(null);

  // Segment timing state. A ride begun or continued on a segment rides out that one untimed
  // (`partial`): its time from a standing start or from the middle would read as a record.
  // Each segment the rider is on, timed on its own (a climb's top and the descent after it overlap).
  const officialsRef = useRef(new SegmentOfficials());
  const segmentStateRef = useRef(new Map<string, { enterTime: number; partial: boolean; endS: number; distanceAt: number; measuredAt: number }>(
    segments.filter(seg => onSegment(seg, resumeS)).map(seg => [seg.id, { enterTime: 0, partial: true, endS: seg.endS, distanceAt: 0, measuredAt: 0 }])));

  // The ride's clock (ms): it runs while the ride isn't held (paused, its summary up, loading), as
  // moving time does; lap and segment times are on it (a menu pause mid-lap isn't the lap's).
  const clockRef = useRef(0);
  // Lap timing.
  const lapTimerRef = useRef({
    lapStartTime: 0,
    lastS: 0,
    currentLapTime: 0,
    /** The first lap starts when the rider first moves, not while the route loads. */
    started: false,
    laps: 0,
    startDistance: 0,
    startClimb: 0,
    /** A continued ride starts mid-lap: its first lap (or the route) counts, but its time is not a lap time. */
    partial: !!resume && resumeS > 10,
    /** That lap's metres before the reload aren't known: no route badge from it. */
    continued: !!resume && resumeS > 10,
    /** Pulled or held by the keep-together group on some of this lap: its time is no record. */
    towed: false,
    /** A loop's lap counts only after the far half has been ridden since the last one: jitter at
     *  the line, a reconciliation nudge back over it or a jump cannot count a lap. */
    armed: !!resume && resumeS > track.length * .25,
    /** A point-to-point route finishes once. */
    finished: false,
    /** Metres on measured power at the last line crossed (the ride's start): a route badge is the
     *  whole route ridden on it since. */
    measuredAt: 0,
  });

  useEffect(() => {
    const input = new KeyboardSource();
    input.start();
    inputRef.current = input;
    bleManager.beginRide().catch(()=>{});
    const onVictory = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.code !== "KeyV" || event.repeat || event.ctrlKey || event.metaKey ||
          target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? "")) return;
      liveRef.celebrationRequest++;
    };
    window.addEventListener("keydown", onVictory);

    // Set weather from map metadata.
    setWeather(map.meta.weather);
    updateWindFromWeather(map.meta.weather);

    // The server counts a continued ride's laps from zero; the HUD carries on from the saved laps.
    const lapBase = resume && track.closed ? resume.stats.laps : 0;
    // The laps the server has counted for this rider (sent back with a reconnect's hello).
    let serverLap = 0;
    let roomClock = new RoomClock();
    // The race this rider asked to leave: its end isn't "out at the gun" (raceAccess.outAtTheGun).
    let raceLeft: number | null = null;
    const net = new Net(myName, {
      onOpen: () => setConnected(true),
      // Off the room, its draft and tow no longer act (kept, they pushed the bike on alone).
      onClose: () => { setConnected(false); liveRef.myDraft = 0; liveRef.myTow = 0; },
      // A hello says where the rider is: a continued ride's saved spot, a reconnect's place on the
      // road (the server used to respawn it on the start line). A new ride's first, still on the
      // line, leaves it to the room: on the wheel of the friend asked for (?near=) or of a private
      // room's group, else the start line.
      spawnAt: first => first && !resume && myStateRef.current.s === 0 ? null : { s: myStateRef.current.s, lap: serverLap, v: myStateRef.current.v },
      // The room moves the rider at this weight until the next connection: prediction must too.
      name: () => useGame.getState().myName,
      weightKg: () => (liveRef.myWeightKg = useGame.getState().myWeightKg),
      ftp: () => useGame.getState().myFtp,
      onErr: (msg, code) => { if (code) useGame.setState({ roomRefusal: msg, roomNeedsAccount: code === "account" }); },
      onWelcome: (id, len) => {
        useGame.setState({ roomRefusal: null, roomNeedsAccount: false });
        // A new connection hears the room's race afresh (right after this), and its own jersey.
        useGame.setState({ race: null, myJersey: null });
        myIdRef.current = id;
        // Another connection may be another server's clock.
        roomClock = new RoomClock();
        trackLenRef.current = len;
        setMyId(id);
        setTrackLength(len);
        // A new connection sends the roster afresh: riders who left while it was down would stay
        // frozen on the road, as their leave never arrived.
        if (peersRef.current.size) { peersRef.current.clear(); peersVersion.current++; forceTick(); }
      },
      onJoin: (rider) => {
        const existing = peersRef.current.get(rider.id);
        if (existing) {
          existing.name = rider.name;
          existing.jersey = rider.jersey;
          existing.appearance = normalizeAppearance(rider.appearance, existing.appearance);
          existing.bikeAppearance=normalizeBikeAppearance(rider.bikeAppearance,existing.bikeAppearance);
          peersVersion.current++; forceTick();
          return;
        }
        peersRef.current.set(rider.id, {
          id: rider.id,
          name: rider.name,
          appearance: normalizeAppearance(rider.appearance, appearanceForSeed(rider.id)),
          bikeAppearance:normalizeBikeAppearance(rider.bikeAppearance),
          ...(rider.jersey ? { jersey: rider.jersey } : {}),
          bufS: [],
          bufT: [],
          v: 0,
          power: 0,
          lap: 0,
          state: { s: 0, v: 0, lat: track.ridingLineAt(0) + laneOffset(rider.id) },
        });
        peersVersion.current++;
        forceTick();
      },
      onLeave: (id) => {
        if (!peersRef.current.delete(id)) return;
        peersVersion.current++;
        forceTick();
      },
      onAppearance: (id, appearance) => {
        if (id === myIdRef.current) {
          useGame.getState().setAppearance(appearance);
          return;
        }
        const peer = peersRef.current.get(id);
        if (!peer) return;
        peer.appearance = normalizeAppearance(appearance, peer.appearance);
        peersVersion.current++; forceTick();
      },
      onSnap: (_t, ts, snap) => {
        // The server's clock against this one (a race's countdown is in the server's time).
        liveRef.serverOffset = ts - Date.now();
        // Placed when it was sent, on this machine's clock (roomClock.ts).
        const sentAt = roomClock.sentAt(ts, performance.now());
        // Skip reconciliation for the LOCAL rider during a brief grace window
        // after a teleport — any snap computed before the server saw our
        // teleport carries the pre-teleport `s` and would drag us back.
        const inTeleportGrace =
          performance.now() - liveRef.teleportAt < TELEPORT_GRACE_MS;
        for (const s of snap) {
          if (s.id === myIdRef.current) {
            // Where the room has this rider (its laps too), for a race's standings.
            liveRef.mySnap = { s: s.s, lap: s.lap };
            if (inTeleportGrace) continue;
            // Reconciled at the next step, against the newest only (stepRef).
            ownSnapRef.current = { s: s.s, v: s.v, sentAt };
            serverLap = s.lap;
            liveRef.myLap = s.lap + lapBase;
            liveRef.myDraft = s.draft;
            liveRef.myTow = s.tow ?? 0;
            myStateRef.current.celebrating = !!s.celebrating;
            continue;
          }
          // Ensure peer exists (in case snap arrives before join — defensive).
          let p = peersRef.current.get(s.id);
          if (!p) {
            p = {
              id: s.id,
              name: s.id.slice(0, 6),
              appearance: appearanceForSeed(s.id),
              bikeAppearance:normalizeBikeAppearance(null),
              bufS: [],
              bufT: [],
              v: 0,
              power: 0,
              lap: 0,
              state: { s: s.s, v: s.v, lat: track.ridingLineAt(s.s) + laneOffset(s.id) },
            };
            peersRef.current.set(s.id, p);
            peersVersion.current++;
            forceTick();
          }
          p.bufS.push(s.s);
          p.bufT.push(Math.max(sentAt, p.bufT[p.bufT.length - 1] ?? sentAt));
          if (p.bufS.length > 8) {
            p.bufS.shift();
            p.bufT.shift();
          }
          p.v = s.v;
          p.power = s.power;
          p.state.power = s.power;
          p.state.cadenceRpm=s.cadence;
          p.state.celebrating = !!s.celebrating;
          p.lap = s.lap;
        }
      },
      onPong: (ts) => {
        setPing(performance.now() - ts);
      },
      onPack: (_level, host) => useGame.setState({ packHost: host }),
      onRace: (race) => {
        const before = useGame.getState().race, out = myIdRef.current !== null && outAtTheGun(before, race, myIdRef.current, Date.now() + liveRef.serverOffset, raceLeft);
        // (Race ids start again in each room: the leave is for this race only.)
        if (!race || race.phase === "done") raceLeft = null;
        useGame.setState({ race, ...(out ? { raceOut: { id: performance.now(), noReading: liveRef.inputSource === "trainer" && liveRef.inputSignal !== "live" } } : {}) });
      },
      onSegment: (result) => { const done = officialsRef.current.official(result, performance.now()); if (done) segmentDone(done); },
      // A segment jersey: this rider's (one lost is said, else one won; what was, quietly), or
      // another's kit.
      // The room counted the route ridden whole: a signed-in rider's badge is the account's, shown
      // as the room counts it (the game showed one the account never got, its metres lost to a
      // dropout the room didn't see past).
      onRouteBadge: () => {
        const route = getRequestedMap();
        if (route && !getMap().meta.routeId && earnBadge(route)) showRouteBadge(route);
      },
      onJersey: (id, jersey, how) => {
        if (id === myIdRef.current) {
          const note = jerseyNote(useGame.getState().myJersey, jersey, how);
          useGame.setState({ myJersey: jersey, ...(note ? { jerseyNote: note } : {}) });
          return;
        }
        const peer = peersRef.current.get(id);
        if (!peer || peer.jersey === (jersey ?? undefined)) return;
        peer.jersey = jersey ?? undefined;
        peersVersion.current++; forceTick();
      },
      onRideOn: (r) => useGame.setState(s => ({ rideOn: { kind: r.from ? "from" : "to", name: r.name, at: Date.now() }, ...(r.from ? { rideOnsFrom: [...s.rideOnsFrom, r.name] } : { rideOnsGiven: s.rideOnsGiven + 1 }) })),
      onTogether: (together) => useGame.setState({ together }),
      onGroup: (group) => { useGame.setState({ group }); followGroup(group); },
      onBikeAppearance:(id,style)=>{
        if(id===myIdRef.current){useGame.getState().setBikeAppearance(style);return;}
        const peer=peersRef.current.get(id);if(!peer)return;
        peer.bikeAppearance=normalizeBikeAppearance(style,peer.bikeAppearance);peersVersion.current++;forceTick();
      },
    }, myAppearance,myBikeAppearance);
    net.setPack(useGame.getState().packLevel);
    net.setPacer(useGame.getState().pacerWkg);
    // A first ride joins the room once its setup is done (Onboarding): the room keeps the weight and
    // name a hello brings for the connection, and the rider isn't riding before then.
    let awaitSetup: (() => void) | null = null;
    if (useLoading.getState().setupOpen) awaitSetup = useLoading.subscribe(s => { if (s.setupOpen) return; awaitSetup?.(); awaitSetup = null; net.connect(); });
    else net.connect();
    netRef.current = net;
    useGame.setState({ raceAction: (action, distance, tt) => { raceLeft = action === "leave" ? useGame.getState().race?.id ?? null : null; if (action === "start") net.race("start", distance ?? 0, tt); else net.race(action); }, togetherAction: on => net.together(on),
      groupAction: (action, arg) => action === "start" ? net.group("start", arg as Workout) : action === "seek" ? net.group("seek", arg as number) : net.group(action) });

    let lastSentOverride: number | null | undefined = undefined;
    // On a worker's clock: a hidden tab keeps sending (a trainer rider watching something else rides on).
    const stopInput = every(1000 / INPUT_SEND_HZ, () => {
      const i = rideInput(input.poll());
      liveRef.pedal = i.pedal;
      liveRef.brake = i.brake;
      liveRef.steer = i.steer;
      const telemetry=selectedTelemetry(),effort=heldEffort(resolveRideEffort({...telemetry,pedal:i.pedal,override:liveRef.wattOverride}));
      net.sendInput(i.pedal, i.brake,trainerMessage(effort,!!telemetry.powerDevice?.estimated,rideHeld()),i.attack);
      // Forward debug wattOverride changes to the server (single source of
      // truth for power). Only sent when the value actually changes — no
      // need to spam at the input rate.
      const override=effort.source==="trainer"||rideHeld()?null:liveRef.wattOverride;
      if (override !== lastSentOverride) {
        net.wattOverride(override);
        lastSentOverride = override;
      }
    });
    const pingTimer = setInterval(() => net.ping(), 2000);

    // Mirror live rider into the store at HUD_REFRESH_HZ to keep React renders cheap.
    const start = resume?.stats ?? { distance: 0, time: 0, climb: 0, energy: 0, maxSpeed: 0, laps: 0, bestLapMs: 0 };
    useGame.setState({ rideDistance: start.distance, rideTime: start.time, rideClimb: start.climb, rideEnergy: start.energy, rideKcal: start.kcal ?? 0, rideKcalFrom: start.kcalFrom ?? null, rideMaxSpeed: start.maxSpeed, rideLaps: start.laps, rideBestLapMs: start.bestLapMs, rideMeasured: start.measured ?? 0, rideMeasuredTime: start.measuredTime ?? start.time, rideMeasuredEnergy: start.measuredEnergy ?? start.energy, rideUnpoweredTime: start.unpoweredTime ?? 0, ridePedalledTime: start.pedalledTime ?? Math.max(0, start.time - (start.unpoweredTime ?? 0)), rideTrainerPedalledTime: start.trainerPedalledTime ?? start.measuredTime ?? start.time, rideOnsFrom: [], rideOnsGiven: 0, routeBadge: null, rideNp: null, summaryOpen: false, paused: false, myReserve: 1, lastLap: null, activeSegment: null, lastSegmentTime: null, rideStartTime: Date.now() });
    Object.assign(lapTimerRef.current, lapStartOf(start));
    // A continued ride's normalized power goes on from its own seconds (each second's power at
    // the HUD's rate), not from nothing: the companion reads a ride's NP as hard or steady.
    if (resume) for (const sample of resume.samples) { const w = Math.max(0, sample.sp ?? sample.p ?? 0); for (let k = 0; k < HUD_REFRESH_HZ; k++) np.current.add(w); }
    const mapParam = new URLSearchParams(location.search).get("map") ?? map.meta.routeId ?? map.meta.name, geo = map.meta.geoReference;
    beginRecording({ map: mapParam, title: mapTitle(map, useUnits.getState().units) }, resume);
    // A continued ride's workout carries on at its step.
    if (resume?.workout) resumeWorkout(resume.workout);
    // The rider's weight as set (the room's copy of it comes with the first connection).
    noteWeight(liveRef.myWeightKg = useGame.getState().myWeightKg);
    const stopAutosave = startAutosave();
    liveRef.reserve = RESERVE_J; liveRef.attacking = false;
    liveRef.lapStartedAt = null; liveRef.lapsDone = 0; liveRef.lapPartial = lapTimerRef.current.partial;
    let statsFrom = myStateRef.current.s, persisted = start.distance;
    // Lifetime distance for the landing page (saved every few hundred metres and on exit).
    const persistDistance = () => {
      const d = useGame.getState().rideDistance - persisted;
      if (d <= 0) return;
      try { localStorage.setItem("op:totalMetres", String((Number(localStorage.getItem("op:totalMetres")) || 0) + d)); } catch { /* storage unavailable */ }
      persisted += d;
    };
    const stopHud = every(1000 / HUD_REFRESH_HZ, () => {
      // Sample current grade from track tangent (rise / horizontal-run).
      track.physicsTangentAt(GRADE_TAN, myStateRef.current.s);
      const horiz = Math.hypot(GRADE_TAN.x, GRADE_TAN.z);
      const grade = horiz > 1e-6 ? GRADE_TAN.y / horiz : 0;

      // Mirror peers into the store so the HUD/Minimap can render them.
      // The local peersRef is the source of truth; we project it into the
      // store's PeerState shape (which doesn't include the interpolation
      // `state` field) and rebuild a fresh Map so subscribers see a new ref.
      const peersOut = new Map<string, PeerState>();
      for (const p of peersRef.current.values()) {
        peersOut.set(p.id, {
          id: p.id,
          name: p.name,
          appearance: p.appearance,
          bikeAppearance:p.bikeAppearance,
          ...(p.jersey ? { jersey: p.jersey } : {}),
          bufS: p.bufS,
          bufT: p.bufT,
          v: p.v,
          power: p.power,
          lap: p.lap,
        });
      }

      // Ride stats: moving time, distance and climbing. Jumps (spawn, restart, debug
      // teleport) are larger than the rider could cover in one tick and don't count, and nothing
      // counts while the ride is held (paused, loading, ended): the rider braking to a stop included.
      const finished = !track.closed && myStateRef.current.s >= track.length - .05;
      const counting = !rideHeld() && !finished;
      const tick = 1 / HUD_REFRESH_HZ, speed = myStateRef.current.v, moving = counting && speed > 0.5;
      const currentS = myStateRef.current.s;
      const rawDelta = routeDelta(currentS,statsFrom,trackLenRef.current,track.closed);
      statsFrom = currentS;
      const distDelta = counting && rawDelta > 0 && rawDelta <= Math.max(3, speed * tick * 3) ? rawDelta : 0;
      const stats = useGame.getState();

      useGame.setState({
        myS: myStateRef.current.s,
        myV: myStateRef.current.v,
        myLat: myStateRef.current.lat,
        myPower: liveRef.myPower,
        myPower3s: inputMean(power3s.current, liveRef.inputSource, performance.now(), liveRef.myPower),
        rideNp: moving ? (np.current.add(Math.max(0, liveRef.myPower)), np.current.value()) : np.current.value(),
        myLap: liveRef.myLap,
        myGrade: grade,
        myCrr: crrAt(myStateRef.current.s),
        myDraft: liveRef.myDraft,
        myDraftShare: liveRef.draftShare,
        peers: peersOut,
        rideDistance: stats.rideDistance + distDelta,
        // Measured power (lap records, route badges): a trainer or power meter, not a wheel-speed
        // estimate, nor the group's pull forward (keep together) carrying the rider (as the room
        // counts: towed, while on their own legs, onOwnLegs).
        // (Nor the seconds its power signal was lost: no measurement then, only the fade to nothing.)
        rideMeasured: stats.rideMeasured + (liveRef.inputSource === "trainer" && liveRef.inputSignal === "live" && !selectedTelemetry().powerDevice?.estimated && liveRef.ownLegs ? distDelta : 0),
        rideTime: stats.rideTime + (moving ? tick : 0),
        rideClimb: stats.rideClimb + Math.max(0, rise(grade, distDelta)),
        rideEnergy: stats.rideEnergy + (moving ? Math.max(0, liveRef.myPower) * tick : 0),
        // (Measured power's seconds and work: a trainer's or power meter's, live, not an estimate.)
        ...(moving && liveRef.inputSource === "trainer" && liveRef.inputSignal === "live" && !selectedTelemetry().powerDevice?.estimated
          ? { rideMeasuredTime: stats.rideMeasuredTime + tick, rideMeasuredEnergy: stats.rideMeasuredEnergy + Math.max(0, liveRef.myPower) * tick } : {}),
        // (And the seconds a trainer's power signal was lost: no power, measured or not.)
        ...(moving && liveRef.inputSource === "trainer" && liveRef.inputSignal !== "live" ? { rideUnpoweredTime: stats.rideUnpoweredTime + tick } : {}),
        // (The seconds with power, as the samples carry them, and those on the trainer's: the share.)
        ...(counting && liveRef.myPower > 0 ? { ridePedalledTime: stats.ridePedalledTime + tick, ...(liveRef.inputSource === "trainer" ? { rideTrainerPedalledTime: stats.rideTrainerPedalledTime + tick } : {}) } : {}),
        ...rideCalories(stats, moving, tick),
        rideMaxSpeed: distDelta > 0 ? Math.max(stats.rideMaxSpeed, speed) : stats.rideMaxSpeed,
        myReserve: liveRef.reserve / RESERVE_J,
      });
      if (useGame.getState().rideDistance - persisted > 250) persistDistance();
      tickWorkout(tick, counting);
      tickCoach(tick, counting);
      // Hold the wheel: the metres behind the pace partner (pacer-<id>, the room's), on the loop the short way.
      const pacer = useGame.getState().peers.get(`pacer-${useGame.getState().myId}`), pacerS = pacer?.bufS.at(-1);
      tickWheel(pacerS === undefined ? null : routeDelta(pacerS, myStateRef.current.s, trackLenRef.current, track.closed), tick, counting, useWorkout.getState().done);
      recordTick(Date.now(), counting, moving, () => {
        // The road centre at the rider's station, on the real map when the route has a place on it.
        track.curve.getPointAt(track.uAt(currentS), RECORD_POS);
        const telemetry = selectedTelemetry(), now = performance.now(), place = geo ? worldToGeo(RECORD_POS.x, RECORD_POS.z, geo) : null;
        const trainer = liveRef.inputSource === "trainer", estimated = trainer && !!telemetry.powerDevice?.estimated, live = useSensors.getState().controlLive;
        if (estimated) noteEstimated();
        return {
          d: useGame.getState().rideDistance, alt: RECORD_POS.y + (geo?.elevationOrigin ?? 0), v: speed, s: currentS,
          // Only measured watts go in the file: keyboard power is the game's, not the rider's, and a
          // power meter's dropout is no reading (not a measured 0 W dragging the ride's NP down).
          ...(trainer && liveRef.inputSignal === "live" ? { p: Math.max(0, liveRef.myPower) } : {}),
          ...(telemetry.mode === "trainer" && freshMetric(telemetry.cadence, now) ? { c: telemetry.cadence!.value } : {}),
          ...(telemetry.heartRate ? { hr: telemetry.heartRate } : {}),
          // (A route across the date line: the recorded longitude back within ±180°.)
          ...(place ? { lat: place.latitude, lon: inLongitudeRange(place.longitude) } : {}),
          // The road and the air as the physics had them (GRADE_TAN: this tick's tangent), for the analysis.
          sp: Math.max(0, liveRef.myPower), g: Math.round(grade * 1e4) / 1e4,
          w: Math.round(headwindForHeading(windForWeather(map.meta.weather), GRADE_TAN.x, GRADE_TAN.z) * 100) / 100,
          cr: crrAt(currentS), dr: Math.max(0, liveRef.myDraft), src: trainer ? (estimated ? "e" : "t") : "k",
          ...(live && live.unit === "W" ? { tg: Math.round(live.appliedTarget ?? live.target) } : {}),
        };
      });
    });

    // Told the room is for accounts, then signed in (the HUD's banner): asked again at once, not
    // after the wait a refusal sets.
    // Signed in mid-ride (a guest who signed in, an account out of reach as the ride began): joined
    // again, on the seat and where the rider is, so the room knows the account (races, badges, boards).
    const stopAccountWatch = useAccount.subscribe((a, before) => { if (a.status === "signedIn" && (before.status === "guest" || before.status === "offline" || useGame.getState().roomNeedsAccount)) net.rejoin(); });
    startWind();

    return () => {
      stopAccountWatch();
      awaitSetup?.();
      input.stop();
      bleManager.endRide().catch(()=>{});
      window.removeEventListener("keydown", onVictory);
      liveRef.celebrationUntil = 0;
      liveRef.celebrationRequest = 0;
      net.close();
      useGame.setState({ race: null, raceAction: () => {}, together: false, togetherAction: () => {}, group: null, groupAction: () => {}, roomRefusal: null, myJersey: null });
      followGroup(null);
      liveRef.myTow = 0;
      stopWind();
      stopInput();
      clearInterval(pingTimer);
      stopHud();
      stopAutosave();
      leaveRide();
      persistDistance();
      // The ride left (Choose a route, Ride again): its workout ends with it, its ERG and watts with
      // it (the next ride starts in the rider's own feel). The saved ride above has it, to carry on.
      stopWorkout();
      // Nor does its summary or its finish carry into the next ride: that one's HUD mounts before
      // this engine's next run resets the ride (it read them as its own summary, and logged it).
      useGame.setState({ summaryOpen: false, myS: 0 });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);


  useEffect(() => {
    netRef.current?.setAppearance(myAppearance);
  }, [myAppearance]);
  useEffect(()=>{netRef.current?.setBikeAppearance(myBikeAppearance);},[myBikeAppearance]);
  const packLevel=useGame(s=>s.packLevel);
  useEffect(()=>{netRef.current?.setPack(packLevel);},[packLevel]);
  const pacer=useGame(s=>s.pacerWkg);
  useEffect(()=>{netRef.current?.setPacer(pacer);},[pacer]);
  const ftp=useGame(s=>s.myFtp);
  useEffect(()=>{netRef.current?.setFtp(ftp);},[ftp]);

  // One step of the ride, over the time since the last (a frame or the worker clock, whichever came).
  const lastStepRef = useRef(performance.now());
  const stepRef = useRef<() => void>(() => {});
  const stepGhost = useRideGhost(track);
  stepRef.current = () => {
    // The physics steps at most a quarter second; the ride clock keeps real time (a stalled frame's
    // seconds lost from a lap made it a record while the room carried the rider on).
    const now = performance.now(), elapsed = (now - lastStepRef.current) / 1000, dt = Math.min(.25, elapsed);
    if (dt <= 0) return;
    lastStepRef.current = now;
    // A frozen page's seconds past the step's quarter, ridden as the room rode them (roomClock.ts
    // rideFrozen; the room's word carried to now snapped it 40-70 m forward, the lap untimed).
    if (elapsed > dt && !rideHeld() && useGame.getState().connected) rideFrozen(elapsed - dt, myStateRef.current.power ?? 0, (w, h) => stepLocalPhysics(myStateRef.current, w, 0, h, trackLenRef.current, map.meta.weather, track, liveRef.rideWeightKg));
    // The room's newest word on this rider, carried to now at its speed (and the trip its inputs take
    // to it): a burst after a stall pulls once, not 20 % for each snapshot from the oldest (a 5 s
    // stall snapped the rider 55 m back).
    const own = ownSnapRef.current;
    if (own && now - liveRef.teleportAt >= TELEPORT_GRACE_MS) {
      const len = trackLenRef.current, target = own.s + own.v * Math.max(0, now - own.sentAt + Math.min(200, useGame.getState().ping / 2)) / 1000;
      const drift = routeDelta(target, myStateRef.current.s, len, track.closed);
      if (Math.abs(drift) > 30) {
        myStateRef.current.s = routeStation(target, len, track.closed);
        myStateRef.current.v = own.v;
        // Put ahead (a friend's wheel): the lap counts, not its time (a short one was a PB). Held
        // back (inputs lost), the lap only grows.
        if (drift > 0) { lapTimerRef.current.partial = true; liveRef.lapPartial = true; }
      } else {
        myStateRef.current.s += drift * 0.2;
        myStateRef.current.v += (own.v - myStateRef.current.v) * 0.2;
      }
    }
    ownSnapRef.current = null;
    if (!rideHeld()) clockRef.current += elapsed * 1000;
    // A pause stops this clock but not the room's (its boards time the whole way): a segment or a lap
    // under way is ridden on untimed, as one entered part-way is, never a record without the pause.
    else if (lapTimerRef.current.started) {
      for (const r of segmentStateRef.current.values()) r.partial = true;
      if (!lapTimerRef.current.partial) { lapTimerRef.current.partial = true; liveRef.lapPartial = true; }
    }
    liveRef.rideClock = clockRef.current;
    stepGhost();
    // Honour any pending debug teleport before stepping physics so the
    // remainder of the frame uses the new arc-length. We also send a
    // dedicated `teleport` message so the SERVER snaps too — without that,
    // the next reconciliation would drag the rider straight back since
    // server is authoritative for `s`.
    if (liveRef.teleportS != null) {
      const len = trackLenRef.current;
      const target = routeStation(liveRef.teleportS,len,track.closed);
      myStateRef.current.s = target;
      myStateRef.current.v = 0;
      myStateRef.current.lat = track.ridingLineAt(target);
      liveRef.teleportS = null;
      liveRef.teleportAt = performance.now();
      netRef.current?.teleport(target);
    }
    const inp = rideInput(inputRef.current?.poll() ?? { pedal: 0, brake: 0, steer: 0, attack: false });
    // Same attack model as the server: Shift surges above threshold on the sprint reserve.
    const telemetry = selectedTelemetry(), keyboardRide = telemetry.mode === "keyboard" && liveRef.wattOverride == null;
    // Sitting in, as the room does it: closing on a wheel, the keyboard pedal eases to hold it.
    const pedal = keyboardRide && !inp.attack && inp.pedal > 0 ? sitInPedal(inp.pedal, myStateRef.current, peersRef.current.values(), track, trackLenRef.current) : inp.pedal;
    const surge = keyboardAttack(pedal, inp.attack, KEYBOARD_THRESHOLD_W, liveRef.reserve, dt);
    liveRef.reserve = keyboardRide ? surge.reserve : keyboardAttack(0, false, 1, liveRef.reserve, dt).reserve;
    liveRef.attacking = keyboardRide && inp.attack && inp.pedal > .05;
    const effort=heldEffort(resolveRideEffort({...telemetry,pedal:inp.pedal,override:liveRef.wattOverride,keyboardPower:surge.power}));
    // The room's rule: keyboard watts move the keyboard rider's weight, not the stated one.
    // In a race the room may hold the rider at their week's highest weight (RaceEntrant.kg): predicted alike.
    const race = useGame.getState().race, racer = race && race.phase !== "done" ? race.entrants.find(e => e.id === myIdRef.current && e.finishMs === undefined) : undefined;
    const bodyKg = racer?.kg ?? liveRef.myWeightKg;
    // And under way, a racer on the keyboard rolls (races are ridden on measured power): no keyboard
    // watts, their own weight (room.go rollsInRace).
    const onKeys = effort.source === "keyboard" && liveRef.wattOverride == null, rolling = onKeys && race?.phase === "racing" && !!racer;
    const powerW = rolling ? 0 : effort.powerW;
    const riderWeight = liveRef.rideWeightKg = onKeys && !rolling ? KEYBOARD_RIDER_KG : bodyKg;
    stepLocalPhysics(myStateRef.current, powerW, inp.brake, dt, trackLenRef.current, map.meta.weather, track, riderWeight);
    // On a wheel, and not steering, the rider tucks in behind it: its line, not the road's.
    const myWheel = wheelInLine(myStateRef.current.s, peersRef.current.values(), trackLenRef.current, track.closed);
    stepLateral(myStateRef.current, inp.steer, dt, myWheel ? myWheel.state.lat : track.ridingLineAt(myStateRef.current.s), track.lateralLimitAt(myStateRef.current.s));
    liveRef.myS = myStateRef.current.s;
    liveRef.myV = myStateRef.current.v;
    liveRef.myLat = myStateRef.current.lat;
    liveRef.myPower=powerW;
    myStateRef.current.power = powerW;
    myStateRef.current.cadenceRpm=effort.cadenceRpm;
    liveRef.inputSource=effort.source;
    liveRef.inputSignal=effort.signal;
    track.physicsTangentAt(GRADE_TAN,myStateRef.current.s);
    const headwind=headwindForHeading(windForWeather(map.meta.weather),GRADE_TAN.x,GRADE_TAN.z);
    const aero=Math.max(0,aerodynamicForce(myStateRef.current.v,headwind,riderCdA(liveRef.rideWeightKg)));
    liveRef.draftShare=aero>0?Math.max(0,Math.min(DRAFT_MAX_SHARE,liveRef.myDraft/(aero*Math.max(.5,myStateRef.current.v)))):0;
    if(!track.closed&&myStateRef.current.s>=track.length){if(useSensors.getState().rideActive)bleManager.endRide().catch(()=>{});}
    // A held ride (paused, loading, ended) feels flat and still on a smart trainer, not the climb it stopped on.
    else if(rideHeld())bleManager.updateEnvironment({grade:0,headwindMps:0,speedMps:myStateRef.current.v,massKg:systemMass(liveRef.myWeightKg),cdA:riderCdA(liveRef.myWeightKg),draftReduction:0,held:true,towed:false});
    else bleManager.updateEnvironment({grade:GRADE_TAN.y/Math.max(.001,Math.hypot(GRADE_TAN.x,GRADE_TAN.z)),headwindMps:headwind,
      // The trainer feels the weight the room moves the rider at (a race may hold them heavier).
      // (Towed: the group's pull carries the rider faster than their own legs, keep together.)
      speedMps:myStateRef.current.v,massKg:systemMass(bodyKg),cdA:riderCdA(bodyKg),draftReduction:liveRef.draftShare,crr:crrAt(myStateRef.current.s),held:false,towed:towedAlong(liveRef.myTow)});
    if (liveRef.celebrationRequest > 0) {
      liveRef.celebrationRequest = 0;
      liveRef.celebrationUntil = performance.now() + 3500;
      netRef.current?.celebrate();
    }
    // A ride on to the nearest person (not a bot) within reach of the riders list; the room says
    // when it went.
    if (liveRef.rideOnRequest > 0) {
      liveRef.rideOnRequest = 0;
      const peers = useGame.getState().peers, asked = liveRef.rideOnTo;
      liveRef.rideOnTo = null;
      const to = asked && peers.has(asked) && rideOnTarget([peers.get(asked)!], myStateRef.current.s, track) === asked ? asked : rideOnTarget(peers.values(), myStateRef.current.s, track);
      if (to) netRef.current?.rideOn(to);
      else useGame.setState({ rideOn: { kind: "none", name: "", at: Date.now() } });
    }

    // Update wind audio volume by speed.
    updateWind(myStateRef.current.v);
    updateFreewheel(myStateRef.current.v, powerW);

    // Lap timing — detect crossing start line (s wraps from near end to near start).
    const currentS = myStateRef.current.s;
    const lapTimer = lapTimerRef.current;
    if (!lapTimer.started && myStateRef.current.v > 0.5) { lapTimer.started = true; lapTimer.lapStartTime = clockRef.current; liveRef.lapStartedAt = lapTimer.lapStartTime; }
    if (track.closed && currentS > trackLenRef.current * .25 && currentS < trackLenRef.current * .75) lapTimer.armed = true;
    if (liveRef.myTow !== 0) lapTimer.towed = true;
    if (track.closed ? lapTimer.armed && lapTimer.lastS > trackLenRef.current * 0.9 && currentS < trackLenRef.current * 0.1 : !lapTimer.finished && lapTimer.lastS<track.length && currentS>=track.length) {
      lapTimer.armed = false; lapTimer.finished = !track.closed;
      // Crossed finish line!
      const lapTime = clockRef.current - lapTimer.lapStartTime;
      // Ridden whole since the line on measured power: only such a lap is a record or a badge (a lap
      // begun mid-way, by joining a friend or a jump, or ridden on the keyboard is neither).
      const measured = useGame.getState().rideMeasured, whole = measured - lapTimer.measuredAt >= wholeLap(trackLenRef.current);
      const pbKey = `op:pb:${map.meta.routeId??map.meta.name}`;
      const prevPB = parseInt(localStorage.getItem(pbKey) ?? "0", 10);
      const pb = lapRecord(lapTime, prevPB, whole, lapTimer.partial, lapTimer.towed), continuedLap = lapTimer.continued;
      if (pb) {
        localStorage.setItem(pbKey, String(Math.round(lapTime)));
        if (prevPB > 0) liveRef.celebrationRequest++;
      }
      if (track.closed && lapTimer.partial) {
        // The lap a continued ride finishes: counted, not timed.
        const stats = useGame.getState();
        lapTimer.laps++;
        useGame.setState({ rideLaps: lapTimer.laps });
        lapTimer.startDistance = stats.rideDistance; lapTimer.startClimb = stats.rideClimb;
      } else if (track.closed) {
        // The ride's best lap is of laps ridden round from the line (a jump's metres don't count).
        const stats = useGame.getState(), round = stats.rideDistance - lapTimer.startDistance >= wholeLap(trackLenRef.current);
        lapTimer.laps++;
        useGame.setState({ rideLaps: lapTimer.laps, rideBestLapMs: !round ? stats.rideBestLapMs : stats.rideBestLapMs ? Math.min(stats.rideBestLapMs, lapTime) : lapTime, lastLap: { id: performance.now(), lap: lapTimer.laps, timeMs: lapTime, distance: stats.rideDistance - lapTimer.startDistance, climb: stats.rideClimb - lapTimer.startClimb, bestMs: pb ? 0 : prevPB, pb: pb && prevPB > 0 } });
        lapTimer.startDistance = stats.rideDistance; lapTimer.startClimb = stats.rideClimb;
      }
      lapTimer.lapStartTime = clockRef.current;
      lapTimer.partial = false; liveRef.lapPartial = false; lapTimer.towed = false; lapTimer.continued = false;
      liveRef.lapStartedAt = track.closed ? lapTimer.lapStartTime : null;
      liveRef.lapsDone++;
      // A catalog route (not one of yours) ridden whole: its badge, the first time. Not the lap a
      // continued ride finishes: its metres before the reload aren't known (nor are they the room's).
      // Signed in, the room's count is the badge (onRouteBadge): the account has what it counts.
      const route = getRequestedMap();
      if (route && !map.meta.routeId && whole && !continuedLap && useAccount.getState().status !== "signedIn" && earnBadge(route)) showRouteBadge(route);
      lapTimer.measuredAt = measured;
    }
    lapTimer.lastS = currentS;
    lapTimer.currentLapTime = clockRef.current - lapTimer.lapStartTime;

    // Segment timing: each segment on its own, in the route's order. Off one over its end, it is
    // timed; entered anywhere but its start (a jump, a resync), ridden out untimed. The banner shows
    // the one entered first of those still running (the climb, until its top, then the descent).
    const s = myStateRef.current.s, running = segmentStateRef.current;
    for (const seg of segments) {
      const on = onSegment(seg, s), held = running.get(seg.id);
      if (on && !held) { const g = useGame.getState(); running.set(seg.id, { enterTime: clockRef.current, partial: Math.abs(routeDelta(s, seg.startS, trackLenRef.current, track.closed)) > SEGMENT_EDGE_M, endS: seg.endS, distanceAt: g.rideDistance, measuredAt: g.rideMeasured }); }
      if (!held || on) continue;
      running.delete(seg.id);
      // Left anywhere but over its end (turned back, a jump): no time either.
      const pastEnd = routeDelta(s, held.endS, trackLenRef.current, track.closed);
      if (held.partial || pastEnd < 0 || pastEnd > SEGMENT_EDGE_M) continue;
      // A record is ridden on measured power, 90 % of its metres as a lap record's: the keyboard is
      // for play (raceAccess.ts), and a basic trainer's wheel-speed estimate isn't a measurement.
      // In a room, the room's word decides the record (segmentOfficials.ts).
      const g = useGame.getState(), measured = g.rideMeasured - held.measuredAt >= (g.rideDistance - held.distanceAt) * BADGE_SHARE;
      const done = officialsRef.current.ended(seg.id, clockRef.current - held.enterTime, measured, performance.now(), g.connected);
      if (done) segmentDone(done);
    }
    for (const done of officialsRef.current.expired(performance.now(), useGame.getState().connected)) segmentDone(done);
    let shown: { seg: (typeof segments)[number]; enterTime: number } | null = null;
    for (const seg of segments) { const r = running.get(seg.id); if (r && !r.partial && (!shown || r.enterTime < shown.enterTime)) shown = { seg, enterTime: r.enterTime }; }
    // perf: publish on a change only; a fresh object every frame re-rendered the HUD 60×/s.
    if (shown && useGame.getState().activeSegment?.id !== shown.seg.id) setActiveSegment({ id: shown.seg.id, name: shown.seg.name, kind: shown.seg.kind ?? "segment", elapsedMs: clockRef.current - shown.enterTime });
    else if (!shown && useGame.getState().activeSegment) setActiveSegment(null);

    const renderTs = performance.now() - INTERP_DELAY_MS;
    // Others are drawn where they are now, as you are: the interpolation's delay and the trip from
    // the room made up at their speed (a rider's speed hardly changes in a tenth of a second), so a
    // wheel 2 m ahead looks 2 m ahead, not alongside.
    const lead = (INTERP_DELAY_MS + Math.min(200, useGame.getState().ping / 2)) / 1000;
    for (const p of peersRef.current.values()) {
      const buf = p.bufT;
      if (buf.length >= 2) {
        let i = buf.length - 1;
        while (i > 0 && buf[i] > renderTs) i--;
        const t0 = buf[i];
        const t1 = buf[Math.min(i + 1, buf.length - 1)];
        const s0 = p.bufS[i];
        const s1 = p.bufS[Math.min(i + 1, p.bufS.length - 1)];
        const span = Math.max(1, t1 - t0);
        const k = Math.min(1, Math.max(0, (renderTs - t0) / span));
        const ds = routeDelta(s1, s0, trackLenRef.current,track.closed);
        // Past the newest sample (a far rider is sent twice a second, SNAP_NEAR_M), carried on at
        // its speed rather than held there and jumping at the next one; a second at most.
        const ahead = t1 === t0 && renderTs > t0 ? p.v * Math.min(1, (renderTs - t0) / 1000) : 0;
        p.state.s = routeStation(s0 + ds * k + ahead + p.v * lead, trackLenRef.current, track.closed);
        p.state.v = p.v;
      } else if (buf.length === 1) {
        p.state.s = p.bufS[0];
        p.state.v = p.v;
      }
    }
    // Riders ride in line and make room (laneLayout.ts).
    const { order, targets } = laneTargets(peersRef.current.values(), myStateRef.current, trackLenRef.current, track.closed, p => track.ridingLineAt(p.state.s) + laneOffset(p.id));
    order.forEach((p, i) => {
      const limit = track.lateralLimitAt(p.state.s), target = Math.max(-limit, Math.min(limit, targets[i]));
      p.state.lat += (target - p.state.lat) * Math.min(1, dt * 1.6);
    });
  };
  // Frames stop in a hidden tab and in the simple mode: the worker clock then
  // steps the ride (the trainer's grade, the power shown, laps and segments carry on).
  useEffect(() => every(1000 / STEP_HZ, () => { if (performance.now() - lastStepRef.current > 100) stepRef.current(); }), []);
  // Photos are this ride's.
  useEffect(() => clearPhotos(), []);

  return { track, myStateRef, peersRef, stepRef, myAppearance, myBikeAppearance };
}

// Lateral steering integration. A/D shift the rider sideways within tarmac
// bounds; release to gently re-centre. Speed of sideways shift scales with
// forward speed so it feels like a bike, not a hovercraft.

/** The rider whose wheel a rider at `s` is on, if any (the nearest IN_LINE_M ahead). */
function wheelInLine(s: number, peers: Iterable<PeerEntry>, len: number, closed: boolean): PeerEntry | null {
  let wheel: PeerEntry | null = null, best = Infinity;
  for (const p of peers) {
    const gap = routeDelta(p.state.s, s, len, closed);
    if (gap >= IN_LINE_M[0] && gap <= IN_LINE_M[1] && gap < best) { wheel = p; best = gap; }
  }
  return wheel;
}

function stepLateral(
  state: { v: number; lat: number },
  steer: number,
  dt: number,
  line: number,
  limit: number,
) {
  // Steering effectiveness rises with forward speed (you can't steer at v=0).
  const effective = Math.min(1, state.v / 4);
  const driven = steer * RIGHT * STEER_SPEED * effective;
  // With no steer input, ease back to the riding line without overshooting it.
  let recenter = 0;
  if (Math.abs(steer) < 0.05) {
    const off = state.lat - line, sign = off > 0 ? -1 : off < 0 ? 1 : 0;
    recenter = sign * STEER_RECENTER * effective;
    if (Math.abs(recenter * dt) > Math.abs(off)) {
      state.lat = line;
      recenter = 0;
    }
  }
  state.lat += (driven + recenter) * dt;
  if (state.lat > limit) state.lat = limit;
  if (state.lat < -limit) state.lat = -limit;
}

// --- helpers ---------------------------------------------------------------

// Mirror of server physics — kept tight to avoid reconciliation drift.
// Constants live in lockstep with src/server/room.ts.
const MAX_SPEED = 22;

/** The keyboard pedal sitting on the nearest rider ahead within the draft (the room's computeSitIns):
 *  each rider where the room has it now, its last snapshot carried on at its speed. */
function sitInPedal(pedal: number, me: { s: number; v: number }, peers: Iterable<PeerEntry>, track: ReturnType<typeof getTrack>, trackLen: number): number {
  const now = performance.now();
  let wheel: PeerEntry | null = null, gap = Infinity;
  for (const p of peers) {
    const last = p.bufS.length - 1;
    if (last < 0) continue;
    const at = p.bufS[last] + p.v * Math.min(.5, Math.max(0, (now - p.bufT[last]) / 1000));
    let d = at - me.s;
    if (track.closed) d = ((d % trackLen) + trackLen) % trackLen;
    if (d > .5 && d <= DRAFT_BIKE_LEN_M + DRAFT_END_M && d < gap) { wheel = p; gap = d; }
  }
  if (!wheel) return pedal;
  const want = sitInSpeed(gap, wheel.v);
  if (me.v <= want) return pedal;
  track.physicsTangentAt(GRADE_TAN, me.s);
  const grade = GRADE_TAN.y / Math.max(.0001, Math.hypot(GRADE_TAN.x, GRADE_TAN.z)), headwind = headwindForHeading(windForWeather(getMap().meta.weather), GRADE_TAN.x, GRADE_TAN.z);
  return Math.min(pedal, holdPower(me.v, want, grade, systemMass(KEYBOARD_RIDER_KG), riderCdA(KEYBOARD_RIDER_KG), headwind, liveRef.myDraft, crrAt(me.s)) / KEYBOARD_THRESHOLD_W);
}

function stepLocalPhysics(
  state: { s: number; v: number },
  requestedPower: number,
  brake: number,
  dt: number,
  trackLen: number,
  weather: string,
  track: ReturnType<typeof getTrack>,
  riderWeightKg: number,
) {
  if(!track.closed && state.s>=trackLen){state.s=trackLen;state.v=0;return;}
  const power = requestedPower;
  const v = Math.max(state.v, 0.5);
  track.physicsTangentAt(GRADE_TAN, state.s);
  const grade=GRADE_TAN.y/Math.max(.0001,Math.hypot(GRADE_TAN.x,GRADE_TAN.z));
  const headwind=headwindForHeading(windForWeather(weather),GRADE_TAN.x,GRADE_TAN.z);
  const mass=systemMass(riderWeightKg);
  const resistance=roadLoadForce(state.v,grade,mass,riderCdA(riderWeightKg),headwind,liveRef.myDraft,crrAt(state.s));
  const fBrake = brake * 350;
  const fDrive = power*DRIVETRAIN_EFFICIENCY/v;
  // Keep together: the room's tow, as the room applies it.
  const fNet = fDrive-resistance-fBrake+liveRef.myTow;
  liveRef.ownLegs = onOwnLegs(liveRef.myTow, fDrive, resistance);
  let nv = state.v + (fNet / mass) * dt;
  if (nv < 0) nv = 0;
  if (nv > MAX_SPEED) nv = MAX_SPEED;
  state.v = nv;
  state.s = routeStation(state.s + state.v * dt,trackLen,track.closed);
  if(!track.closed && state.s>=trackLen)state.v=0;
}

/** The segment at a route station (a segment on a loop may wrap past the start line). */
/** A route badge, the first time: the summary's tick, and a photo of it for the ride card, as at a
 *  climb's top or a record (ridePhotos.ts). */
/** A segment ridden (the room's word in a room, the ride's own off one): its banner and its place
 *  among your bests when it counts, the ride's list, a photo at a climb's top or a record. */
function segmentDone(done: SegmentDone) {
  const map = getMap(), seg = map.meta.segments?.find(s => s.id === done.id);
  if (!seg) return;
  const rank = done.counts ? recordEffort(map.meta.name, seg.id, done.ms) : 0, isPR = rank === 1;
  // The room's word late (its end said without it): the effort takes its time, and is said again
  // only when it counts.
  if (done.late) { amendSegmentEffort(seg.id, Math.round(done.ms), rank); if (!done.counts) return; }
  // The room's word with the banner, so the board's line joins it (SegmentBanner).
  if (done.room) useGame.setState({ officialSegment: { ...done.room, at: Date.now() } });
  useGame.getState().setLastSegmentTime({ id: seg.id, timeMs: done.ms, isPR, rank });
  if (!done.late) noteSegmentEffort({ id: seg.id, name: seg.name, kind: seg.kind ?? "segment", ms: Math.round(done.ms), rank, at: Date.now() });
  if (seg.kind === "kom" || isPR) void takePhoto(`${seg.name}${isPR ? " · PR" : ""}`, true);
}

function showRouteBadge(route: string) {
  useGame.setState({ routeBadge: { id: performance.now(), route } });
  void takePhoto(`${getMap().meta.name} · route badge`, true);
}

/** A held ride (paused, loading, ended) takes no power, a trainer's measured watts included:
 *  otherwise pedalling on through the menu would push the rider past the brakes. */
function heldEffort<T extends { powerW: number }>(effort: T): T {
  return rideHeld() ? { ...effort, powerW: 0 } : effort;
}

function laneOffset(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return PACK_LINES[Math.abs(h) % PACK_LINES.length];
}

function useForceTick() {
  const [, setN] = useState(0);
  return () => setN((n) => n + 1);
}
/** This tick's calories (calories.ts): from the rider's power on a trainer (or a basic trainer's
 *  estimate), else from heart rate when age and sex are known, else none (keyboard watts are the game's). */
function rideCalories(stats: { rideKcal: number; rideKcalFrom: "power" | "heart" | null }, moving: boolean, tick: number): { rideKcal: number; rideKcalFrom: "power" | "heart" | null } {
  if (!moving) return { rideKcal: stats.rideKcal, rideKcalFrom: stats.rideKcalFrom };
  const g = useGame.getState(), weight = liveRef.myWeightKg, hr = selectedTelemetry().heartRate;
  const from = liveRef.inputSource === "trainer" ? "power" : hr && g.myAge !== null && g.mySex !== null ? "heart" : null;
  if (!from) return { rideKcal: stats.rideKcal, rideKcalFrom: stats.rideKcalFrom };
  const watts = from === "power" ? metabolicWattsFromPower(Math.max(0, liveRef.myPower), weight) : metabolicWattsFromHeartRate(hr!, weight, g.myAge!, g.mySex!);
  return { rideKcal: stats.rideKcal + watts * tick / J_PER_KCAL, rideKcalFrom: from };
}
