// Race-day fans (crowdPlan.ts) at the top of each climb and on each sprint's last metres: low-poly
// figures, flat-shaded like the riders, one instanced mesh per pose (arms down, arms up), each fan's
// shirt, trousers and skin per instance, the arms-up ones hopping (in the vertex shader). On a mapped
// route they stand only where someone can (standable.ts: verges and sidewalks), on the drawn ground
// once it has streamed in (as SegmentPaint lays its paint).
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { TrackPath } from "../track";
import { getLakes, getMap, getRavines, getRouteWorld, isInLake } from "../mapClient";
import { drawnTerrain } from "./terrainSurface";
import { clearOfPieces, pieceSpotsOn } from "./setPieceSpots";
import { clearOfScatter, standable } from "./standable";
import { getBridgeSpans } from "./bridgeProfile";
import { crowdPlan, type Fan } from "./crowdPlan";
import { useDistanceCull } from "./distanceCull";
import { useLiteRendering } from "../renderQuality";

const SHIRTS = [0xe74c3c, 0xf0c93a, 0x2e86de, 0xf4f4f2, 0x27ae60, 0x8e44ad, 0xe67e22, 0x1abc9c, 0x34495e, 0xd35400];
const LEGS = [0x1f2a36, 0x2c3e50, 0x3b5068, 0x6b5b4a, 0x151515];
const SKINS = [0xffdbac, 0xf1c27d, 0xe0ac69, 0xc68642, 0x8d5524];
/** How high an arms-up fan hops (m), and how often (rad/s). */
const HOP = .12, HOP_RATE = 8;
const CROWD_DRAW_DISTANCE = 700;
/** On a generated road the verge's ground lies this far below the road's level (m). */
const SOLE = .05;
/** On a mapped route, crowds are laid on the ground every LAY_EVERY frames once it changes. */
const LAY_EVERY = 15;

/** One figure facing +z, 1.72 m tall, its parts tagged: 0 trousers, 1 shirt, 2 skin. */
function figure(armsUp: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const add = (geometry: THREE.BufferGeometry, part: number, at: [number, number, number], tilt = 0) => {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    if (g !== geometry) geometry.dispose();
    g.deleteAttribute("uv");
    g.applyMatrix4(new THREE.Matrix4().makeRotationZ(tilt).setPosition(...at));
    g.setAttribute("part", new THREE.Float32BufferAttribute(new Array(g.attributes.position.count).fill(part), 1));
    parts.push(g);
  };
  for (const x of [-.1, .1]) add(new THREE.BoxGeometry(.15, .86, .18), 0, [x, .43, 0]);
  add(new THREE.BoxGeometry(.44, .6, .25), 1, [0, 1.16, 0]);
  add(new THREE.IcosahedronGeometry(.125, 0), 2, [0, 1.6, 0]);
  for (const side of [-1, 1]) {
    if (armsUp) {
      // From the shoulder up and out, a hand at the top.
      const tilt = -side * .38, length = .62, sx = side * .25, sy = 1.42;
      add(new THREE.BoxGeometry(.1, length, .11), 1, [sx - Math.sin(tilt) * length / 2, sy + Math.cos(tilt) * length / 2, 0], tilt);
      add(new THREE.BoxGeometry(.1, .1, .1), 2, [sx - Math.sin(tilt) * (length + .04), sy + Math.cos(tilt) * (length + .04), 0], tilt);
    } else {
      add(new THREE.BoxGeometry(.1, .6, .11), 1, [side * .285, 1.14, 0], side * .06);
      add(new THREE.BoxGeometry(.09, .09, .09), 2, [side * .3, .8, 0]);
    }
  }
  const merged = mergeGeometries(parts)!;
  parts.forEach(p => p.dispose());
  merged.setAttribute("color", new THREE.Float32BufferAttribute(new Array(merged.attributes.position.count * 3).fill(1), 3));
  merged.computeVertexNormals();
  return merged;
}

const time = { value: 0 };
let material: THREE.MeshLambertMaterial | null = null;
/** Each fan's colours by part, and the arms-up ones' hop. */
function crowdMaterial(): THREE.MeshLambertMaterial {
  if (material) return material;
  material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  material.name = "Crowd";
  material.onBeforeCompile = shader => {
    shader.uniforms.uCrowdTime = time;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float part;\nattribute vec3 cLegs;\nattribute vec3 cShirt;\nattribute vec3 cSkin;\nattribute vec2 hop;\nuniform float uCrowdTime;")
      .replace("#include <color_vertex>", "#include <color_vertex>\nvColor = part < .5 ? cLegs : part < 1.5 ? cShirt : cSkin;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>\ntransformed.y += hop.y * max(0.0, sin(uCrowdTime * ${HOP_RATE.toFixed(1)} + hop.x));`);
  };
  material.customProgramCacheKey = () => "crowd";
  return material;
}

export function Crowds({ track }: { track: TrackPath }) {
  const map = getMap(), mapped = !!map.meta.realWorld;
  const crowds = useMemo(() => {
    // No one on a bridge (mapped decks, or this world's over its lakes and ravines), nor in a lake;
    // on a mapped route, only where someone can stand.
    const bridges = getBridgeSpans(track, getLakes(), getRavines()), at = new THREE.Vector3(), world = mapped ? getRouteWorld() : null;
    const spots = pieceSpotsOn(track, map.meta.pieces);
    const onDeck = (s: number) => !!track.deckAt(s) || bridges.some(b => s >= b.start - 10 && s <= b.end + 10);
    return crowdPlan({ length: track.length, closed: track.closed, halfWidthAt: s => track.halfWidthAt(s), onDeck }, map.meta.segments, { shirts: SHIRTS.length, legs: LEGS.length, skins: SKINS.length })
      .map(fans => {
        const xz = fans.map(f => { track.positionAt(at, f.s, f.lateral); return [at.x, at.z]; });
        if (mapped && !world) return [];
        const can = world ? standable(world, { minX: Math.min(...xz.map(p => p[0])), minZ: Math.min(...xz.map(p => p[1])), maxX: Math.max(...xz.map(p => p[0])), maxZ: Math.max(...xz.map(p => p[1])) }) : null;
        // Not in the water, not where it isn't standable, not in a set piece's ground (setPieceSpots.ts).
        return fans.filter((_, i) => !isInLake(xz[i][0], xz[i][1], 2) && (!can || can(xz[i][0], xz[i][1])) && clearOfPieces(spots, xz[i][0], xz[i][1], 1));
      });
  }, [map, track, mapped]);
  const shapes = useMemo(() => [figure(false), figure(true)], []);
  useEffect(() => () => shapes.forEach(g => g.dispose()), [shapes]);
  // Light rendering keeps the fans, without their shadows.
  const lite = useLiteRendering();
  const meshes = useMemo(() => crowds.flatMap(fans => [false, true].map(up => fansMesh(fans.filter(f => f.armsUp === up), shapes[up ? 1 : 0], !lite))).filter((m): m is Crowd => !!m).map(crowd => {
    // Generated roads: on the corridor's level ground, at once. Mapped ones: laid as it arrives.
    if (!mapped) layFans(track, crowd, (_x, _z, routeY) => routeY - SOLE);
    crowd.mesh.visible = !mapped;
    return crowd;
  }), [crowds, track, shapes, lite, mapped]);
  // Each crowd's geometry is its own clone (its fans' colours ride on it): freed with it.
  useEffect(() => () => meshes.forEach(m => { m.mesh.geometry.dispose(); m.mesh.dispose(); }), [meshes]);
  const ref = useRef<THREE.Group>(null);
  useDistanceCull(ref, CROWD_DRAW_DISTANCE);
  const laid = useRef<{ frame: number; version: number; for?: Crowd[] }>({ frame: 0, version: -1 }), at = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ clock, camera }) => {
    time.value = clock.elapsedTime;
    // Crowds built anew (light rendering switched) are laid anew, whatever the ground's version.
    if (laid.current.for !== meshes) { laid.current.for = meshes; laid.current.version = -1; }
    if (!mapped || ++laid.current.frame % LAY_EVERY || laid.current.version === drawnTerrain.version) return;
    let pending = false;
    for (const crowd of meshes) {
      track.positionAt(at, crowd.fans[0].s, 0);
      if (at.distanceTo(camera.position) > CROWD_DRAW_DISTANCE) { pending ||= !crowd.complete; continue; }
      // Clear of the trees and street furniture standing there once their terrain is in.
      const box = crowdBox(track, crowd), clear = clearOfScatter(drawnTerrain.scatter(box.minX - 2, box.minZ - 2, box.maxX + 2, box.maxZ + 2));
      crowd.complete = layFans(track, crowd, (x, z) => drawnTerrain.height(x, z), clear);
      pending ||= !crowd.complete;
      crowd.mesh.visible = true;
    }
    // Look again when the ground changes, or at once while a crowd waits for its ground.
    if (!pending) laid.current.version = drawnTerrain.version;
  });
  return <group ref={ref} name="Crowds">{meshes.map((m, i) => <primitive key={i} object={m.mesh} />)}</group>;
}

/** One pose's fans of one crowd, and the ground heights they were last laid on. */
interface Crowd { mesh: THREE.InstancedMesh; fans: Fan[]; laid?: Float32Array; complete?: boolean; box?: { minX: number; minZ: number; maxX: number; maxZ: number } }

/** Where a crowd stands (world metres). */
function crowdBox(track: TrackPath, crowd: Crowd) {
  if (crowd.box) return crowd.box;
  const box = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
  for (const fan of crowd.fans) { track.positionAt(LAY_AT, fan.s, fan.lateral); box.minX = Math.min(box.minX, LAY_AT.x); box.maxX = Math.max(box.maxX, LAY_AT.x); box.minZ = Math.min(box.minZ, LAY_AT.z); box.maxZ = Math.max(box.maxZ, LAY_AT.z); }
  return crowd.box = box;
}

/** Stands each fan on the ground: `ground(x, z, routeY)` (routeY: the road's own level there).
 *  A fan whose ground has not streamed in yet stays out of sight (scaled to nothing), as does one
 *  where something already stands (`clear`). Whether every fan's place is settled. */
function layFans(track: TrackPath, crowd: Crowd, ground: (x: number, z: number, routeY: number) => number | undefined, clear?: (x: number, z: number) => boolean): boolean {
  const { mesh, fans } = crowd, heights = new Float32Array(fans.length).fill(NaN), at = LAY_AT;
  for (let i = 0; i < fans.length; i++) {
    track.positionAt(at, fans[i].s, fans[i].lateral);
    const y = ground(at.x, at.z, at.y);
    // NaN: waiting for its ground; -Infinity: no room there.
    if (y !== undefined) heights[i] = clear && !clear(at.x, at.z) ? -Infinity : y;
  }
  const all = heights.every(h => !Number.isNaN(h));
  if (crowd.laid?.every((h, i) => Object.is(h, heights[i]))) return all;
  const tangent = new THREE.Vector3(), matrix = new THREE.Matrix4(), turn = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), size = new THREE.Vector3();
  fans.forEach((fan, i) => {
    const standing = Number.isFinite(heights[i]);
    track.positionAt(at, fan.s, fan.lateral).y = standing ? heights[i] : at.y;
    track.tangentAt(tangent, fan.s);
    // The road's heading, then the fan's own turn from it (crowdPlan's: a positive yaw turns the
    // direction of travel toward the + offset side, as positionAt's lateral).
    turn.setFromAxisAngle(up, Math.atan2(tangent.x, tangent.z) + fan.face);
    mesh.setMatrixAt(i, matrix.compose(at, turn, size.setScalar(standing ? fan.scale : 0)));
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  crowd.laid = heights;
  return all;
}
const LAY_AT = new THREE.Vector3();

function fansMesh(fans: Fan[], shape: THREE.BufferGeometry, shadows: boolean): Crowd | null {
  if (!fans.length) return null;
  const geometry = shape.clone(), n = fans.length;
  const legs = new Float32Array(n * 3), shirts = new Float32Array(n * 3), skins = new Float32Array(n * 3), hops = new Float32Array(n * 2), color = new THREE.Color();
  const mesh = new THREE.InstancedMesh(geometry, crowdMaterial(), n);
  fans.forEach((fan, i) => {
    for (const [array, palette, k] of [[legs, LEGS, fan.legs], [shirts, SHIRTS, fan.shirt], [skins, SKINS, fan.skin]] as const) color.setHex(palette[k]).toArray(array, i * 3);
    hops[i * 2] = fan.phase; hops[i * 2 + 1] = fan.armsUp ? HOP * fan.scale : 0;
  });
  geometry.setAttribute("cLegs", new THREE.InstancedBufferAttribute(legs, 3));
  geometry.setAttribute("cShirt", new THREE.InstancedBufferAttribute(shirts, 3));
  geometry.setAttribute("cSkin", new THREE.InstancedBufferAttribute(skins, 3));
  geometry.setAttribute("hop", new THREE.InstancedBufferAttribute(hops, 2));
  mesh.name = "Crowd";
  mesh.castShadow = shadows;
  return { mesh, fans };
}
