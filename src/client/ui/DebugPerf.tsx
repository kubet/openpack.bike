// Debug perf overlay. Polls perfRef at 10 Hz, renders FPS / frame-ms,
// draws a sparkline of the last ~3 s of frame durations, and shows the
// three.js renderer's draw-call + triangle + memory counts so spikes can
// be correlated with what the scene was doing.
//
// Effect toggles let you quickly turn off particle systems / screen
// shake / etc. without leaving the game, so you can A/B which feature is
// driving a fps drop.

import { useEffect, useRef, useState } from "react";
import { useGame } from "../store";
import { perfRef, readPerfSnapshot, PERF_FRAME_HISTORY } from "../perfRef";
import {
  useEffectToggles,
  setEffectEnabled,
  type EffectToggle,
} from "../effectToggles";
import { getTraceEvents, getTraceRevision } from "../perfTrace";

const POLL_MS = 100;
const SPARK_W = 220;
const SPARK_H = 40;

// Frame-time thresholds for colouring spikes (16.7 ms = 60 fps).
const MS_GOOD = 18;
const MS_WARN = 28;

export function DebugPerf() {
  const visible = useGame((s) => s.debugMode);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [snap, setSnap] = useState(() => readPerfSnapshot());
  const [traceRev, setTraceRev] = useState(() => getTraceRevision());
  // Live subscription to the reactive toggle store — the chips reflect actual
  // state and clicking one re-renders both this panel AND World/Minimap.
  const toggles = useEffectToggles();

  // Poll perfRef at 10 Hz — updating React state at 60 fps would itself
  // become the perf problem we're trying to measure.
  useEffect(() => {
    if (!visible) return;
    let raf = 0;
    let timer: number;
    const tick = () => {
      setSnap(readPerfSnapshot());
      drawSparkline(canvasRef.current);
      setTraceRev(getTraceRevision());
      timer = window.setTimeout(tick, POLL_MS);
    };
    timer = window.setTimeout(tick, POLL_MS);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(raf);
    };
  }, [visible]);

  if (!visible) return null;

  const fpsColor =
    snap.fps >= 55 ? "#7ac57a" : snap.fps >= 40 ? "#f1c40f" : "#e74c3c";

  const setTog = (k: EffectToggle, v: boolean) => {
    setEffectEnabled(k, v);
  };

  return (
    <div className="hud-perf">
      <div className="dbg-title">PERF</div>
      <div className="perf-grid">
        <div className="perf-stat">
          <span className="perf-label">FPS</span>
          <span className="perf-value" style={{ color: fpsColor }}>
            {snap.fps.toFixed(0)}
          </span>
        </div>
        <div className="perf-stat">
          <span className="perf-label">avg</span>
          <span className="perf-value">{snap.avgMs.toFixed(1)}<small>ms</small></span>
        </div>
        <div className="perf-stat">
          <span className="perf-label">p95</span>
          <span className="perf-value">{snap.p95Ms.toFixed(1)}<small>ms</small></span>
        </div>
        <div className="perf-stat">
          <span className="perf-label">max</span>
          <span className="perf-value">{snap.maxMs.toFixed(1)}<small>ms</small></span>
        </div>
      </div>
      <canvas
        ref={canvasRef}
        width={SPARK_W}
        height={SPARK_H}
        className="perf-spark"
      />
      <div className="perf-grid perf-grid-bottom">
        <div className="perf-stat">
          <span className="perf-label">draws</span>
          <span className="perf-value">{snap.draws}</span>
        </div>
        <div className="perf-stat">
          <span className="perf-label">tris</span>
          <span className="perf-value">{formatCount(snap.tris)}</span>
        </div>
        <div className="perf-stat">
          <span className="perf-label">geoms</span>
          <span className="perf-value">{snap.geoms}</span>
        </div>
        <div className="perf-stat">
          <span className="perf-label">tex</span>
          <span className="perf-value">{snap.textures}</span>
        </div>
      </div>
      <div className="perf-toggle-grid">
        <ToggleChip k="weatherParticles" label="weather" toggles={toggles} setTog={setTog} />
        <ToggleChip k="dustClouds" label="dust" toggles={toggles} setTog={setTog} />
        <ToggleChip k="finishLineBurst" label="finish" toggles={toggles} setTog={setTog} />
        <ToggleChip k="screenShake" label="shake" toggles={toggles} setTog={setTog} />
        <ToggleChip k="minimapWind" label="windmap" toggles={toggles} setTog={setTog} />
      </div>
      <div className="dbg-hint">CPU {snap.cpuMs.toFixed(1)} ms · render {snap.renderMs.toFixed(1)} ms{snap.gpuMs != null ? ` · GPU ${snap.gpuMs.toFixed(1)} ms` : ""}</div>
      <TraceLog revision={traceRev} />
      <div className="dbg-hint">
        turn things off to find spikes · {PERF_FRAME_HISTORY}-frame window
      </div>
    </div>
  );
}

// Live event log: most recent traced blocks + browser longtask entries,
// newest first. Each row shows label, duration, and how long ago it fired.
// Colour-coded by duration so spike events jump out.
function TraceLog({ revision: _rev }: { revision: number }) {
  const events = getTraceEvents();
  if (events.length === 0) {
    return (
      <div className="perf-trace">
        <div className="perf-trace-title">EVENTS</div>
        <div className="perf-trace-empty">
          no spikes recorded yet · move around to fill
        </div>
      </div>
    );
  }
  // Newest first, capped to ~12 rows.
  const rows = events.slice(-12).reverse();
  const now = performance.now();
  return (
    <div className="perf-trace">
      <div className="perf-trace-title">EVENTS</div>
      <ul className="perf-trace-list">
        {rows.map((e, i) => {
          const ageS = (now - e.time) / 1000;
          const color =
            e.duration >= 50
              ? "#e74c3c"
              : e.duration >= 20
              ? "#f1c40f"
              : "#7ac57a";
          return (
            <li key={`${e.time}-${i}`} className="perf-trace-row">
              <span className="perf-trace-label">{e.label}</span>
              <span className="perf-trace-dur" style={{ color }}>
                {e.duration.toFixed(0)}ms
              </span>
              <span className="perf-trace-age">{ageS.toFixed(1)}s ago</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ToggleChip({
  k,
  label,
  toggles,
  setTog,
}: {
  k: EffectToggle;
  label: string;
  toggles: Record<EffectToggle, boolean>;
  setTog: (k: EffectToggle, v: boolean) => void;
}) {
  const on = toggles[k];
  return (
    <button
      className={"perf-chip" + (on ? " active" : "")}
      onClick={() => setTog(k, !on)}
      title={k}
    >
      {label}
    </button>
  );
}

function drawSparkline(canvas: HTMLCanvasElement | null) {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  // Background
  ctx.fillStyle = "rgba(8, 11, 16, 0.55)";
  ctx.fillRect(0, 0, w, h);

  // 16.7 ms (60 fps) reference line
  const yFor = (ms: number) =>
    h - Math.min(h, (ms / 50) * h); // 50ms full-scale → very visible spikes
  ctx.strokeStyle = "rgba(122, 197, 122, 0.30)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, yFor(16.7));
  ctx.lineTo(w, yFor(16.7));
  ctx.stroke();
  // 33 ms (30 fps) reference line
  ctx.strokeStyle = "rgba(231, 76, 60, 0.30)";
  ctx.beginPath();
  ctx.moveTo(0, yFor(33.3));
  ctx.lineTo(w, yFor(33.3));
  ctx.stroke();

  const n = perfRef.filled;
  if (n < 2) return;
  // Walk the ring in chronological order. head points to where we'd write
  // NEXT, so the oldest sample sits one slot later (with wrap).
  const oldestIdx = perfRef.filled < perfRef.frames.length
    ? 0
    : perfRef.head;
  for (let i = 0; i < n - 1; i++) {
    const idxA = (oldestIdx + i) % perfRef.frames.length;
    const idxB = (oldestIdx + i + 1) % perfRef.frames.length;
    const x1 = (i / (n - 1)) * w;
    const x2 = ((i + 1) / (n - 1)) * w;
    const msA = perfRef.frames[idxA];
    const msB = perfRef.frames[idxB];
    const colorMs = Math.max(msA, msB);
    ctx.strokeStyle =
      colorMs < MS_GOOD
        ? "#7ac57a"
        : colorMs < MS_WARN
        ? "#f1c40f"
        : "#e74c3c";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x1, yFor(msA));
    ctx.lineTo(x2, yFor(msB));
    ctx.stroke();
  }
}

function formatCount(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "k";
  return String(n);
}
