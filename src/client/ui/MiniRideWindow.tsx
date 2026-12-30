// Mini view: the ride's numbers over the road ahead, in a small always-on-top window (Chrome's
// Document Picture-in-Picture), for riding while watching something in another tab or app. It shows
// for when the rider is away from the ride's tab: Chrome opens it by itself on leaving (automatic
// picture-in-picture, where Chrome allows it for the site), or the rider opens it first with M (or
// Menu → Display: a browser opens one only for a gesture); coming back to the ride closes it. Keys
// pressed in it reach the ride, so riding on the keyboard works with the mini view in front.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { speed as toSpeed, speedUnit, useUnits } from "../units";
import { useGame } from "../store";
import { useHud } from "../hudPrefs";
import { useLoading, selectReady } from "../loadingStore";
import { useSensors, selectedTelemetry } from "../ble/state";
import { formatRideTime } from "./RideSave";
import { drawProfile, elevationTable, gradeColor, type ProfileScale } from "./profileGraph";

interface DocumentPictureInPicture { requestWindow(options: { width: number; height: number }): Promise<Window>; window: Window | null }
const pip = (): DocumentPictureInPicture | undefined => (globalThis as { documentPictureInPicture?: DocumentPictureInPicture }).documentPictureInPicture;
/** Whether this browser has a mini view (desktop Chrome and Edge). */
export const miniViewAvailable = () => !!pip();
/** The mini view is open now. */
export const miniViewOpen = () => !!pip()?.window;

const CSS = `
*{box-sizing:border-box}
html,body{margin:0;height:100%;overflow:hidden;background:#0b0f14;color:#e6edf3;font:13px/1.2 Inter,system-ui,sans-serif}
body{display:grid;grid-template-rows:auto minmax(0,1fr)}
.nums{display:grid;grid-template-rows:auto auto;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);column-gap:10px;row-gap:5px;padding:10px 14px 4px;align-items:baseline}
.nums>div{display:contents}
.l{font:800 9px/1 "JetBrains Mono",ui-monospace,monospace;letter-spacing:1.6px;text-transform:uppercase;color:rgba(230,237,243,.5);white-space:nowrap}
.n{white-space:nowrap}
.v{font:700 clamp(17px,6.2vw,30px)/1 "JetBrains Mono",ui-monospace,monospace;font-variant-numeric:tabular-nums}
.power .v{font-size:clamp(22px,8.4vw,42px);color:#f0c93a}
.u{font-size:11px;color:rgba(230,237,243,.5);margin-left:3px}
.profile{display:block;width:100%;height:100%}
@media (max-width:400px){.u{display:none}}
.paused{position:fixed;top:10px;right:12px;font:800 10px/1 "JetBrains Mono",monospace;letter-spacing:1.6px;color:#f0c93a;text-transform:uppercase}
`;

/** The mounted ride's opener, for the Display button. */
let openByHand: (() => void) | null = null;
/** Opens the mini view now (a click's gesture lets the browser open it). */
export function openMiniView() { openByHand?.(); }

export function MiniRideAuto() {
  const enabled = useHud(s => s.mini), ready = useLoading(selectReady);
  const [win, setWin] = useState<Window | null>(null);
  const opening = useRef(false);
  const open = useCallback((byItself: boolean) => {
    const api = pip();
    if (!api || opening.current || api.window) return;
    opening.current = true;
    api.requestWindow({ width: 440, height: 210 }).then(w => {
      // The page's fonts (the mini view is a document of its own), then its look.
      for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][href*="fonts.googleapis"]')) w.document.head.append(link.cloneNode());
      const style = w.document.createElement("style");
      style.textContent = CSS;
      w.document.head.append(style);
      w.document.title = "openpack";
      w.addEventListener("pagehide", () => setWin(null));
      // W, the arrows, Space…: the ride listens on this window, so pass them on.
      for (const type of ["keydown", "keyup"] as const) w.addEventListener(type, e => window.dispatchEvent(new KeyboardEvent(type, { key: e.key, code: e.code, repeat: e.repeat, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey })));
      w.addEventListener("blur", () => window.dispatchEvent(new Event("blur")));
      setWin(w);
      // Opened from the menu, the ride keeps the keyboard.
      if (!byItself) window.focus();
    }, () => { /* refused: no gesture, or not allowed */ }).finally(() => { opening.current = false; });
  }, []);
  // Leaving the ride's tab: Chrome opens it by itself where it allows automatic picture-in-picture.
  useEffect(() => {
    if (!enabled || !ready || !pip() || !("mediaSession" in navigator)) return;
    const action = "enterpictureinpicture" as MediaSessionAction;
    try { navigator.mediaSession.setActionHandler(action, () => open(true)); } catch { return; }
    return () => { try { navigator.mediaSession.setActionHandler(action, null); } catch { /* gone with the page */ } };
  }, [enabled, ready, open]);
  // Back on the ride's tab, it closes: the ride is in front again.
  useEffect(() => {
    if (!win) return;
    const back = () => { if (document.visibilityState === "visible") win.close(); };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [win]);
  useEffect(() => { if (!enabled || !ready) return; openByHand = () => open(false); return () => { openByHand = null; }; }, [enabled, ready, open]);
  // Turned off in Display: it closes now.
  useEffect(() => { if (!enabled) win?.close(); }, [enabled, win]);
  // Leaving the ride closes it.
  useEffect(() => () => { win?.close(); }, [win]);
  return win ? createPortal(<MiniRide win={win} />, win.document.body) : null;
}

/** The numbers in a row, the road under them as one grade-coloured profile filling the window. */
function MiniRide({ win }: { win: Window }) {
  const units = useUnits(s => s.units);
  const power = useGame(s => s.myPower), speed = useGame(s => s.myV), grade = useGame(s => s.myGrade);
  const time = useGame(s => s.rideTime), paused = useGame(s => s.paused);
  useSensors(s => s.readings);
  const hr = selectedTelemetry().heartRate;
  const canvas = useRef<HTMLCanvasElement>(null), scale = useRef<ProfileScale>(null);
  const table = useMemo(elevationTable, []);
  // On the mini view's own frames (they run while the ride's tab is hidden), ten times a second.
  useEffect(() => {
    const el = canvas.current, ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    let raf = 0, last = -Infinity;
    const loop = (now: number) => {
      raf = win.requestAnimationFrame(loop);
      if (now - last < 100) return;
      last = now;
      const dpr = win.devicePixelRatio || 1, w = Math.max(1, el.clientWidth), h = Math.max(1, el.clientHeight);
      if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) { el.width = Math.round(w * dpr); el.height = Math.round(h * dpr); }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      scale.current = drawProfile(ctx, w, h, table, useGame.getState().myS, units, scale.current, { kind: "gradient", bars: Math.max(40, Math.min(240, Math.round(w / 2))), padTop: 14, padBottom: 8, ticks: 9, smoothM: 150 });
    };
    raf = win.requestAnimationFrame(loop);
    return () => win.cancelAnimationFrame(raf);
  }, [win, table, units]);
  const pct = Math.round(grade * 1000) / 10 || 0;
  return <>
    <div className="nums">
      <div className="power"><div className="l">Power</div><span className="n"><span className="v">{Math.round(power)}</span><span className="u">W</span></span></div>
      <div><div className="l">Speed</div><span className="n"><span className="v">{toSpeed(speed, units).toFixed(1)}</span><span className="u">{speedUnit(units)}</span></span></div>
      <div><div className="l">Grade</div><span className="n"><span className="v" style={{ color: gradeColor(grade) }}>{pct >= 0 ? "+" : ""}{pct.toFixed(1)}</span><span className="u">%</span></span></div>
      {hr ? <div><div className="l">Heart</div><span className="n"><span className="v">{Math.round(hr)}</span><span className="u">bpm</span></span></div>
        : <div><div className="l">Time</div><span className="n"><span className="v">{formatRideTime(time)}</span></span></div>}
    </div>
    <canvas ref={canvas} className="profile" />
    {paused && <div className="paused">Paused</div>}
  </>;
}
