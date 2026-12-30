// The menus' music (menuLoop.ts): on the home page, All routes and the profile, never in a ride.
// On or off is the rider's choice (the speaker in the top rail), remembered. Browsers let sound
// start only after a click or a key, so it starts with the first one; it pauses while the tab is
// hidden and picks up where it stopped.
import { create } from "zustand";
import { renderMenuLoop } from "./menuLoop";

const KEY = "op:music", VOLUME = .55;

function stored(): boolean { try { return localStorage.getItem(KEY) !== "off"; } catch { return true; } }

export const useMusic = create<{ on: boolean; toggle: () => void }>(set => ({
  on: stored(),
  toggle: () => set(s => { const on = !s.on; try { localStorage.setItem(KEY, on ? "on" : "off"); } catch { /* this visit only */ } queueMicrotask(apply); return { on }; }),
}));

let menuPage = false, gestured = false;
let ctx: AudioContext | null = null, gain: GainNode | null = null, source: AudioBufferSourceNode | null = null;
let loop: Promise<AudioBuffer> | null = null;

/** Whether the page shown is a menu (the router tells). */
export function setMenuPage(active: boolean) {
  menuPage = active;
  // Rendered ahead, while the menu is up, so the first click has it ready.
  if (active && !loop && useMusic.getState().on && typeof OfflineAudioContext !== "undefined") loop = renderMenuLoop().catch(() => { loop = null; return Promise.reject(); });
  apply();
}

function wanted() { return menuPage && useMusic.getState().on && document.visibilityState === "visible"; }

async function apply() {
  if (!wanted()) {
    // Whatever its state: a stop while the device is still starting (the visit's first click is the
    // speaker, or its first tap starts a ride) is a stop too.
    if (ctx && gain && ctx.state !== "closed") {
      const now = ctx.currentTime;
      gain.gain.cancelScheduledValues(now); gain.gain.setValueAtTime(gain.gain.value, now); gain.gain.linearRampToValueAtTime(0, now + .4);
      const c = ctx;
      setTimeout(() => { if (!wanted() && c.state !== "closed") c.suspend().catch(() => {}); }, 450);
    }
    return;
  }
  if (!gestured) return;
  try {
    ctx ??= new AudioContext();
    if (!gain) { gain = ctx.createGain(); gain.gain.value = 0; gain.connect(ctx.destination); }
    loop ??= renderMenuLoop();
    const buffer = await loop;
    if (!wanted() || !ctx || !gain) return;
    if (!source) { source = ctx.createBufferSource(); source.buffer = buffer; source.loop = true; source.connect(gain); source.start(); }
    if (ctx.state !== "running") await ctx.resume();
    // Turned off, or left for a ride, while the device woke: faded out, not in.
    if (!wanted()) return apply();
    const now = ctx.currentTime;
    gain.gain.cancelScheduledValues(now); gain.gain.setValueAtTime(gain.gain.value, now); gain.gain.linearRampToValueAtTime(VOLUME, now + 1.6);
  } catch { /* no audio here: the menus stay silent */ }
}

if (typeof window !== "undefined") {
  // Sound may start inside a key or click, and on iPhone and iPad only as a touch ends (a touch's
  // start doesn't count there: the context made then stayed silent for good). Each such gesture
  // starts or wakes the music until it plays.
  const GESTURES = ["pointerdown", "pointerup", "touchend", "keydown"];
  const first = (event: Event) => {
    if (event.type === "pointerdown" && (event as PointerEvent).pointerType !== "mouse") return;
    gestured = true;
    if (ctx?.state === "suspended") ctx.resume().catch(() => {});
    if (ctx?.state === "running") for (const type of GESTURES) removeEventListener(type, first, true);
    apply();
  };
  for (const type of GESTURES) addEventListener(type, first, true);
  document.addEventListener("visibilitychange", () => apply());
}
