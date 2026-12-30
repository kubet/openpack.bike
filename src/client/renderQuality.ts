import { create } from "zustand";
/** "fast" is the Light setting (the saved name is kept); "simple" rides without 3D: a map and the numbers. */
export type RenderQuality="auto"|"sharp"|"fast"|"simple";
function savedQuality():RenderQuality {
  try{const saved=localStorage.getItem("op:renderQuality");if(saved==="sharp" || saved==="fast" || saved==="simple")return saved;}catch{}
  return "auto";
}
/** `lowBattery`: discharging under LOW_BATTERY (Chrome's Battery API; elsewhere never). */
export const useRenderQuality=create<{mode:RenderQuality;scale:number;lowBattery:boolean;setMode:(mode:RenderQuality)=>void}>(set=>({
  mode:savedQuality(),scale:1,lowBattery:false,
  setMode:mode=>{try{localStorage.setItem("op:renderQuality",mode);}catch{}set({mode});},
}));

/** Phones and tablets (touch-first, small screen). */
export const coarseDevice=typeof matchMedia!=="undefined"&&matchMedia("(pointer: coarse)").matches&&typeof screen!=="undefined"&&Math.min(screen.width,screen.height)<900;

/** WebGL drawn by the CPU (servers, some virtual machines): 3D there is a slide show. */
export const SOFTWARE_GPU=/swiftshader|llvmpipe|softpipe|basic render|software/i;
/** Whether the menus' 3D (the home backdrop, the profile's rider) is worth drawing: WebGL, on a GPU. */
export function canDraw3d():boolean { const d=deviceInfo(); return d.webgl!==false&&!SOFTWARE_GPU.test(d.renderer); }
/** `webgl`: whether this browser can draw 3D at all. */
export interface DeviceInfo { renderer: string; memoryGb?: number; cores?: number; coarse: boolean; webgl?: boolean }
/** GPUs that can't hold the full look at 60 fps: software renderers, older Intel HD/UHD
 *  integrated graphics, and the Mali, low Adreno and PowerVR parts in Chromebooks and tablets. */
const WEAK_GPU=/swiftshader|llvmpipe|softpipe|basic render|software|intel.*\b(u?hd) graphics|mali|powervr|adreno\D*([1-5]\d\d|6[0-2]\d)\b/i;
/** Why Auto picks Light on this device, or null when it can take the full look. */
export function weakReason(d: DeviceInfo): string | null {
  if (d.coarse) return "a phone or tablet";
  if (d.renderer && WEAK_GPU.test(d.renderer)) return gpuName(d.renderer);
  if (d.memoryGb !== undefined && d.memoryGb <= 4) return `${d.memoryGb} GB of memory`;
  if (d.cores !== undefined && d.cores <= 2) return `${d.cores} processor cores`;
  return null;
}
/** "ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)" → "Intel UHD Graphics 620". */
export function gpuName(renderer: string): string {
  const inner = /^ANGLE \((?:[^,]*,\s*)?(.+?)(?:,\s*[^,]*)?\)$/.exec(renderer)?.[1] ?? renderer;
  return inner.replace(/\((R|TM)\)/gi, "").replace(/\s+(Direct3D|vs_|OpenGL|Metal).*$/i, "").replace(/\s+/g, " ").trim();
}

let device: DeviceInfo | null = null;
/** This device, read once: the GPU from a throwaway WebGL context (released at once). */
export function deviceInfo(): DeviceInfo {
  if (device) return device;
  let renderer = "", webgl = false;
  try {
    const gl = document.createElement("canvas").getContext("webgl");
    if (gl) {
      webgl = true;
      const ext = gl.getExtension("WEBGL_debug_renderer_info");
      renderer = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? "");
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  } catch {}
  const nav = typeof navigator !== "undefined" ? navigator as Navigator & { deviceMemory?: number } : undefined;
  return device = { renderer, memoryGb: nav?.deviceMemory, cores: nav?.hardwareConcurrency, coarse: coarseDevice, webgl };
}

/** No 3D: the Simple setting, or Auto where the browser can't draw 3D at all. */
export function isSimpleRide(mode: RenderQuality): boolean { return mode === "simple" || (mode === "auto" && deviceInfo().webgl === false); }
export function useSimpleRide(): boolean { return isSimpleRide(useRenderQuality(s => s.mode)); }

/** Lighter rendering: Light, or Auto on a weak device. Fewer terrain chunks, no shadow map. */
export function isLiteRendering(mode:RenderQuality):boolean { return mode==="fast"||(mode==="auto"&&weakReason(deviceInfo())!==null); }
export function useLiteRendering():boolean { return isLiteRendering(useRenderQuality(s=>s.mode)); }

/** Frames a second the ride is held to (null: the display's rate). Light holds 30, a steady 30
 *  instead of an uneven 40–50; Auto does on a weak device, and on a battery running low. */
export const CAPPED_FPS = 30, LOW_BATTERY = .25;
export function frameCap(mode: RenderQuality, weak: boolean, lowBattery: boolean): number | null {
  return mode === "fast" || (mode === "auto" && (weak || lowBattery)) ? CAPPED_FPS : null;
}
export function useFrameCap(): number | null {
  const mode = useRenderQuality(s => s.mode), lowBattery = useRenderQuality(s => s.lowBattery);
  return frameCap(mode, weakReason(deviceInfo()) !== null, lowBattery);
}
/** What the menu says Auto chose. */
export function autoSummary(lowBattery: boolean): string {
  const why = weakReason(deviceInfo());
  if (deviceInfo().webgl === false) return "This browser can't draw 3D, so Auto rides in Simple: the map and your numbers.";
  if (why) return `Auto picked Light (${CAPPED_FPS} fps, no shadows) for ${why}.`;
  if (lowBattery) return `Battery low: held to ${CAPPED_FPS} fps until you plug in.`;
  return "Auto keeps the full look and eases the resolution under load.";
}

type Battery = EventTarget & { charging: boolean; level: number };
if (typeof navigator !== "undefined" && "getBattery" in navigator) {
  (navigator as Navigator & { getBattery(): Promise<Battery> }).getBattery().then(b => {
    const update = () => useRenderQuality.setState({ lowBattery: !b.charging && b.level < LOW_BATTERY });
    update();
    b.addEventListener("chargingchange", update);
    b.addEventListener("levelchange", update);
  }).catch(() => {});
}

/** Sustained GPU-bound windows only; CPU/streaming stalls should not blur the scene. The step
 *  scales the pixel count toward a 15 ms frame, 0.125 to 0.25 of render scale at a time, so an
 *  overloaded GPU settles in two steps (a few seconds) instead of four slow ones. */
export function resolutionStep(current:number,frameMean:number,cpuMean:number):number {
  if(frameMean<18 || cpuMean>frameMean*.65 || current<=1)return current;
  const step=Math.min(.25,Math.max(.125,current-current*Math.sqrt(15/frameMean)));
  return Math.max(1,Math.round((current-step)*8)/8);
}

/** Auto's memory between windows: seconds calm so far, the calm it waits for before trying a
 *  step back up, and how long a step up is still on trial. */
export interface ResolutionState { calm: number; wait: number; trial: number }
/** A window is calm under CALM_MS (vsync with room to spare); a step up follows RESOLUTION_WAIT
 *  calm seconds, doubling up to RESOLUTION_WAIT_MAX each time one overloads within TRIAL s. */
const CALM_MS = 17.5, RESOLUTION_WAIT = 20, RESOLUTION_WAIT_MAX = 320, TRIAL = 6;
export function resolutionState(): ResolutionState { return { calm: 0, wait: RESOLUTION_WAIT, trial: 0 }; }
/**
 * Auto's decision after a window of frames `seconds` long, from its median frame and CPU times
 * (ms; a median so the odd streaming hitch moves nothing): the render scale to use. A sustained
 * GPU-bound window steps down (`resolutionStep`); calm long enough steps back up by an eighth,
 * toward `maximum` (it only ever stepped down, so one busy moment blurred the rest of the ride).
 * A step up that overloads is undone and the next try waits twice as long: every change
 * reallocates the render targets, a visible stall.
 */
export function resolutionDecision(state: ResolutionState, current: number, maximum: number, frameMedian: number, cpuMedian: number, seconds: number): number {
  const down = resolutionStep(current, frameMedian, cpuMedian);
  if (down < current) {
    if (state.trial > 0) state.wait = Math.min(RESOLUTION_WAIT_MAX, state.wait * 2);
    state.trial = 0; state.calm = 0;
    return down;
  }
  if (state.trial > 0 && (state.trial -= seconds) <= 0) state.wait = RESOLUTION_WAIT;
  state.calm = frameMedian < CALM_MS ? state.calm + seconds : 0;
  if (current >= maximum || state.calm < state.wait) return current;
  state.calm = 0; state.trial = TRIAL;
  return Math.min(maximum, Math.round((current + .125) * 8) / 8);
}
