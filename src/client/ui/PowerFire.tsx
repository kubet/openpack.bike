// The watts catch fire when the rider goes hard: past ~112% of their threshold the number warms and
// grows, and flames rise behind it, growing with the effort (full at twice threshold, the keyboard
// attack) and with how long it is held, the way a big hand's score burns in Balatro. The number pops
// at each new high of the effort, is half as big again at full fire, and shakes there. Flat layered
// flames (red, orange, yellow, white-hot) on a small canvas, drawn only while there is heat; with
// reduced motion only the number's colour and size.
import { useEffect, useRef, type ReactNode } from "react";
import { liveRef, useGame } from "../store";
import { KEYBOARD_THRESHOLD_W } from "@shared/bikes";
import { fireHeat } from "./powerHeat";

/** Seconds for the heat to rise and to die down; seconds of effort for the fire to reach its height. */
const RISE_S = .35, FALL_S = 1.2, OUT_S = .25, BUILD_S = 6;
const LAYERS = [
  { color: "#b4231b", height: 1, width: 1 },
  { color: "#ec5a24", height: .76, width: .9 },
  { color: "#ffa733", height: .52, width: .8 },
  { color: "#fff1c2", height: .3, width: .66, from: .55 },
];
const TONGUES = 5;
/** Heat below this warms and grows the number only; flames from here. */
const FIRE_FROM = .22;

export function PowerFire({ children }: { children: ReactNode }) {
  const box = useRef<HTMLSpanElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const wrap = box.current, cv = canvas.current, ctx = cv?.getContext("2d");
    if (!wrap || !cv || !ctx) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    let heat = 0, held = 0, peak = 0, pop = 0, frame = 0, last = 0, tier = "";
    const embers: { x: number; y: number; vx: number; vy: number; life: number; age: number }[] = [];
    const threshold = () => liveRef.inputSource === "keyboard" ? KEYBOARD_THRESHOLD_W : useGame.getState().myFtp;
    const step = (now: number) => {
      const dt = Math.min(.1, last ? (now - last) / 1000 : 0); last = now;
      const target = fireHeat(liveRef.myPower, threshold());
      // Easing off it dies down; stopping (or coasting) puts it out at once: no fire on an idle 0 W.
      const fall = liveRef.myPower < threshold() * .6 ? OUT_S : FALL_S;
      heat += (target - heat) * Math.min(1, dt / (target > heat ? RISE_S : fall));
      held = target > 0 ? Math.min(BUILD_S, held + dt) : Math.max(0, held - dt * 2);
      // A new high in this effort pops the number.
      if (target > 0 && liveRef.myPower > peak * 1.06) { peak = liveRef.myPower; pop = 1; }
      if (target === 0 && heat < .02) peak = 0;
      pop = Math.max(0, pop - dt / .22);
      const next = heat < .1 ? "" : heat < .45 ? "warm" : heat < .8 ? "hot" : "blaze";
      if (next !== tier) { tier = next; if (tier) wrap.dataset.heat = tier; else delete wrap.dataset.heat; }
      // The number grows with the effort (half as big again at full fire), pops at each new high
      // and shakes at the top; the fire behind it grows with it.
      const shake = !still.matches && heat > .8 ? (heat - .8) * 7 : 0, grow = 1 + .5 * Math.pow(heat, .8) + .14 * pop * pop;
      wrap.style.transform = grow > 1.002 || shake > 0 ? `translate(${((Math.random() - .5) * shake).toFixed(1)}px,${((Math.random() - .5) * shake).toFixed(1)}px) scale(${grow.toFixed(3)})` : "";
      draw(now / 1000, dt);
      if (heat > .005 || embers.length || pop > 0) frame = requestAnimationFrame(step);
      else { frame = 0; last = 0; ctx.clearRect(0, 0, cv.width, cv.height); }
    };
    const draw = (t: number, dt: number) => {
      // Drawn finer than the screen: the fire is scaled up with the number.
      const dpr = Math.min(3, (devicePixelRatio || 1) * 1.5), w = cv.clientWidth, h = cv.clientHeight;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      // No embers' line under the number at a mild effort: the fire shows once it is a fire.
      if (still.matches || heat < FIRE_FROM) return;
      const base = h - 7, x0 = 10, x1 = w - 10, span = x1 - x0, tall = (h - 12) * heat * (.72 + .28 * held / BUILD_S);
      for (const layer of LAYERS) {
        if (layer.from !== undefined && heat < layer.from) continue;
        ctx.fillStyle = layer.color;
        ctx.beginPath();
        // Tongues across the number, the middle ones tallest, each leaning and flickering on its own beat.
        for (let i = 0; i < TONGUES; i++) {
          const u = (i + .5) / TONGUES, middle = 1 - Math.abs(u - .5) * 1.2;
          const flicker = .62 + .38 * (.5 + .5 * Math.sin(t * (7.1 + i * 1.9) + i * 4.7)) * (.7 + .3 * Math.sin(t * 12.3 + i * 2.3));
          const height = tall * layer.height * middle * flicker, half = span / TONGUES * .95 * layer.width;
          const cx = x0 + u * span + Math.sin(t * 1.6 + i * 2.1) * 2, lean = Math.sin(t * 3.1 + i * 1.3) * height * .22;
          if (height < 1) continue;
          ctx.moveTo(cx - half, base);
          ctx.bezierCurveTo(cx - half * 1.05, base - height * .45, cx + lean - half * .35, base - height * .7, cx + lean, base - height);
          ctx.bezierCurveTo(cx + lean + half * .35, base - height * .7, cx + half * 1.05, base - height * .45, cx + half, base);
          ctx.closePath();
        }
        // A body under the tongues, so the fire is one fire.
        const body = tall * layer.height * .26;
        ctx.moveTo(x0 + span * .06, base);
        ctx.quadraticCurveTo(x0 + span * .5, base - body * 2, x1 - span * .06, base);
        ctx.closePath();
        ctx.fill();
      }
      // Embers: sparks off the top of the fire, more of them the hotter it is.
      if (heat > .3 && Math.random() < heat * dt * 22) embers.push({ x: x0 + Math.random() * span, y: base - tall * (.3 + .4 * Math.random()), vx: (Math.random() - .5) * 14, vy: -(26 + Math.random() * 30), life: .5 + Math.random() * .5, age: 0 });
      for (let i = embers.length - 1; i >= 0; i--) {
        const e = embers[i]; e.age += dt; e.x += e.vx * dt; e.y += e.vy * dt;
        if (e.age >= e.life || e.y < 0) { embers.splice(i, 1); continue; }
        ctx.fillStyle = e.age / e.life < .5 ? "#ffd166" : "#e2522b";
        ctx.fillRect(Math.round(e.x), Math.round(e.y), 2, 2);
      }
    };
    // Cheap until there is heat: a look four times a second, the frames only while it burns.
    const poll = setInterval(() => { if (!frame && fireHeat(liveRef.myPower, threshold()) > 0) { last = 0; frame = requestAnimationFrame(step); } }, 250);
    return () => { clearInterval(poll); if (frame) cancelAnimationFrame(frame); };
  }, []);
  return <span ref={box} className="ride-power"><canvas ref={canvas} className="ride-power-fire" aria-hidden="true" />{children}</span>;
}
