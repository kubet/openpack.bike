// Low-poly world. Clean sky via scene background + fog, no geometry sky dome.
// This avoids all sphere faceting artifacts and cloud clipping issues.

import { useMemo, useRef, useEffect } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { LowPolyClouds, SkyDome } from "./SkyDome";
import { useGame, liveRef } from "../store";
import { TrackPath } from "../track";
import { Road } from "./Road";
import { Ground } from "./Ground";
import { ChunkedTerrain } from "./ChunkedTerrain";
import { PolyHavenEnv } from "./PolyHavenEnv";
import { Props } from "./Props";
import { Mountains } from "./Mountains";
import { Water } from "./Water";
import { Bridge } from "./Bridge";
import { Tunnel } from "./Tunnel";
import { RoadsideAssets } from "./RoadsideAssets";
import { Countryside } from "./Countryside";
import { Boats } from "./Boats";
import { getMap, getRealTerrain } from "../mapClient";
import { RealHorizon, HORIZON_FAR } from "./RealHorizon";
import { FarLandmarks } from "./FarLandmarks";
import { sunElevation } from "./rideSun";
import { useLiteRendering } from "../renderQuality";
import { AssetBoundary } from "./AssetBoundary";
import { WORLD_PRESETS, type WorldName, type ShaderLookName } from "@terrain";
import { RainParticles } from "./RainParticles";
import { SnowParticles } from "./SnowParticles";
import { ScreenEffects } from "./ScreenEffects";
import { DustClouds } from "./DustClouds";
import { FinishLineBurst } from "./FinishLineBurst";
import { SetPieces } from "./SetPieces";
import { Crowds } from "./Crowds";
import { useIsEffectEnabled } from "../effectToggles";

export function World({ track }: { track: TrackPath }) {
  const map = getMap();
  const worldName = map.meta.world as WorldName | undefined;
  const hasWorld = !!(worldName && WORLD_PRESETS[worldName]);
  const lookName = (hasWorld ? WORLD_PRESETS[worldName!].shader : "alpine_clear") as ShaderLookName;
  // Subscribe to the reactive effect-toggle store so flipping a chip in the
  // perf panel unmounts the gated component (and stops its useFrame work).
  const fxWeather = useIsEffectEnabled("weatherParticles");
  const fxDust = useIsEffectEnabled("dustClouds");
  const fxFinish = useIsEffectEnabled("finishLineBurst");
  const fxShake = useIsEffectEnabled("screenShake");
  return (
    <>
      <Atmosphere lookName={lookName} />
      <Sun track={track} />
      <AssetBoundary name="environment light" fallback={null}><PolyHavenEnv /></AssetBoundary>
      {!hasWorld && <Ground track={track} />}
      <ChunkedTerrain />
      <RealHorizon />
      <FarLandmarks />
      {!hasWorld && <Water />}
      <Bridge />
      <Tunnel track={track} />
      <Road track={track} />
      <Crowds track={track} />
      <SetPieces track={track} />
      {!hasWorld && <Props track={track} />}
      {!hasWorld && <RoadsideAssets track={track} />}
      {!hasWorld && <Countryside track={track} />}
      {!hasWorld && <Boats track={track} />}
      {!hasWorld && <Mountains />}
      {fxWeather && <RainParticles track={track} />}
      {fxWeather && <SnowParticles track={track} />}
      {fxDust && <DustClouds track={track} />}
      {fxFinish && <FinishLineBurst track={track} />}
      {fxShake && <ScreenEffects />}
    </>
  );
}

// Sun direction in world space. Canonical source lives in atmosphericFog —
// re-exported here for downstream consumers.
export { SUN_DIR } from "./atmosphericFog";
import { SUN_DIR } from "./atmosphericFog";

// Sky per look: `fog` is also the sky's horizon colour, so distant land meets the sky seamlessly.
const SKY_PALETTES: Record<ShaderLookName, { color: number; fog: number; fogDensity: number; zenith: number; clouds: number; cloudCover: number }> = {
  alpine_clear:    { color: 0x87ceeb, fog: 0xa9cbea, fogDensity: 0.0012, zenith: 0x1f64c8, clouds: 0xffffff, cloudCover: .35 },
  alpine_storm:    { color: 0x5a6a7a, fog: 0x7a8a9a, fogDensity: 0.0020, zenith: 0x46525e, clouds: 0x9aa3ac, cloudCover: .8 },
  desert_noon:     { color: 0x87ceeb, fog: 0xd4c4a4, fogDensity: 0.0010, zenith: 0x3c7cc8, clouds: 0xffffff, cloudCover: .15 },
  desert_sunset:   { color: 0xffa070, fog: 0xc48460, fogDensity: 0.0015, zenith: 0x3e4c86, clouds: 0xffc49a, cloudCover: .3 },
  lunar_cold:      { color: 0x0a0c14, fog: 0x1a1c24, fogDensity: 0.0030, zenith: 0x05060a, clouds: 0x2a2c34, cloudCover: 0 },
  volcanic_ash:    { color: 0x5a3a32, fog: 0x8a5a4a, fogDensity: 0.0025, zenith: 0x3a2a28, clouds: 0x6a5a55, cloudCover: .5 },
  pastel_painterly:{ color: 0xb8d0e8, fog: 0xd0e0f0, fogDensity: 0.0012, zenith: 0x6f9fd6, clouds: 0xffffff, cloudCover: .4 },
};

function Atmosphere({ lookName }: { lookName: ShaderLookName }) {
  const { scene } = useThree();
  const palette = SKY_PALETTES[lookName] ?? SKY_PALETTES.alpine_clear;
  const weather = useGame((s) => s.weather);

  useEffect(() => {
    const fogColor = new THREE.Color(fogHex(palette.fog, weather));

    const fogMult = (weather === "rain" || weather === "rainy") ? 1.5 : (weather === "snow" || weather === "snowy") ? 1.3 : 1;
    // Real terrain shows the distant landscape: haze deepens with distance instead of a fog wall.
    scene.fog = getRealTerrain()
      ? new THREE.Fog(fogColor, 300, HORIZON_FAR / fogMult)
      : new THREE.FogExp2(fogColor, palette.fogDensity * fogMult);
    return () => { scene.fog = null; };
  }, [scene, palette.fog, palette.fogDensity, weather]);

  return <>
    <SkyDome colors={{ zenith: palette.zenith, horizon: fogHex(palette.fog, weather), clouds: palette.clouds, cloudCover: palette.cloudCover }} sun={SUN_DIR} />
    <LowPolyClouds color={palette.clouds} cover={weather === "overcast" || weather === "rain" || weather === "rainy" ? Math.max(.7, palette.cloudCover) : palette.cloudCover} />
  </>;
}

/** The fog colour for a look and weather: also the sky's horizon colour. */
function fogHex(base: number, weather: string | undefined): number {
  const fogColor = new THREE.Color(base);
  if (weather === "rain" || weather === "rainy") fogColor.lerp(new THREE.Color(0x3a4a5a), 0.3);
  else if (weather === "wind" || weather === "windy") fogColor.lerp(new THREE.Color(0x9aaab0), 0.15);
  else if (weather === "overcast") fogColor.lerp(new THREE.Color(0x7a8a9a), 0.25);
  else if (weather === "snow" || weather === "snowy") fogColor.lerp(new THREE.Color(0xd0d8e0), 0.35);
  return fogColor.getHex();
}


function Sun({ track }: { track: TrackPath }) {
  const real = !!getRealTerrain();
  // Lighter rendering: no shadow map (the contact blob under each rider stays).
  const lite = useLiteRendering();
  const gl = useThree(s => s.gl), scene = useThree(s => s.scene);
  useEffect(() => {
    if (gl.shadowMap.enabled === !lite) return;
    gl.shadowMap.enabled = !lite; gl.shadowMap.needsUpdate = true;
    // Programs are compiled with or without shadow sampling: rebuild them for the new setting.
    scene.traverse(o => { const m = (o as THREE.Mesh).material; if (m) (Array.isArray(m) ? m : [m]).forEach(x => { x.needsUpdate = true; }); });
  }, [gl, scene, lite]);
  // Low sun (a recorded morning or evening ride): warmer and a little softer.
  const low = THREE.MathUtils.clamp((20 - sunElevation()) / 13, 0, 1);
  const sunColor = useMemo(() => new THREE.Color(real ? 0xffd9a8 : 0xffd089).lerp(new THREE.Color(0xffb36b), low * .75), [real, low]);
  const sunPos = useMemo(() => SUN_DIR.clone().multiplyScalar(260), []);
  const lightRef = useRef<THREE.DirectionalLight>(null);
  const targetRef = useRef<THREE.Object3D>(null);

  // Move the shadow camera with the rider. Without this, the directional
  // light target is pinned at world origin and the shadow only renders for
  // objects within a 160 m box of (0,0,0) — past ~160 m down the road the
  // rider has no directional shadow at all. Tightening the frustum (80 m
  // half-extent) also gives sharper shadows in the area you actually see.
  useFrame(() => {
    const t = targetRef.current;
    const l = lightRef.current;
    if (!t || !l) return;
    // Read rider arc-length / lateral from the imperative liveRef so this
    // doesn't trigger a re-render every frame.
    track.positionAt(TMP_SHADOW_TARGET, liveRef.myS, liveRef.myLat);
    t.position.copy(TMP_SHADOW_TARGET);
    t.updateMatrixWorld();
    l.position.set(
      TMP_SHADOW_TARGET.x + sunPos.x,
      TMP_SHADOW_TARGET.y + sunPos.y,
      TMP_SHADOW_TARGET.z + sunPos.z
    );
  });

  return (
    <>
      {/* Cool sky fill from above, warm bounce from below: shadows read blue, as under a clear sky.
          Strong enough that shaded walls keep their colour (the reference shots: shade about 0.6
          of sunlit, frame p10/p50 ≈ 0.25/0.42); weaker fill turned shaded brick near-black maroon. */}
      <ambientLight intensity={0.75} color={0xbcd0ec} />
      <hemisphereLight args={[0xd0e3ff, 0xa08a6a, 1.25]} />
      <directionalLight
        ref={lightRef}
        intensity={2.7 - low * .5}
        // Real places keep neutral greys (pavements, concrete, walls); stylized worlds keep the golden sun.
        color={sunColor}
        position={[sunPos.x, sunPos.y, sunPos.z]}
        castShadow={!lite}
        // 1024² + 80 m half-extent: 4× cheaper than 2048² and shadows are
        // actually SHARPER per-pixel since the frustum is now half as wide.
        shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-80}
        shadow-camera-right={80}
        shadow-camera-top={80}
        shadow-camera-bottom={-80}
        shadow-camera-near={50}
        shadow-camera-far={600}
        shadow-bias={-0.0005}
        shadow-normalBias={0.04}
        target={targetRef.current ?? undefined}
      />
      <object3D ref={targetRef} />
      <directionalLight
        intensity={0.3}
        color={0x88a8d4}
        position={[-sunPos.x * 0.6, 80, -sunPos.z * 0.6]}
      />
    </>
  );
}

const TMP_SHADOW_TARGET = new THREE.Vector3();

