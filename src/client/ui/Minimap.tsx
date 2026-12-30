// Minimap v2: lap progress, segment arcs, rider direction, gradient coloring.
// Long routes open in a follow view (FOLLOW_SPAN around the rider); a click toggles
// between it and the whole route.

import { useEffect, useMemo, useRef, useState } from "react";
import { fmtDistance, useUnits } from "../units";
import { getTrack, getLakes, getMap, getRouteWorld } from "../mapClient";
import { AreaKind, RoadKind, type RouteWorld } from "@shared/routeWorld";
import { useGame, liveRef } from "../store";
import { getWind } from "../scene/windState";
import { createMinimapWindState, drawMinimapWindField, drawTrackWindOverlay } from "./minimapWind";
import { isEffectEnabled } from "../effectToggles";
import { useHud } from "../hudPrefs";
import { jerseyKit } from "@shared/appearance";
import { Vector3 } from "three";

/** Scratch for a peer's place and heading on the minimap (drawn 30 times a second). */
const PEER_POS = new Vector3(), PEER_TAN = new Vector3();

/** The HUD's map size (CSS px); the mini view and the simple mode draw it larger. */
const HUD_MAP_SIZE = 200;
const PADDING = 10;
/** Road width and rider markers at the HUD's size; a larger map scales them (up to 2.2×). */
const ROAD_BASE_PX = 2.5;
const SELF_BASE_R = 5;
const PEER_BASE_R = 3.5;
interface MapProjection {
  scale: number;
  offsetX: number;
  offsetZ: number;
}

// Mapped surroundings stay quiet under the route: towns, woods and water for
// orientation, and only the roads that carry through the region.
const WORLD_FILLS: [string, AreaKind[]][] = [
  ["rgba(150, 156, 168, 0.13)", [AreaKind.Residential, AreaKind.Commercial, AreaKind.Industrial]],
  ["rgba(64, 112, 74, 0.34)", [AreaKind.Forest]],
];
const WORLD_WATER = "rgba(50, 130, 190, 0.5)";
/** Metres around the route where mapped surroundings show, and the width of their fade. */
const WORLD_REACH = 1300;
const WORLD_FADE = 300;
/** Metres across the follow view, and the route size from which it is offered. */
const FOLLOW_SPAN = 4000;
const FOLLOW_MIN_EXTENT = 8000;
const MODE_KEY = "op:minimapMode";
type MapMode = "follow" | "overview";
/** Grade smoothing: at least ±100 m, and wide enough that a colour run spans a few pixels. */
const gradeWindow = (scale: number) => Math.max(100, 4 / scale);

/** Grade at each point over ±`window` metres of road (loops wrap, open ends shorten). */
function smoothedGrades(points: readonly { x: number; y: number; z: number }[], closed: boolean, window: number): number[] {
  const n = points.length;
  if (n < 2) return points.map(() => 0);
  const stations = new Float64Array(n);
  for (let i = 1; i < n; i++) stations[i] = stations[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  const total = stations[n - 1] + (closed ? Math.hypot(points[0].x - points[n - 1].x, points[0].z - points[n - 1].z) : 0);
  const heightAt = (station: number) => {
    const s = closed ? ((station % total) + total) % total : Math.max(0, Math.min(stations[n - 1], station));
    let lo = 0, hi = n - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (stations[mid] <= s) lo = mid; else hi = mid - 1; }
    const next = lo + 1 < n ? lo + 1 : 0, span = (lo + 1 < n ? stations[lo + 1] : total) - stations[lo];
    return points[lo].y + (points[next].y - points[lo].y) * (span > 1e-9 ? (s - stations[lo]) / span : 0);
  };
  return Array.from(stations, s => {
    const a = closed ? s - window : Math.max(0, s - window), b = closed ? s + window : Math.min(stations[n - 1], s + window);
    return b - a > 1e-6 ? (heightAt(b) - heightAt(a)) / (b - a) : 0;
  });
}

/** `win`: the window it lives in (the mini view's picture-in-picture window runs on its own clock,
 *  as the ride's tab may be hidden); `size`: its side in CSS px. */
export function Minimap({ size = HUD_MAP_SIZE, win, className = "hud-minimap" }: { size?: number; win?: Window; className?: string } = {}) {
  const SIZE = size, host = win ?? window, grow = Math.min(2.2, Math.max(1, size / HUD_MAP_SIZE));
  const ROAD_PX = ROAD_BASE_PX * grow, SELF_R = SELF_BASE_R * grow, PEER_R = PEER_BASE_R * grow;
  const ref = useRef<HTMLCanvasElement>(null);
  const windStateRef = useRef<ReturnType<typeof createMinimapWindState> | null>(null);
  if (!windStateRef.current) windStateRef.current = createMinimapWindState(SIZE);
  const debugMode = useGame((s) => s.debugMode);
  const map = useMemo(() => getMap(), []);
  const followAvailable = useMemo(() => {
    const track = getTrack();
    const xs = track.points.map(p => p.x), zs = track.points.map(p => p.z);
    return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)) > FOLLOW_MIN_EXTENT;
  }, []);
  const [mode, setMode] = useState<MapMode>(() => {
    if (!followAvailable) return "overview";
    try { return localStorage.getItem(MODE_KEY) === "overview" ? "overview" : "follow"; } catch { return "follow"; }
  });
  const modeRef = useRef(mode);
  modeRef.current = mode;
  /** Screen projection of the last drawn frame, for pointer-to-world mapping. */
  const viewRef = useRef<MapProjection | null>(null);

  const projection = useMemo<MapProjection>(() => {
    const track = getTrack();
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of track.points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }
    const worldW = Math.max(maxX - minX, 1);
    const worldH = Math.max(maxZ - minZ, 1);
    const scale = (SIZE - PADDING * 2) / Math.max(worldW, worldH);
    const offsetX = PADDING + (SIZE - PADDING * 2 - worldW * scale) / 2 - minX * scale;
    const offsetZ = PADDING + (SIZE - PADDING * 2 - worldH * scale) / 2 - minZ * scale;
    return { scale, offsetX, offsetZ };
  }, [SIZE]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const ctx = context;
    const dpr = host.devicePixelRatio || 1;
    canvas.width = Math.round(SIZE * dpr);
    canvas.height = Math.round(SIZE * dpr);
    // CSS owns display size, including the compact mobile HUD. The fixed
    // drawing buffer keeps route rendering and pointer-to-world mapping stable.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const track = getTrack();
    // Drawing view in CSS pixels: the whole route, the follow layer while it is built, or
    // the follow window while riders are drawn.
    const overview = { ...projection, width: SIZE, height: SIZE };
    const view = { ...overview };
    const wx = (x: number) => x * view.scale + view.offsetX;
    const wz = (z: number) => z * view.scale + view.offsetZ;

    // Grade colour per point over a window of road: point-to-point grades flicker
    // between classes and read as confetti at minimap scale.
    const gradeColors = (scale: number) => smoothedGrades(track.points, track.closed, gradeWindow(scale)).map(grade =>
      grade > 0.03 ? "#e74c3c"      // steep climb
      : grade > 0.01 ? "#e67e22"    // climb
      : grade < -0.03 ? "#2ecc71"   // steep descent
      : grade < -0.01 ? "#27ae60"   // descent
      : "#f1c40f");                 // flat
    let gradColors = gradeColors(overview.scale);

    function makeLayer(width = SIZE, height = SIZE, scale = dpr) {
      const layer = document.createElement("canvas"); layer.width = Math.round(width * scale); layer.height = Math.round(height * scale);
      const context = layer.getContext("2d")!; context.setTransform(scale, 0, 0, scale, 0, 0);
      return { canvas: layer, context, scale };
    }

    function drawBackground(ctx: CanvasRenderingContext2D, layerScale = dpr) {
      if (!ctx) return;
      const scale = view.scale;
      ctx.clearRect(0, 0, view.width, view.height);
      
      // Dark base
      ctx.fillStyle = "rgba(20, 24, 30, 0.92)";
      ctx.fillRect(0, 0, view.width, view.height);
      const world = getRouteWorld();
      if (world) {
        // Mapped data covers a corridor of tiles; fade it out softly around the route
        // instead of showing the tile edges.
        const layer = makeLayer(view.width, view.height, layerScale), m = layer.context;
        drawWorld(m, world);
        m.globalCompositeOperation = "destination-in";
        m.filter = `blur(${Math.max(2, WORLD_FADE * scale)}px)`;
        m.lineCap = "round";
        m.lineJoin = "round";
        m.lineWidth = 2 * WORLD_REACH * scale;
        m.strokeStyle = "#000";
        m.beginPath();
        track.points.forEach((p, i) => i ? m.lineTo(wx(p.x), wz(p.z)) : m.moveTo(wx(p.x), wz(p.z)));
        if (track.closed) m.closePath();
        m.stroke();
        ctx.drawImage(layer.canvas, 0, 0, view.width, view.height);
      }
      
      // Water
      const lakes = getLakes();
      for (const lake of lakes) {
        const cx = wx(lake.x);
        const cy = wz(lake.z);
        const r = lake.radius * scale;
        ctx.beginPath();
        ctx.arc(cx, cy, r + 3, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(70, 150, 210, 0.2)";
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(50, 130, 190, 0.45)";
        ctx.fill();
        ctx.strokeStyle = "rgba(90, 180, 240, 0.5)";
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    function drawWorld(ctx: CanvasRenderingContext2D, world: RouteWorld) {
      const scale = view.scale;
      // One path per fill: tile-clipped pieces of a wood or town merge without seams,
      // and holes (wound opposite) stay open under the nonzero rule.
      const addRings = (rings: number[][]) => {
        for (const ring of rings) {
          if (ring.length < 6) continue;
          ctx.moveTo(wx(ring[0]), wz(ring[1]));
          for (let i = 2; i < ring.length; i += 2) ctx.lineTo(wx(ring[i]), wz(ring[i + 1]));
          ctx.closePath();
        }
      };
      for (const [fill, kinds] of WORLD_FILLS) {
        ctx.beginPath();
        for (const area of world.areas) if (kinds.includes(area.kind)) addRings(area.rings);
        ctx.fillStyle = fill;
        ctx.fill();
      }
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      const polyline = (pts: number[]) => {
        ctx.moveTo(wx(pts[0]), wz(pts[1]));
        for (let i = 2; i < pts.length; i += 2) ctx.lineTo(wx(pts[i]), wz(pts[i + 1]));
      };
      ctx.beginPath();
      for (const line of world.waterways) if (line.width >= 6) polyline(line.pts);
      ctx.strokeStyle = WORLD_WATER;
      ctx.lineWidth = Math.max(0.8, 9 * scale);
      ctx.stroke();
      ctx.beginPath();
      for (const water of world.water) addRings(water.rings);
      ctx.fillStyle = WORLD_WATER;
      ctx.fill();
      // Through roads only at whole-route scale, where street grids are noise; the follow
      // view adds town streets.
      const minorToo = scale > 0.04;
      for (const [maxKind, width, color] of [[RoadKind.Tertiary, 0.7, "rgba(200, 206, 214, 0.16)"], [RoadKind.Trunk, 1.1, "rgba(214, 206, 180, 0.26)"]] as const) {
        ctx.beginPath();
        for (const road of world.roads) {
          if (road.tunnel || road.kind > (minorToo && maxKind === RoadKind.Tertiary ? RoadKind.Minor : maxKind)) continue;
          if (maxKind === RoadKind.Tertiary && road.kind <= RoadKind.Trunk) continue;
          polyline(road.pts);
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.stroke();
      }
    }

    function drawTrack(ctx: CanvasRenderingContext2D) {
      if (!ctx) return;
      // Defensive: skip frame entirely if track isn't populated. Without
      // this we crash on undefined.x when control points are missing or
      // when segment startS/endS produce NaN indices.
      const N = track.points.length;
      if (N < 2) return;

      // Dark casing under the whole route, then one butt-capped stroke per run of equal
      // grade colour (round caps on short runs read as beads).
      const segmentsCount = track.closed ? N : N - 1;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      track.points.forEach((p, i) => i ? ctx.lineTo(wx(p.x), wz(p.z)) : ctx.moveTo(wx(p.x), wz(p.z)));
      if (track.closed) ctx.closePath();
      ctx.strokeStyle = "rgba(8, 10, 14, 0.7)";
      ctx.lineWidth = ROAD_PX + 5;
      ctx.stroke();
      ctx.lineWidth = ROAD_PX + 3;
      ctx.lineCap = "butt";
      for (let start = 0; start < segmentsCount;) {
        let end = start;
        while (end + 1 < segmentsCount && gradColors[end + 1] === gradColors[start]) end++;
        ctx.beginPath();
        ctx.moveTo(wx(track.points[start].x), wz(track.points[start].z));
        for (let i = start + 1; i <= end + 1; i++) { const p = track.points[i % N]; ctx.lineTo(wx(p.x), wz(p.z)); }
        ctx.strokeStyle = gradColors[start];
        ctx.stroke();
        start = end + 1;
      }

      // Segment overlays
      const segments = map.meta.segments ?? [];
      const trackLen = track.length;
      for (const seg of segments) {
        if (!Number.isFinite(seg.startS) || !Number.isFinite(seg.endS) || trackLen <= 0) continue;
        const color = seg.kind === "sprint" ? "rgba(240, 201, 58, 0.4)" :
                      seg.kind === "kom" ? "rgba(231, 76, 60, 0.35)" :
                      seg.kind === "descent" ? "rgba(46, 204, 113, 0.3)" :
                      "rgba(255, 255, 255, 0.2)";

        // Clamp indices so a malformed segment can't index past the points array.
        let startIdx = Math.floor((seg.startS / trackLen) * N);
        let endIdx = Math.floor((seg.endS / trackLen) * N);
        if (!Number.isFinite(startIdx) || !Number.isFinite(endIdx)) continue;
        startIdx = Math.max(0, Math.min(startIdx, N - 1));
        endIdx = Math.max(0, Math.min(endIdx, N - 1));

        ctx.beginPath();
        ctx.strokeStyle = color;
        ctx.lineWidth = ROAD_PX + 8;
        ctx.lineCap = "round";

        if (startIdx <= endIdx) {
          const p0 = track.points[startIdx];
          if (!p0) continue;
          ctx.moveTo(wx(p0.x), wz(p0.z));
          for (let i = startIdx + 1; i <= endIdx; i++) {
            const p = track.points[i % N];
            if (!p) continue;
            ctx.lineTo(wx(p.x), wz(p.z));
          }
        } else {
          // Wraps around loop end
          const p0 = track.points[startIdx];
          if (!p0) continue;
          ctx.moveTo(wx(p0.x), wz(p0.z));
          for (let i = startIdx + 1; i < N; i++) {
            const p = track.points[i];
            if (!p) continue;
            ctx.lineTo(wx(p.x), wz(p.z));
          }
          for (let i = 0; i <= endIdx; i++) {
            const p = track.points[i];
            if (!p) continue;
            ctx.lineTo(wx(p.x), wz(p.z));
          }
        }
        ctx.stroke();
      }

      // Start/finish line
      const start = track.points[0];
      if (!start) return;
      ctx.beginPath();
      ctx.arc(wx(start.x), wz(start.z), 4, 0, Math.PI * 2);
      ctx.fillStyle = "#2ecc71";
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    function drawWindLegend() {
      const wind = getWind();
      if (wind.speed <= 0.5) return;

      const x = SIZE - 17;
      const y = SIZE - 17;
      const dirX = Math.cos(wind.direction);
      const dirY = Math.sin(wind.direction);

      ctx.save();
      ctx.translate(x, y);
      ctx.strokeStyle = "rgba(190, 198, 204, 0.72)";
      ctx.fillStyle = "rgba(190, 198, 204, 0.72)";
      ctx.lineWidth = 1.4;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-dirX * 7, -dirY * 7);
      ctx.lineTo(dirX * 7, dirY * 7);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(dirX * 8, dirY * 8);
      ctx.lineTo(dirX * 4.5 - dirY * 2.8, dirY * 4.5 + dirX * 2.8);
      ctx.lineTo(dirX * 4.5 + dirY * 2.8, dirY * 4.5 - dirX * 2.8);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    function drawRiders() {
      if (!ctx) return;
      const state = useGame.getState();
      const myS = liveRef.myS;
      const len = track.length;

      // The ride ghost: a hollow ring in its colour, under the riders.
      if (liveRef.ghostS !== null) {
        const g = track.curve.getPointAt(track.uAt(liveRef.ghostS));
        ctx.beginPath();
        ctx.arc(wx(g.x), wz(g.z), PEER_R, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(255,160,51,0.9)";
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      
      // Draw peers
      for (const p of state.peers.values()) {
        if (!p.bufS.length) continue;
        const ps = p.bufS[p.bufS.length - 1];
        const pos = track.curve.getPointAt(track.uAt(ps), PEER_POS), px = wx(pos.x), pz = wz(pos.z);
        // Off the canvas (the follow view's 4 km window): nothing to draw.
        if (px < -PEER_R - 4 || px > SIZE + PEER_R + 4 || pz < -PEER_R - 4 || pz > SIZE + PEER_R + 4) continue;

        // Calculate relative position for color
        const ds = track.closed?((ps - myS + len / 2) % len + len) % len - len / 2:ps-myS;

        ctx.beginPath();
        ctx.arc(px, pz, PEER_R, 0, Math.PI * 2);
        // The kit's colour, a segment jersey's included (as the riders list and the road show it).
        ctx.fillStyle = p.appearance ? jerseyKit(p.appearance, p.jersey).jersey : "#f0c93a";
        ctx.fill();
        ctx.strokeStyle = ds > 0 ? "rgba(255,255,255,0.6)" : "rgba(255,255,255,0.3)";
        ctx.lineWidth = ds > 0 ? 1.5 : 1;
        ctx.stroke();
        
        // Direction indicator (small arrow showing travel direction)
        const tan = track.curve.getTangentAt(track.uAt(ps), PEER_TAN);
        const angle = Math.atan2(tan.z, tan.x);
        ctx.save();
        ctx.translate(px, pz);
        ctx.rotate(angle);
        ctx.beginPath();
        ctx.moveTo(PEER_R + 3, 0);
        ctx.lineTo(PEER_R, -2);
        ctx.lineTo(PEER_R, 2);
        ctx.fillStyle = ds > 0 ? "#fff" : "rgba(255,255,255,0.5)";
        ctx.fill();
        ctx.restore();
      }
      
      // Self — larger with direction arrow
      const me = track.curve.getPointAt(track.uAt(myS));
      const myTan = track.curve.getTangentAt(track.uAt(myS));
      const myAngle = Math.atan2(myTan.z, myTan.x);
      
      // Outer glow
      ctx.beginPath();
      ctx.arc(wx(me.x), wz(me.z), SELF_R + 3, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(240, 201, 58, 0.3)";
      ctx.fill();
      
      // Core
      ctx.beginPath();
      ctx.arc(wx(me.x), wz(me.z), SELF_R, 0, Math.PI * 2);
      ctx.fillStyle = "#f0c93a";
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      
      // Direction arrow
      ctx.save();
      ctx.translate(wx(me.x), wz(me.z));
      ctx.rotate(myAngle);
      ctx.beginPath();
      ctx.moveTo(SELF_R + 4, 0);
      ctx.lineTo(SELF_R, -3);
      ctx.lineTo(SELF_R, 3);
      ctx.fillStyle = "#fff";
      ctx.fill();
      ctx.restore();
    }

    function drawOverlay() {
      if (!ctx) return;
      const state = useGame.getState();
      // Compass north indicator
      ctx.save();
      ctx.translate(SIZE - 18, 18);
      ctx.beginPath();
      ctx.moveTo(0, -6);
      ctx.lineTo(-4, 4);
      ctx.lineTo(4, 4);
      ctx.closePath();
      ctx.fillStyle = "rgba(255,255,255,0.5)";
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.3)";
      ctx.font = "9px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("N", 0, -8);
      ctx.restore();
      
      // Lap counter, outlined so it stays legible where the route runs under it; not twice when the
      // numbers under the map have the lap row (LAP 2 · 3.1 km to go).
      if (!useHud.getState().fields.includes("lap")) {
        const label = track.closed?`Lap ${state.rideLaps + 1}`:track.length-liveRef.myS>50?`${fmtDistance(track.length-liveRef.myS,useUnits.getState().units,1)} to finish`:"Finish";
        ctx.font = "bold 11px sans-serif";
        ctx.textAlign = "left";
        ctx.lineJoin = "round";
        ctx.lineWidth = 3;
        ctx.strokeStyle = "rgba(14, 17, 23, 0.85)";
        ctx.strokeText(label, 10, SIZE - 8);
        ctx.fillStyle = "rgba(255,255,255,0.78)";
        ctx.fillText(label, 10, SIZE - 8);
      }
      
      // View: the follow window's width, or the whole route. Clicking switches.
      if (followAvailable) {
        ctx.fillStyle = "rgba(255,255,255,0.42)";
        ctx.font = "600 9px 'JetBrains Mono', monospace";
        ctx.textAlign = "left";
        ctx.fillText(modeRef.current === "follow" ? fmtDistance(FOLLOW_SPAN, useUnits.getState().units, useUnits.getState().units === "imperial" ? 1 : 0).toUpperCase() : "ROUTE", 10, 16);
      }

      drawWindLegend();
    }

    const background = makeLayer(), road = makeLayer(), windOverlay = makeLayer();
    drawBackground(background.context); drawTrack(road.context);

    // Follow layer: world and route for the whole ride at FOLLOW_SPAN scale, built once.
    let follow: { canvas: HTMLCanvasElement; scale: number; offsetX: number; offsetZ: number; pixel: number } | null = null;
    function buildFollowLayer() {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const p of track.points) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); }
      const scale = SIZE / FOLLOW_SPAN, margin = FOLLOW_SPAN;
      const width = (maxX - minX + margin * 2) * scale, height = (maxZ - minZ + margin * 2) * scale;
      // Very large rides trade sharpness for a bounded canvas.
      const pixel = Math.min(dpr, 4096 / Math.max(width, height));
      Object.assign(view, { scale, offsetX: (margin - minX) * scale, offsetZ: (margin - minZ) * scale, width, height });
      gradColors = gradeColors(scale);
      const layer = makeLayer(width, height, pixel);
      drawBackground(layer.context, pixel); drawTrack(layer.context);
      const built = { canvas: layer.canvas, scale, offsetX: view.offsetX, offsetZ: view.offsetZ, pixel };
      Object.assign(view, overview); gradColors = gradeColors(overview.scale);
      return built;
    }

    let last = performance.now(), overlayAt = -Infinity, overlayEnabled = false;
    function frame(now: number) {
      const dt = Math.min(40, now - last) / 16.67;
      last = now;
      ctx.clearRect(0, 0, SIZE, SIZE);
      const windEnabled = isEffectEnabled("minimapWind");
      if (modeRef.current === "follow") {
        const f = follow ??= buildFollowLayer();
        const me = track.curve.getPointAt(track.uAt(liveRef.myS));
        const left = me.x * f.scale + f.offsetX - SIZE / 2, top = me.z * f.scale + f.offsetZ - SIZE / 2;
        ctx.fillStyle = "rgba(20, 24, 30, 0.92)";
        ctx.fillRect(0, 0, SIZE, SIZE);
        ctx.drawImage(f.canvas, left * f.pixel, top * f.pixel, SIZE * f.pixel, SIZE * f.pixel, 0, 0, SIZE, SIZE);
        Object.assign(view, { scale: f.scale, offsetX: f.offsetX - left, offsetZ: f.offsetZ - top, width: SIZE, height: SIZE });
        // Wind particles only: the head/tailwind shading joins whole-route samples with
        // straight chords, which cut across the map at this scale.
        if (windEnabled) drawMinimapWindField(ctx, windStateRef.current!, getWind(), SIZE, dt, now);
      } else {
        Object.assign(view, overview);
        ctx.drawImage(background.canvas, 0, 0, SIZE, SIZE);
        if (windEnabled) {
          drawMinimapWindField(ctx, windStateRef.current!, getWind(), SIZE, dt, now);
        }
        ctx.drawImage(road.canvas, 0, 0, SIZE, SIZE);
        if (windEnabled !== overlayEnabled || now - overlayAt >= 400) {
          windOverlay.context.clearRect(0, 0, SIZE, SIZE);
          if (windEnabled) drawTrackWindOverlay(windOverlay.context, track, projection, getWind(), SIZE);
          overlayAt = now; overlayEnabled = windEnabled;
        }
        if (windEnabled) ctx.drawImage(windOverlay.canvas, 0, 0, SIZE, SIZE);
      }
      viewRef.current = { scale: view.scale, offsetX: view.offsetX, offsetZ: view.offsetZ };
      drawRiders();
      drawOverlay();
    }
    
    let raf = 0;
    function loop(now: number) {
      if (!host.document.hidden && now - last >= 32) frame(now);
      raf = host.requestAnimationFrame(loop);
    }
    frame(performance.now());
    raf = host.requestAnimationFrame(loop);
    return () => host.cancelAnimationFrame(raf);
  }, [projection, map, followAvailable, host]);

  function handleClick(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!debugMode) {
      if (!followAvailable) return;
      const next: MapMode = mode === "follow" ? "overview" : "follow";
      setMode(next);
      try { localStorage.setItem(MODE_KEY, next); } catch { /* preference only */ }
      return;
    }
    const canvas = e.currentTarget;
    const rect = canvas.getBoundingClientRect();
    const cx = ((e.clientX - rect.left) / rect.width) * SIZE;
    const cy = ((e.clientY - rect.top) / rect.height) * SIZE;
    const { scale, offsetX, offsetZ } = viewRef.current ?? projection;
    const worldX = (cx - offsetX) / scale;
    const worldZ = (cy - offsetZ) / scale;
    const track = getTrack();
    let bestI = 0;
    let bestD = Infinity;
    for (let i = 0; i < track.points.length; i++) {
      const p = track.points[i];
      const dx = p.x - worldX;
      const dz = p.z - worldZ;
      const d = dx * dx + dz * dz;
      if (d < bestD) {
        bestD = d;
        bestI = i;
      }
    }
    const idx = Math.min(bestI, track.arcAt.length - 1);
    liveRef.teleportS = track.arcAt[idx];
  }

  return (
    <div className={className} style={{ "--map-size": `${SIZE}px` } as React.CSSProperties}>
      <canvas
        ref={ref}
        onClick={handleClick}
        style={{ cursor: debugMode ? "crosshair" : followAvailable ? "pointer" : "default" }}
        title={debugMode ? "Click to teleport (debug)" : followAvailable ? (mode === "follow" ? "Show the whole route" : `Show ${fmtDistance(FOLLOW_SPAN, useUnits.getState().units, useUnits.getState().units === "imperial" ? 1 : 0)} around you`) : undefined}
        data-mode={mode}
      />
    </div>
  );
}
