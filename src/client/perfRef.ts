// Per-frame perf telemetry. Written by <DebugPerfStats> inside the R3F
// canvas (which has access to the three.js renderer); read by the DOM-side
// <DebugPerf> overlay on a slow timer to avoid React re-renders at 60 Hz.

const FRAME_HISTORY = 180; // ~3 s @ 60 fps — enough to spot recurring spikes.

export const perfRef = {
  // Ring buffer of recent frame durations in ms.
  frames: new Float32Array(FRAME_HISTORY),
  head: 0,
  filled: 0,

  // Latest renderer.info snapshot.
  drawCalls: 0,
  triangles: 0,
  lines: 0,
  points: 0,
  geometries: 0,
  textures: 0,
  programs: 0,
  cpuFrameMs: 0,
  renderCpuMs: 0,
  gpuMs: null as number | null,

  // Latest frame ms (instant).
  lastMs: 16.7,
};

export const PERF_FRAME_HISTORY = FRAME_HISTORY;

export function pushFrameMs(ms: number) {
  perfRef.frames[perfRef.head] = ms;
  perfRef.head = (perfRef.head + 1) % FRAME_HISTORY;
  if (perfRef.filled < FRAME_HISTORY) perfRef.filled++;
  perfRef.lastMs = ms;
}

/**
 * Snapshot stats derived from the ring buffer. Called by the DOM overlay on
 * a 10 Hz timer, so we do the math here instead of in every render path.
 */
export interface PerfSnapshot {
  fps: number;
  avgMs: number;
  p95Ms: number;
  maxMs: number;
  draws: number;
  tris: number;
  geoms: number;
  textures: number;
  programs: number;
  cpuMs: number;
  renderMs: number;
  gpuMs: number | null;
}

export function readPerfSnapshot(): PerfSnapshot {
  const n = perfRef.filled;
  if (n === 0) {
    return {
      fps: 0,
      avgMs: 0,
      p95Ms: 0,
      maxMs: 0,
      draws: perfRef.drawCalls,
      tris: perfRef.triangles,
      geoms: perfRef.geometries,
      textures: perfRef.textures,
      programs: perfRef.programs,
      cpuMs: perfRef.cpuFrameMs,
      renderMs: perfRef.renderCpuMs,
      gpuMs: perfRef.gpuMs,
    };
  }
  // Walk the filled portion of the ring once for sum + max, then copy into
  // a small typed array and partial-sort to find the p95. Cheap at n≤180.
  let sum = 0;
  let max = 0;
  const sorted = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = perfRef.frames[i];
    sorted[i] = v;
    sum += v;
    if (v > max) max = v;
  }
  // Inline insertion sort — n is small enough that Array.sort overhead is real.
  for (let i = 1; i < n; i++) {
    const v = sorted[i];
    let j = i - 1;
    while (j >= 0 && sorted[j] > v) {
      sorted[j + 1] = sorted[j];
      j--;
    }
    sorted[j + 1] = v;
  }
  const p95 = sorted[Math.min(n - 1, Math.floor(n * 0.95))];
  const avgMs = sum / n;
  const fps = avgMs > 0 ? 1000 / avgMs : 0;
  return {
    fps,
    avgMs,
    p95Ms: p95,
    maxMs: max,
    draws: perfRef.drawCalls,
    tris: perfRef.triangles,
    geoms: perfRef.geometries,
    textures: perfRef.textures,
    programs: perfRef.programs,
    cpuMs: perfRef.cpuFrameMs,
    renderMs: perfRef.renderCpuMs,
    gpuMs: perfRef.gpuMs,
  };
}
