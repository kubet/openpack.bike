// The profile's backdrop: your rider, in your kit on your bike, standing over it at a start line,
// on a dark studio floor. Warm key light, a gold rim from behind, soft shadow; the camera drifts
// slowly round him while he breathes, shifts his weight and looks about. `shift` moves the picture
// right on wide screens (the panel covers the left) and up on phones (the panel is below).
import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { useGLTF } from "@react-three/drei";
import * as THREE from "three";
import { buildCyclistInstance, CYCLIST_GLTF_URL } from "./cyclistModel";
import { applyCyclistAppearance } from "./cyclistAppearance";
import { useAppearanceTextures } from "./useAppearanceTextures";
import { useBikeAppearance } from "./useBikeAppearance";
import { ParkedRider } from "./parkedRider";
import type { CyclistAppearance } from "@shared/appearance";
import type { BikeAppearance } from "@shared/bikeAppearance";

const BACKGROUND = "#090c11";

/** A floor that fades into the dark: a faint half-metre grid under a soft pool of light. */
function floorTexture(): THREE.CanvasTexture {
  const size = 1024, c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  g.fillStyle = BACKGROUND; g.fillRect(0, 0, size, size);
  const pool = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  pool.addColorStop(0, "#1f2833"); pool.addColorStop(.35, "#141a22"); pool.addColorStop(1, BACKGROUND);
  g.fillStyle = pool; g.fillRect(0, 0, size, size);
  // 16 m across: a line every half metre, fading with distance from the middle.
  const step = size / 32;
  for (let i = 0; i <= 32; i++) {
    const p = Math.round(i * step) + .5, d = Math.abs(i - 16) / 16;
    g.strokeStyle = `rgba(255,255,255,${(.055 * (1 - d * d)).toFixed(3)})`;
    g.lineWidth = i % 4 === 0 ? 1.4 : .8;
    g.beginPath(); g.moveTo(p, 0); g.lineTo(p, size); g.stroke();
    g.beginPath(); g.moveTo(0, p); g.lineTo(size, p); g.stroke();
  }
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function Rider({ appearance, bikeAppearance }: { appearance: CyclistAppearance; bikeAppearance: BikeAppearance }) {
  const gltf = useGLTF(CYCLIST_GLTF_URL) as unknown as { scene: THREE.Group; animations: THREE.AnimationClip[] };
  const instance = useMemo(() => buildCyclistInstance(gltf.scene), [gltf.scene]);
  const textures = useAppearanceTextures();
  useEffect(() => applyCyclistAppearance(instance, appearance, textures), [instance, appearance, textures]);
  useBikeAppearance(instance, bikeAppearance);
  useEffect(() => { instance.wrapper.traverse(o => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; }); }, [instance]);
  useEffect(() => () => instance.allMaterials.forEach(m => m.dispose()), [instance]);
  const rider = useMemo(() => new ParkedRider(instance.wrapper, gltf.animations), [instance, gltf.animations]);
  useEffect(() => () => rider.dispose(), [rider]);
  // A new kit or paint: he looks down at the bike for a moment.
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } rider.hold({ yaw: 12, pitch: -32 }, 1.8); }, [rider, appearance, bikeAppearance]);
  const { camera } = useThree(), at = useMemo(() => new THREE.Vector3(), []);
  useFrame((_, dt) => { camera.getWorldPosition(at); rider.update(dt, at); });
  return <primitive object={instance.wrapper} dispose={null} />;
}

/** 3/4 from the front on the drive side, drifting a few degrees either way. */
function CameraDrift({ shift }: { shift: "right" | "up" | "none" }) {
  const { camera, size } = useThree(), t = useRef(0);
  const target = useMemo(() => new THREE.Vector3(0, .88, .1), []);
  // Upright screens see a narrow slice sideways: a wider lens from farther back keeps bike and
  // rider whole, and the picture moves up to sit above the panel.
  const upright = size.width < size.height;
  useEffect(() => { (camera as THREE.PerspectiveCamera).fov = upright ? 44 : 30; }, [camera, upright]);
  useFrame((_, dt) => {
    const cam = camera as THREE.PerspectiveCamera, step = Math.min(dt, .1);
    t.current += step;
    if (shift === "none") cam.clearViewOffset();
    else cam.setViewOffset(size.width, size.height, shift === "right" ? -size.width * .17 : 0, shift === "up" ? size.height * (upright ? .22 : .18) : size.height * .07, size.width, size.height);
    cam.updateProjectionMatrix();
    const angle = THREE.MathUtils.degToRad(-38 + 7 * Math.sin(t.current * Math.PI * 2 / 34));
    const distance = upright ? 5.6 : shift === "up" ? 5.1 : 4.6, height = 1.3 + .06 * Math.sin(t.current * Math.PI * 2 / 21);
    camera.position.set(Math.sin(angle) * distance, height, Math.cos(angle) * distance + target.z);
    camera.lookAt(target);
  });
  return null;
}

export function ProfileStage({ appearance, bikeAppearance, shift }: { appearance: CyclistAppearance; bikeAppearance: BikeAppearance; shift: "right" | "up" | "none" }) {
  const floor = useMemo(floorTexture, []);
  useEffect(() => () => floor.dispose(), [floor]);
  return <>
    <color attach="background" args={[BACKGROUND]} />
    <fog attach="fog" args={[BACKGROUND, 6, 13]} />
    <hemisphereLight args={["#b9c7d8", "#0b0f15", .75]} />
    <directionalLight position={[-3.2, 5.5, 3.6]} intensity={2.7} color="#fff0dc" castShadow shadow-mapSize={[2048, 2048]}
      shadow-camera-left={-2.2} shadow-camera-right={2.2} shadow-camera-top={2.6} shadow-camera-bottom={-1.2} shadow-camera-near={1} shadow-camera-far={14} shadow-normalBias={.025} shadow-radius={4} />
    {/* Low, from behind: it edges the rider in gold and barely touches the floor. */}
    <directionalLight position={[2.8, .7, -3.6]} intensity={1.5} color="#f0c93a" />
    <directionalLight position={[3.5, 1.6, 2.5]} intensity={.35} color="#9fb6d6" />
    <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
      <planeGeometry args={[16, 16]} />
      <meshStandardMaterial map={floor} roughness={.92} metalness={0} />
    </mesh>
    {/* The floor goes on past the grid, into the fog: no edge to see. */}
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -.002, 0]}>
      <planeGeometry args={[80, 80]} />
      <meshStandardMaterial color={BACKGROUND} roughness={1} metalness={0} />
    </mesh>
    <Rider appearance={appearance} bikeAppearance={bikeAppearance} />
    <CameraDrift shift={shift} />
  </>;
}
