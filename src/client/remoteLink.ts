// The phone link, on the riding tab: it hosts under a short code (the QR the HUD shows), sends the
// ride's numbers four times a second, and does what the phone's buttons ask (pause, shift, ERG,
// workout steps). Through the game server, so the phone needs no app and no shared Wi-Fi.
import { freshMetric } from "./rideEffort";
import { create } from "zustand";
import { speed as toSpeed, useUnits } from "./units";
import { liveRef, useGame } from "./store";
import { selectedTelemetry, useSensors } from "./ble/state";
import { bleManager } from "./ble/manager";
import { useWorkout, skipStep } from "./workoutPlayer";
import { workoutAt } from "@shared/workout";

interface LinkState { status: "off" | "connecting" | "on" | "error"; code: string | null; phones: number; error?: string; origin: string }
export const useRemoteLink = create<LinkState>(() => ({ status: "off", code: null, phones: 0, origin: location.origin }));

let socket: WebSocket | null = null, timer: ReturnType<typeof setInterval> | null = null;

export const remoteSocketUrl = () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/remote`;
/** The page a phone opens (the QR's contents). */
export const remotePageUrl = (code: string, origin = useRemoteLink.getState().origin) => `${origin}/remote?c=${code}`;

export function startRemoteLink() {
  if (socket) return;
  useRemoteLink.setState({ status: "connecting", code: null, phones: 0, error: undefined });
  fetch("/api/remote/origin").then(r => r.json()).then((o: { origin: string | null }) => { if (o.origin) useRemoteLink.setState({ origin: o.origin }); }).catch(() => {});
  const ws = new WebSocket(remoteSocketUrl());
  socket = ws;
  ws.onopen = () => ws.send(JSON.stringify({ t: "host" }));
  ws.onmessage = e => {
    let m: { t: string; code?: string; count?: number; action?: string; msg?: string };
    try { m = JSON.parse(String(e.data)); } catch { return; }
    if (m.t === "code" && m.code) { useRemoteLink.setState({ status: "on", code: m.code }); timer ??= setInterval(sendState, 250); }
    else if (m.t === "phones") useRemoteLink.setState({ phones: m.count ?? 0 });
    else if (m.t === "cmd" && m.action) act(m.action);
    else if (m.t === "err") useRemoteLink.setState({ status: "error", error: m.msg });
  };
  ws.onclose = () => { stop(); if (useRemoteLink.getState().status !== "off") useRemoteLink.setState({ status: "error", error: useRemoteLink.getState().error ?? "The phone link closed." }); };
}

export function stopRemoteLink() { stop(); useRemoteLink.setState({ status: "off", code: null, phones: 0, error: undefined }); }

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
  const ws = socket;
  socket = null;
  if (ws && ws.readyState <= WebSocket.OPEN) ws.close();
}

/** What the phone shows. */
function sendState() {
  if (socket?.readyState !== WebSocket.OPEN || !useRemoteLink.getState().phones) return;
  const g = useGame.getState(), s = useSensors.getState(), telemetry = selectedTelemetry(), w = useWorkout.getState(), units = useUnits.getState().units;
  const at = w.workout && !w.done ? workoutAt(w.workout, w.elapsed, g.myFtp, w.bias) : null;
  socket.send(JSON.stringify({
    t: "state", units, power: Math.round(g.myPower), wkg: +(g.myPower / liveRef.rideWeightKg).toFixed(1), speed: +toSpeed(g.myV, units).toFixed(1), grade: +(g.myGrade * 100).toFixed(1),
    // Cadence as the HUD reads it: a fresh reading, riding on the trainer (not a quiet sensor's last).
    cadence: telemetry.mode === "trainer" && telemetry.cadence && freshMetric(telemetry.cadence, performance.now(), 3000) ? Math.round(telemetry.cadence.value) : null, hr: telemetry.heartRate ? Math.round(telemetry.heartRate) : null,
    time: Math.round(g.rideTime), distance: Math.round(g.rideDistance), paused: g.paused,
    gear: s.controlMode === "gears" ? s.gear : null, erg: s.controlMode === "erg" ? s.ergWatts : null,
    workout: w.workout && at ? { name: w.workout.name, watts: at.watts, left: Math.round(at.left), next: at.nextWatts, step: at.index + 1, steps: w.workout.steps.length } : null,
  }));
}

/** A phone's button. */
function act(action: string) {
  const s = useSensors.getState();
  if (action === "pause") window.dispatchEvent(new CustomEvent("openpack:ride-panel", { detail: "toggle-pause" }));
  else if (action === "shift-up") bleManager.shift(1);
  else if (action === "shift-down") bleManager.shift(-1);
  // Riding by heart rate, ERG's ± moves the heart's target by a beat instead of the watts.
  else if (action === "erg-up") s.setControlTuning(s.hrTarget !== null ? { hrTarget: s.hrTarget + 1 } : { ergWatts: s.ergWatts + 5 });
  else if (action === "erg-down") s.setControlTuning(s.hrTarget !== null ? { hrTarget: s.hrTarget - 1 } : { ergWatts: s.ergWatts - 5 });
  else if (action === "skip-on") skipStep(1);
  else if (action === "skip-back") skipStep(-1);
  else if (action === "ride-on") liveRef.rideOnRequest++;
}
