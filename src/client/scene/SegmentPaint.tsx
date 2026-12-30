// Timed segments painted on the road (segmentMarks.ts), where the chase camera looks: the kind's
// word on the way in and a line across where it starts, a chequered line where it ends; in the HUD's colours for the kind (SegmentBanner), lit like the
// road's own markings. On a mapped route the street is the drawn terrain (ridingHeight), streamed
// in: the paint is laid on it once it is there near the camera, and again when it changes.
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import type { TrackPath } from "../track";
import { getMap } from "../mapClient";
import { segmentMarks, type SegmentMark } from "./segmentMarks";
import { streetHeight } from "./riderSurface";
import { drawnTerrain } from "./terrainSurface";
import { drapedHeights, drapedRibbon } from "./drapedRibbon";

const ACCENT: Record<string, string> = { sprint: "#f0c93a", kom: "#e74c3c", descent: "#2ecc71", rollers: "#3498db", hairpin: "#f2f1ea" };
/** Along the road (m): the word, its gap before the start line, the start line, the end's chequers.
 *  On a narrow road the word is shorter (WORD_PER_WIDTH of the painted width, at least
 *  WORD_MIN_M), so its letters keep their shape. */
const WORD_M = 5.5, WORD_MIN_M = 2.5, WORD_PER_WIDTH = .76, WORD_GAP = 1.5, LINE_M = .45, CHECK_M = 1.2;
/** Paint stops this far inside the asphalt's edge (m), clear of the edge lines. */
const INSET = .35;
/** On a mapped route: paint is laid within this distance of the camera (m), this far above the
 *  street it rides on (m), checked every LAY_EVERY frames. */
const LAY_WITHIN = 500, LAY_LIFT = .02, LAY_EVERY = 15;

/** One piece of paint: its stretch of road (from, to: stations), its half width, its material. */
interface Piece { from: number; to: number; half: number; material: THREE.MeshLambertMaterial; repaint?: () => void; mesh: THREE.Mesh; laid?: Float32Array }

export function SegmentPaint({ track, y }: { track: TrackPath; y: number }) {
  const map = getMap(), mapped = !!map.meta.realWorld;
  const marks = useMemo(() => segmentMarks({ length: track.length, closed: track.closed, segments: map.meta.segments, hairpins: map.meta.hairpins }), [map, track]);
  const pieces = useMemo(() => marks.flatMap(mark => paintMark(track, mark)).map(piece => {
    // Generated roads: on the route's own line, at once. Mapped ones: laid as their street arrives.
    if (!mapped) piece.mesh.geometry = track.buildRibbon({ halfWidth: piece.half, y, start: piece.from, end: piece.to, segs: Math.max(2, Math.ceil((piece.to - piece.from) / 1.5)), uvRepeatV: 1 });
    piece.mesh.visible = !mapped;
    return piece;
  }), [marks, track, y, mapped]);
  useEffect(() => () => pieces.forEach(p => { p.mesh.geometry.dispose(); p.material.map?.dispose(); p.material.dispose(); }), [pieces]);
  // A word drawn before the page's display font arrived is drawn again in it.
  useEffect(() => {
    let live = true;
    document.fonts?.load('120px "Bebas Neue"').then(() => { if (live) pieces.forEach(p => p.repaint?.()); }).catch(() => {});
    return () => { live = false; };
  }, [pieces]);
  const laid = useRef<{ frame: number; version: number; for?: Piece[] }>({ frame: 0, version: -1 }), at = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera }) => {
    // Paint built anew is laid anew, whatever the street's version.
    if (laid.current.for !== pieces) { laid.current.for = pieces; laid.current.version = -1; }
    if (!mapped || ++laid.current.frame % LAY_EVERY || laid.current.version === drawnTerrain.version) return;
    let pending = false;
    for (const piece of pieces) {
      track.positionAt(at, (piece.from + piece.to) / 2);
      if (at.distanceTo(camera.position) > LAY_WITHIN) { pending ||= !piece.laid; continue; }
      // The rider's own surface (ridingHeight), waiting where the street has not streamed in.
      const grid = drapedHeights(track, piece.from, piece.to, piece.half, (x, z, s) => streetHeight(track, s, x, z, track.positionAt(PROFILE, s).y));
      if (!grid) { pending = true; continue; }
      if (piece.laid && piece.laid.length === grid.y.length && piece.laid.every((h, k) => h === grid.y[k])) continue;
      piece.mesh.geometry.dispose();
      piece.mesh.geometry = drapedRibbon(grid, LAY_LIFT);
      piece.mesh.visible = true; piece.laid = grid.y;
    }
    // Look again when the surface changes, or at once while some piece waits for its street.
    if (!pending) laid.current.version = drawnTerrain.version;
  });
  return <>{pieces.map((p, i) => <primitive key={i} object={p.mesh} />)}</>;
}

const PROFILE = new THREE.Vector3();

function paintMark(track: TrackPath, mark: SegmentMark): Piece[] {
  const accent = ACCENT[mark.kind] ?? ACCENT.sprint, half = Math.max(1, track.halfWidthAt(mark.s) - INSET);
  const piece = (from: number, to: number, material: THREE.MeshLambertMaterial, repaint?: () => void): Piece => {
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
    mesh.name = "Segment paint"; mesh.matrixAutoUpdate = false;
    return { from, to, half, material, repaint, mesh };
  };
  if (mark.role === "end") {
    // Squares of half the line's depth, two rows, accent on the asphalt.
    const columns = Math.max(2, Math.round(half * 2 / (CHECK_M / 2))), canvas = document.createElement("canvas");
    canvas.width = columns * 8; canvas.height = 16;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = accent;
    for (let c = 0; c < columns; c++) ctx.fillRect(c * 8, (c % 2) * 8, 8, 8);
    const texture = canvasTexture(canvas);
    texture.magFilter = THREE.NearestFilter; texture.minFilter = THREE.NearestFilter; texture.generateMipmaps = false;
    return [piece(mark.s - CHECK_M / 2, mark.s + CHECK_M / 2, paint({ map: texture }))];
  }
  const canvas = document.createElement("canvas");
  canvas.width = 512; canvas.height = 128;
  const texture = canvasTexture(canvas);
  const repaint = () => { drawWord(canvas, mark.label, accent); texture.needsUpdate = true; };
  repaint();
  const wordM = Math.min(WORD_M, Math.max(WORD_MIN_M, half * 2 * WORD_PER_WIDTH));
  const word = piece(mark.s - WORD_GAP - wordM, mark.s - WORD_GAP, paint({ map: texture }), repaint);
  return mark.role === "hairpin" ? [word] : [word, piece(mark.s - LINE_M / 2, mark.s + LINE_M / 2, paint({ color: accent }))];
}

/** The word as road paint: tall letters stretched along the road (the canvas's 128 px span the
 *  word's metres, its 512 the road's width), so they read at the camera's low angle. */
function drawWord(canvas: HTMLCanvasElement, word: string, accent: string) {
  const ctx = canvas.getContext("2d")!, w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.font = '120px "Bebas Neue", Impact, sans-serif';
  (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = "10px";
  const width = ctx.measureText(word).width, scale = Math.min(1, (w * .86) / width);
  ctx.save();
  ctx.translate(w / 2, h / 2 + 6);
  ctx.scale(scale, 1);
  ctx.fillStyle = accent; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(word, 0, 0);
  ctx.restore();
}

function canvasTexture(canvas: HTMLCanvasElement) {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 8;
  return texture;
}

/** As the road's markings: on the asphalt without fighting it. */
function paint(params: { map?: THREE.Texture; color?: string }) {
  return new THREE.MeshLambertMaterial({ ...params, transparent: true, opacity: .94, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
}
