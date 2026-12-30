// The road's elevation as the climb profiles draw it: sampled once from the ridden curve, then drawn
// grade by grade, as bars (the HUD's profile) or as one grade-coloured gradient (the mini view's).
//
// • Short routes show the whole route; long ones (over WINDOW_FROM) show the road just behind the
//   rider and the next few kilometres, scrolling as they ride.
// • Colour is the grade over each stretch (downhill blue, flat green, then yellow → orange → red as
//   the climb steepens), so a long route shows its climbs rather than point-to-point noise.
import * as THREE from "three";
import { M_PER_MI, type Units } from "../units";
import { getTrack } from "../mapClient";

/** Routes longer than this get the scrolling window: this far behind and ahead (m). */
export const WINDOW_FROM = 8000, WINDOW_BEHIND = 800, WINDOW_AHEAD = 4200;
/** Elevation table spacing (m). */
const STEP = 20;

export function gradeColor(g: number): string {
  const pct = g * 100;
  if (pct < -3) return "#3b8aff";    // descending fast
  if (pct < 1)  return "#4dd06b";    // flat-ish
  if (pct < 4)  return "#9bd34a";    // mild climb
  if (pct < 7)  return "#f0c93a";    // moderate climb
  if (pct < 10) return "#f08a3a";    // hard climb
  return "#ff5a4a";                  // brutal
}

export interface ElevationTable { heights: Float32Array; step: number; length: number; closed: boolean; windowed: boolean }
/** Elevation every STEP metres along the road. */
export function elevationTable(): ElevationTable {
  const track = getTrack(), n = Math.max(8, Math.min(20000, Math.ceil(track.length / STEP)));
  const heights = new Float32Array(n + 1), p = new THREE.Vector3();
  for (let i = 0; i <= n; i++) { track.curve.getPointAt(Math.min(1, i / n), p); heights[i] = p.y; }
  return { heights, step: track.length / n, length: track.length, closed: track.closed, windowed: track.length > WINDOW_FROM };
}

/** The vertical scale, eased between draws while the window scrolls. */
export type ProfileScale = { lo: number; span: number } | null;
/** `smoothM`: the colour's grade is over this much road around each point (0: each bar's own). */
/** `ticks`: the size of the kilometre (or mile) numbers (px); 0 draws the marks alone. */
export interface ProfileStyle { kind: "bars" | "gradient"; bars: number; padTop: number; padBottom: number; ticks: number; smoothM?: number }

/** Draws the profile at the rider's station into a w × h (CSS px) context; returns the new scale. */
export function drawProfile(ctx: CanvasRenderingContext2D, w: number, h: number, table: ElevationTable, myS: number, units: Units, scale: ProfileScale, style: ProfileStyle): ProfileScale {
  const { heights, step, length, closed, windowed } = table, { bars, padTop, padBottom } = style;
  const heightAt = (s: number) => {
    const t = closed ? ((s % length) + length) % length : Math.max(0, Math.min(length, s));
    const f = t / step, i = Math.min(heights.length - 2, Math.floor(f));
    return heights[i] + (heights[i + 1] - heights[i]) * (f - i);
  };
  // The stretch of road on screen.
  let from = 0, to = length;
  if (windowed) {
    from = myS - WINDOW_BEHIND; to = myS + WINDOW_AHEAD;
    if (!closed) { if (from < 0) { to -= from; from = 0; } if (to > length) { from -= to - length; to = length; } }
  }
  const barLength = (to - from) / bars, tops: number[] = [], grades: number[] = [];
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i <= bars; i++) { const y = heightAt(from + i * barLength); tops.push(y); lo = Math.min(lo, y); hi = Math.max(hi, y); }
  // A gradient blends neighbours, so a bar's own grade (its road's bumps) would stripe it: its
  // colour takes the grade over smoothM of road around it instead.
  const k = Math.max(0, Math.round((style.smoothM ?? 0) / 2 / barLength));
  for (let i = 0; i < bars; i++) {
    const a = Math.max(0, i - k), b = Math.min(bars, i + 1 + k);
    grades.push((tops[b] - tops[a]) / ((b - a) * barLength));
  }
  // A flat stretch stays flat on screen (at least 30 m of range), and the scale eases toward the
  // visible range instead of jumping as the window scrolls.
  const target = { lo: lo - Math.max(0, 30 - (hi - lo)) / 2, span: Math.max(30, hi - lo) };
  const current = scale ?? target;
  const next = windowed ? { lo: current.lo + (target.lo - current.lo) * .15, span: current.span + (target.span - current.span) * .15 } : target;
  const yOf = (y: number) => h - padBottom - Math.max(0, Math.min(1, (y - next.lo) / next.span)) * (h - padTop - padBottom);
  const station = closed ? ((myS % length) + length) % length : Math.max(0, Math.min(length, myS));
  const myX = windowed ? (myS - from) / (to - from) * w : station / length * w;

  ctx.clearRect(0, 0, w, h);
  const barW = w / bars;
  if (style.kind === "bars") {
    for (let i = 0; i < bars; i++) {
      const top = yOf((tops[i] + tops[i + 1]) / 2);
      ctx.fillStyle = gradeColor(grades[i]);
      ctx.fillRect(i * barW, top, barW + .6, h - top - padBottom);
    }
  } else {
    // One area, coloured along the road by its grade and fading toward the ground; the road
    // already ridden sits darker.
    const along = ctx.createLinearGradient(0, 0, w, 0);
    for (let i = 0; i < bars; i++) along.addColorStop((i + .5) / bars, gradeColor(grades[i]));
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let i = 0; i <= bars; i++) ctx.lineTo(i * barW, yOf(tops[i]));
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fillStyle = along;
    ctx.fill();
    ctx.globalCompositeOperation = "destination-in";
    const fade = ctx.createLinearGradient(0, padTop, 0, h);
    fade.addColorStop(0, "rgba(0,0,0,.95)");
    fade.addColorStop(1, "rgba(0,0,0,.18)");
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = "source-atop";
    ctx.fillStyle = "rgba(11,15,20,.5)";
    ctx.fillRect(0, 0, myX, h);
    ctx.globalCompositeOperation = "source-over";
  }
  ctx.strokeStyle = style.kind === "bars" ? "rgba(255,255,255,0.6)" : "rgba(255,255,255,0.8)";
  ctx.lineWidth = 1.5;
  ctx.lineJoin = style.kind === "bars" ? "miter" : "round";
  ctx.beginPath();
  for (let i = 0; i <= bars; i++) { const x = i * barW, y = yOf(tops[i]); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }
  ctx.stroke();

  // Kilometre (or mile) ticks on the scrolling window, measured from the rider.
  if (windowed) {
    ctx.fillStyle = "rgba(255,255,255,0.35)";
    ctx.font = `600 ${style.ticks}px 'JetBrains Mono', monospace`;
    ctx.textAlign = "center";
    const unit = units === "imperial" ? M_PER_MI : 1000;
    for (let n = 1; n * unit < to - myS; n++) {
      const x = (myS + n * unit - from) / (to - from) * w;
      ctx.fillRect(Math.round(x), h - padBottom - 5, 1, 5);
      if (style.ticks) ctx.fillText(`${n}`, x, padTop + style.ticks / 2);
    }
  }

  // The rider.
  ctx.fillStyle = style.kind === "bars" ? "#fff" : "rgba(255,255,255,.55)";
  ctx.fillRect(myX - 1, 0, style.kind === "bars" ? 2 : 1, h);
  // The dot stays whole at the route's ends.
  const r = style.kind === "bars" ? 4 : 5;
  ctx.beginPath();
  ctx.arc(Math.max(r + 1, Math.min(w - r - 1, myX)), Math.min(h - r - 1, yOf(heightAt(myS))), r, 0, Math.PI * 2);
  ctx.fillStyle = "#f0c93a";
  ctx.fill();
  ctx.strokeStyle = "#1a1a1a";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  return next;
}
