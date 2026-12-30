// What the ride pages' charts share (RideDetail, RideAnalysis, FitnessPanel): a box's width as it
// changes, and a canvas sized for the screen's pixels.
import { useEffect, useState } from "react";

export const ACCENT = "#f0c93a", MUTED = "rgba(139,148,158,.9)", GRID = "rgba(255,255,255,.07)";

export function useWidth(ref: React.RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const observer = new ResizeObserver(() => setWidth(Math.round(el.clientWidth)));
    observer.observe(el); setWidth(Math.round(el.clientWidth));
    return () => observer.disconnect();
  }, [ref]);
  return width;
}
export function sized(canvas: HTMLCanvasElement, w: number, h: number) {
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const ctx = canvas.getContext("2d")!; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
  return ctx;
}
