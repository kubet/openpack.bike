// Sky: a gradient dome (zenith → horizon, a soft sun glow) whose horizon colour is the fog
// colour, so distant land melts into the sky instead of meeting a band; and light low-poly
// clouds, flat-bottomed clusters that ride along with the camera on a world-anchored grid, so
// every stretch of a long route has a sky. One draw for the dome, one instanced draw for clouds.
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export interface SkyColors { zenith: number; horizon: number; clouds: number; cloudCover: number }

const DOME_VERTEX = `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}`;
const DOME_FRAGMENT = `
uniform vec3 uZenith, uHorizon, uSun, uSunColor;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float up = max(d.y, 0.0);
  // Most of the gradient happens low in the sky, as in a real clear sky.
  vec3 sky = mix(uHorizon, uZenith, pow(up, 0.38));
  float s = max(dot(d, uSun), 0.0);
  sky += uSunColor * (pow(s, 900.0) * 6.0 + pow(s, 24.0) * 0.18);
  // Below the horizon: the horizon colour, a touch darker (hidden by land almost everywhere).
  if (d.y < 0.0) sky = uHorizon * (1.0 + d.y * 0.25);
  gl_FragColor = vec4(sky, 1.0);
}`;

export function SkyDome({ colors, sun }: { colors: SkyColors; sun: THREE.Vector3 }) {
  const material = useMemo(() => new THREE.ShaderMaterial({
    vertexShader: DOME_VERTEX, fragmentShader: DOME_FRAGMENT, side: THREE.BackSide, depthWrite: false, depthTest: true, fog: false,
    uniforms: { uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uSun: { value: new THREE.Vector3() }, uSunColor: { value: new THREE.Color(0xfff2d6) } },
  }), []);
  useEffect(() => {
    material.uniforms.uZenith.value.set(colors.zenith);
    material.uniforms.uHorizon.value.set(colors.horizon);
    material.uniforms.uSun.value.copy(sun).normalize();
  }, [material, colors.zenith, colors.horizon, sun]);
  useEffect(() => () => material.dispose(), [material]);
  const ref = useRef<THREE.Mesh>(null);
  // The dome is drawn at the far plane (xyww) and centred on the camera.
  useFrame(({ camera }) => { ref.current?.position.copy(camera.position); });
  return <mesh ref={ref} name="Sky dome" material={material} renderOrder={-1000} frustumCulled={false} matrixAutoUpdate>
    <sphereGeometry args={[1000, 32, 16]} />
  </mesh>;
}

/** Cloud grid: one possible cloud per CELL² metres, on the CELLS × CELLS cells round the camera. */
const CELL = 2600, CELLS = 7, HEIGHT = 1100;
const hash = (x: number, z: number, salt: number) => { let h = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ salt; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

/** A low-poly cumulus: overlapping faceted puffs on a flat base. */
function cloudGeometry(seed: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [], count = 5 + Math.floor(hash(seed, 1, 7) * 4);
  for (let i = 0; i < count; i++) {
    const r = 120 + hash(seed, i, 11) * 130, x = (i - (count - 1) / 2) * 140 + (hash(seed, i, 13) - .5) * 80, z = (hash(seed, i, 17) - .5) * 180;
    const g = new THREE.IcosahedronGeometry(r, 0);
    g.scale(1.25, .72, 1); g.translate(x, r * .4, z);
    // Flat base: nothing below the cloud floor.
    const p = g.attributes.position;
    for (let k = 0; k < p.count; k++) if (p.getY(k) < 0) p.setY(k, 0);
    g.computeVertexNormals(); parts.push(g);
  }
  const merged = mergeGeometries(parts)!; parts.forEach(p => p.dispose());
  return merged;
}

export function LowPolyClouds({ color, cover }: { color: number; cover: number }) {
  const variants = useMemo(() => [0, 1, 2].map(cloudGeometry), []);
  const material = useMemo(() => new THREE.MeshLambertMaterial({ color, flatShading: true, fog: false, emissive: new THREE.Color(color).multiplyScalar(.28) }), [color]);
  const meshes = useMemo(() => variants.map(g => { const m = new THREE.InstancedMesh(g, material, CELLS * CELLS); m.count = 0; m.frustumCulled = false; m.name = "Sky clouds"; return m; }), [variants, material]);
  useEffect(() => () => { variants.forEach(g => g.dispose()); material.dispose(); }, [variants, material]);
  const cellRef = useRef("");
  const matrix = useMemo(() => new THREE.Matrix4(), []), q = useMemo(() => new THREE.Quaternion(), []), up = useMemo(() => new THREE.Vector3(0, 1, 0), []);
  useFrame(({ camera }) => {
    const cx = Math.floor(camera.position.x / CELL), cz = Math.floor(camera.position.z / CELL), key = `${cx},${cz}`;
    if (key === cellRef.current) return;
    cellRef.current = key;
    const counts = [0, 0, 0], half = (CELLS - 1) / 2;
    for (let dz = -half; dz <= half; dz++) for (let dx = -half; dx <= half; dx++) {
      const gx = cx + dx, gz = cz + dz;
      if (hash(gx, gz, 3) > cover) continue;
      const v = Math.floor(hash(gx, gz, 5) * 3), mesh = meshes[v], s = .8 + hash(gx, gz, 9) * .9;
      q.setFromAxisAngle(up, hash(gx, gz, 21) * Math.PI * 2);
      matrix.compose(new THREE.Vector3((gx + .2 + hash(gx, gz, 23) * .6) * CELL, Math.max(0, camera.position.y) + HEIGHT + hash(gx, gz, 29) * 350, (gz + .2 + hash(gx, gz, 31) * .6) * CELL), q, new THREE.Vector3(s, s * (.8 + hash(gx, gz, 37) * .4), s));
      mesh.setMatrixAt(counts[v]++, matrix);
    }
    meshes.forEach((m, i) => { m.count = counts[i]; m.instanceMatrix.needsUpdate = true; });
  });
  return <group name="Sky clouds">{meshes.map((m, i) => <primitive key={i} object={m} />)}</group>;
}
