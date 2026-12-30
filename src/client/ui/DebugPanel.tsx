// Debug panel — set power directly without spamming the W key. Useful for:
//   • Physics testing (steady 200W, 350W, 600W, 1000W).
//   • Sprint feel calibration.
//   • Driving past obstacles without holding keys.
//
// Visibility: hidden by default. Show with ?debug=1 in the URL or by pressing
// the backtick (`) key — toggles in/out.
//
// Internals: writes the desired wattage to liveRef.wattOverride. Game's
// input timer forwards changes to the SERVER, which uses it in place of
// pedal-derived power. The same effective effort drives local prediction and
// animation immediately; a selected trainer remains authoritative for measured watts.

import { useEffect, useState } from "react";
import { liveRef, useGame } from "../store";
import {useSensors} from "../ble/state";

const PRESETS = [
  { label: "0", w: 0 },
  { label: "150", w: 150 },
  { label: "220 FTP", w: 220 },
  { label: "350", w: 350 },
  { label: "500", w: 500 },
  { label: "1000", w: 1000 },
];

export function DebugPanel() {
  const trainer=useSensors(s=>s.mode==="trainer");
  // Visibility lives in the global store so other surfaces (e.g. the Minimap
  // click-to-teleport) can read the same state.
  const visible = useGame((s) => s.debugMode);
  const setVisible = useGame((s) => s.setDebugMode);
  const orbit = useGame((s) => s.debugOrbit);
  const setOrbit = useGame((s) => s.setDebugOrbit);
  const [power, setPower] = useState(0);
  const [posture, setPosture] = useState<"auto" | "seated" | "standing" | "drops">("auto");
  const [motion, setMotion] = useState({ standing: 0, victory: 0, drops: 0, cadence: 0, phase: 0 });
  useEffect(() => {
    if (!visible) return;
    const timer = setInterval(() => setMotion({ standing: liveRef.riderStanding, victory: liveRef.riderVictory, drops: liveRef.riderDrops,
      cadence: liveRef.riderCadence, phase: liveRef.riderPhase }), 150);
    return () => clearInterval(timer);
  }, [visible]);
  useEffect(() => {
    liveRef.riderPosture = visible ? posture : "auto";
    return () => { liveRef.riderPosture = "auto"; };
  }, [visible, posture]);

  // Toggle on backtick.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.code === "Backquote") {
        setVisible(!useGame.getState().debugMode);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [setVisible]);

  // Mirror the slider value into liveRef. The Game input timer notices the
  // change and pushes it to the server. 0 → null means "use keyboard".
  useEffect(() => {
    liveRef.wattOverride = power > 0 ? power : null;
  }, [power]);
  // When the panel is closed, also clear the override so the rider goes
  // back to keyboard control instead of being stuck at the last value, and
  // exit orbit camera so the chase camera resumes.
  useEffect(() => {
    if (!visible) {
      if (power !== 0) setPower(0);
      if (orbit) setOrbit(false);
    }
  }, [visible, power, orbit, setOrbit]);

  if (!visible) return null;

  return (
    <div className="hud-debug">
      <div className="dbg-title">
        DEBUG
        <button className="dbg-close" onClick={() => setVisible(false)} title="Hide (`)">
          ×
        </button>
      </div>
      <div className="dbg-row">
        <span className="dbg-label">Power</span>
        <span className="dbg-value">{trainer?Math.round(liveRef.myPower):power}<small> W</small></span>
      </div>
      <input
        className="dbg-slider"
        type="range"
        min={0}
        max={1500}
        step={10}
        value={power}
        disabled={trainer}
        onChange={(e) => setPower(Number(e.target.value))}
      />
      <div className="dbg-presets">
        {PRESETS.map((p) => (
          <button
            key={p.label}
            className={"dbg-preset" + (power === p.w ? " active" : "")}
            disabled={trainer}
            onClick={() => setPower(p.w)}
          >
            {p.label}
          </button>
        ))}
      </div>
      <div className="dbg-row dbg-row-toggle">
        {trainer&&<small>Trainer input active · choose Keyboard in Devices to use debug watts.</small>}
        <span className="dbg-label">Orbit camera</span>
        <button
          className={"dbg-preset" + (orbit ? " active" : "")}
          onClick={() => setOrbit(!orbit)}
          title="Drag to rotate · scroll to zoom"
        >
          {orbit ? "ON" : "OFF"}
        </button>
      </div>
      <div className="dbg-hint">
        <div className="dbg-row" data-rider-standing={motion.standing} data-rider-victory={motion.victory} data-rider-drops={motion.drops} data-rider-phase={motion.phase}>
          <span>{motion.victory > .5 ? "Victory" : motion.standing > .5 ? "Standing" : motion.drops > .5 ? "Drops" : "Seated"}</span>
          <span>{Math.round(motion.cadence)} rpm</span>
        </div>
        <div className="dbg-presets">
          {(["auto", "seated", "standing", "drops"] as const).map((mode) => (
            <button key={mode} className={"dbg-preset" + (posture === mode ? " active" : "")} onClick={() => setPosture(mode)}>{mode}</button>
          ))}
          <button className="dbg-preset" onClick={() => { liveRef.celebrationRequest++; }}>Victory (V)</button>
          <a href="/animation-lab" target="_blank" rel="noreferrer">Animation lab ↗</a>
        </div>
        backtick (<kbd>`</kbd>) to toggle · 0 = use keyboard
        {orbit ? " · drag = rotate, wheel = zoom" : ""}
      </div>
    </div>
  );
}
