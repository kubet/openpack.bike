import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Logo } from "../ui/Logo";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Html, OrbitControls, useGLTF } from "@react-three/drei";
import * as THREE from "three";
import { buildCyclistInstance, CYCLIST_GLTF_URL } from "../scene/cyclistModel";
import { CyclistAnimator, type CyclingAnimationSample, type CyclingPosture } from "../scene/cyclistAnimation";
import { APPEARANCE_PRESETS, type CyclistAppearance } from "@shared/appearance";
import { useGame } from "../store";
import { AppearanceControls } from "../ui/AppearanceControls";
import { applyCyclistAppearance } from "../scene/cyclistAppearance";
import { useAppearanceTextures } from "../scene/useAppearanceTextures";
import { BIKE_APPEARANCE_PRESETS, DEFAULT_BIKE_APPEARANCE, type BikeAppearance } from "@shared/bikeAppearance";
import { useBikeAppearance } from "../scene/useBikeAppearance";
import { BikeAppearanceControls } from "../ui/BikeAppearanceControls";

interface Settings {
  posture: CyclingPosture;
  power: number;
  cadence: number;
  speed: number;
  autoCadence: boolean;
  paused: boolean;
  inspectionPhase: number | null;
}
type View = "quarter" | "side" | "front" | "head" | "saddle" | "knee" | "shoulders" | "bike";

/** Uses the same asset, cloning helper and animation controller as /play. */
export function AnimationLab() {
  const [settings, setSettings] = useState<Settings>({ posture: "seated", power: 200, cadence: 90, speed: 8, autoCadence: true, paused: false, inspectionPhase: null });
  const [view, setView] = useState<View>(()=>new URLSearchParams(location.search).get("tab")==="bike"?"bike":"quarter");
  const [sample, setSample] = useState<CyclingAnimationSample | null>(null);
  const [tab, setTab] = useState<"motion" | "appearance" | "bike">(() => {const tab=new URLSearchParams(location.search).get("tab");return tab==="appearance"||tab==="bike"?tab:"motion";});
  const [compare, setCompare] = useState(false);
  const [isolateBike,setIsolateBike]=useState(true);
  const comparing=compare && tab!=="bike";
  const appearance = useGame((state) => state.myAppearance);
  const setAppearance = useGame((state) => state.setAppearance);
  const bikeAppearance=useGame(state=>state.myBikeAppearance);
  const setBikeAppearance=useGame(state=>state.setBikeAppearance);
  const change = <K extends keyof Settings>(key: K, value: Settings[K]) => setSettings((old) => ({ ...old, [key]: value }));
  return (
    <main className="animation-lab">
      <header><Link to="/" className="logo" aria-label="OpenPack home"><Logo height={18} /></Link><span className="op-mono">CYCLIST / ANIMATION LAB</span><Link to="/">Ride →</Link></header>
      <div className="animation-lab-layout">
        <aside>
          <div className="animation-lab-tabs" role="tablist" aria-label="Rider studio controls">
            <button role="tab" aria-selected={tab === "motion"} onClick={() => setTab("motion")}>Motion</button>
            <button role="tab" aria-selected={tab === "appearance"} onClick={() => setTab("appearance")}>Kit & colours</button>
            <button role="tab" aria-selected={tab === "bike"} onClick={() => {setTab("bike");setView("bike");}}>Bike</button>
          </div>
          <div hidden={tab !== "motion"}>
          <p className="op-mono animation-lab-eyebrow">01 / POSTURE</p>
          <h1>One rider.<br />One pedal clock.</h1>
          <p>Switch at any point in the stroke. The feet stay on the pedals as the rider stands, takes the drops or raises both arms.</p>
          <div className="animation-lab-states">
            {(["seated", "standing", "drops", "victory", "auto"] as const).map((posture) => (
              <button key={posture} aria-pressed={settings.posture === posture} onClick={() => change("posture", posture)}>
                <strong>{posture === "auto" ? "Auto · power driven" : posture}</strong>
                <small>{({ seated: "Race position on the hoods", standing: "Out-of-saddle effort", drops: "Descending tuck", victory: "Seated, arms raised", auto: "Stand ≥330 W · drops downhill" })[posture]}</small>
              </button>
            ))}
          </div>
          <p className="op-mono animation-lab-eyebrow">02 / MOTION</p>
          <label className="animation-lab-range">Power <output>{settings.power} W</output>
            <input aria-label="Power" type="range" min={0} max={1000} step={10} value={settings.power} onChange={(e) => change("power", Number(e.target.value))} />
          </label>
          <label className="animation-lab-check"><input type="checkbox" checked={settings.autoCadence} onChange={(e) => change("autoCadence", e.target.checked)} /> Cadence from power</label>
          <label className="animation-lab-range">Cadence <output>{settings.autoCadence ? "auto" : `${settings.cadence} rpm`}</output>
            <input aria-label="Cadence" type="range" min={0} max={140} value={settings.cadence} disabled={settings.autoCadence} onChange={(e) => change("cadence", Number(e.target.value))} />
          </label>
          <label className="animation-lab-range">Road speed <output>{(settings.speed * 3.6).toFixed(0)} km/h</output>
            <input aria-label="Road speed" type="range" min={0} max={20} step={.5} value={settings.speed} onChange={(e) => change("speed", Number(e.target.value))} />
          </label>
          <button className="animation-lab-pause" onClick={() => setSettings((old) => ({ ...old, paused: !old.paused, inspectionPhase: null }))}>{settings.paused ? "Resume" : "Pause"}</button>
          {settings.paused && <label className="animation-lab-range">Crank phase <output>{Math.round((settings.inspectionPhase ?? sample?.phase ?? 0) * 360)}°</output>
            <input aria-label="Crank phase" type="range" min={0} max={1} step={.020833333333333332} value={settings.inspectionPhase ?? sample?.phase ?? 0} onChange={(event) => change("inspectionPhase", Number(event.target.value))} />
          </label>}
          <p className="animation-lab-note">In the game: power selects the riding pose. Press <kbd>V</kbd> for a 3.5-second victory; peers see it too.</p>
          </div>
          <div hidden={tab !== "appearance"}>
            <p className="op-mono animation-lab-eyebrow">03 / RIDER IDENTITY</p>
            <h1>Your colours.<br />Your ride.</h1>
            <p className="appearance-intro">Coordinated race kits, down to the lenses. Pick a look, then make each part your own.</p>
            <AppearanceControls value={appearance} onChange={setAppearance} />
            <label className="animation-lab-check appearance-compare"><input type="checkbox" checked={compare} onChange={(event) => setCompare(event.target.checked)} /> Compare three riders</label>
            <p className="appearance-intro">Your rider is in the centre. The two teammates keep their own colours.</p>
          </div>
          {tab==="bike" && <div>
            <p className="op-mono animation-lab-eyebrow">04 / BICYCLE IDENTITY</p>
            <h1>Paint your<br/>own machine.</h1>
            <p>Clean enamel, tube-placed graphics and exposed composite. Choose a colourway, then tune the finish.</p>
            <label className="animation-lab-check"><input type="checkbox" checked={isolateBike} onChange={event=>setIsolateBike(event.target.checked)}/> Isolate bicycle</label>
            <BikeAppearanceControls value={bikeAppearance} onChange={setBikeAppearance} />
          </div>}
        </aside>
        <section className="animation-lab-stage" aria-label="Live cyclist preview">
          <Canvas shadows camera={{ position: [4.8, 3.2, 5.8], fov: 42 }} dpr={[1, 1.5]}>
            <color attach="background" args={["#dfe5e9"]} />
            <hemisphereLight args={["#ffffff", "#9daab5", 2]} />
            <directionalLight position={[3, 7, 4]} intensity={3} castShadow shadow-mapSize={[2048, 2048]} shadow-camera-left={-4} shadow-camera-right={4} shadow-camera-top={5} shadow-camera-bottom={-4} shadow-normalBias={.02} />
            <directionalLight position={[-4, 3, -3]} intensity={1.4} />
            <Suspense fallback={<Html center>Loading cyclist…</Html>}>
              <PreviewRider settings={settings} appearance={appearance} bikeAppearance={bikeAppearance} hideRider={tab==="bike"&&isolateBike} onSample={setSample} />
              {comparing && <>
                <group position={[-2.8, 0, 0]}><PreviewRider settings={settings} appearance={APPEARANCE_PRESETS[1].colors} bikeAppearance={BIKE_APPEARANCE_PRESETS[4].style} initialPhase={.25} /></group>
                <group position={[2.8, 0, 0]}><PreviewRider settings={settings} appearance={APPEARANCE_PRESETS[4].colors} bikeAppearance={BIKE_APPEARANCE_PRESETS[2].style} initialPhase={.6} /></group>
              </>}
            </Suspense>
            <mesh receiveShadow rotation={[-Math.PI / 2, 0, 0]} position={[0, -.005, 0]}>
              <planeGeometry args={[200, 200]} /><meshStandardMaterial color="#dfe5e9" roughness={1} />
            </mesh>
            <PreviewCamera view={view} compare={comparing} isolated={tab==="bike"&&isolateBike} />
          </Canvas>
          <div className="animation-lab-views">{(["quarter", "side", "front", "head", "saddle", "knee", "shoulders", "bike"] as const).map((angle) => <button key={angle} disabled={!sample} aria-pressed={view === angle} onClick={() => { setView(angle); if (angle !== "quarter" && angle !== "side" && angle !== "front") setCompare(false); }}>{angle === "quarter" ? "¾ view" : angle}</button>)}</div>
          <div className="animation-lab-readout op-mono" data-ready={!!sample} data-posture={sample?.posture} data-phase={sample?.phase} data-standing={sample?.standing} data-victory={sample?.victory} data-drops={sample?.drops}>
            <span>{sample?.posture.toUpperCase() ?? "LOADING"}{settings.paused ? " / PAUSED" : ""}</span>
            <span>{sample?.cadenceRpm.toFixed(0) ?? "—"} RPM</span>
            <span>PHASE {((sample?.phase ?? 0) * 100).toFixed(0)}%</span>
          </div>
        </section>
      </div>
      <footer className="op-mono">50 BONES · SHARED CORRECTIVES · PHASE-MATCHED BLENDING <span>Drag to orbit · Scroll to zoom</span></footer>
    </main>
  );
}

function PreviewRider({ settings, appearance, bikeAppearance=DEFAULT_BIKE_APPEARANCE, hideRider=false, onSample, initialPhase = 0 }: { settings: Settings; appearance: CyclistAppearance; bikeAppearance?:BikeAppearance; hideRider?:boolean; onSample?: (value: CyclingAnimationSample) => void; initialPhase?: number }) {
  const gltf = useGLTF(CYCLIST_GLTF_URL);
  const instance = useMemo(() => buildCyclistInstance(gltf.scene), [gltf.scene]);
  useEffect(() => {
    // Diagnostic A/B view for exported versus true animated face normals.
    if (new URLSearchParams(location.search).get("normals") !== "legacy") return;
    for (const material of instance.allMaterials) if (material.name.includes("| Body |")) {
      material.flatShading = false; material.needsUpdate = true;
    }
  }, [instance]);
  const appearanceTextures = useAppearanceTextures();
  useEffect(() => applyCyclistAppearance(instance, appearance, appearanceTextures), [instance, appearance, appearanceTextures]);
  useBikeAppearance(instance,bikeAppearance);
  useEffect(()=>{
    const originals: {object:THREE.Mesh;visible:boolean}[]=[];
    instance.wrapper.traverse(object=>{
      const mesh=object as THREE.Mesh;if(!mesh.isMesh)return;
      const materials=Array.isArray(mesh.material)?mesh.material:[mesh.material];
      if(!materials.some(material=>material.name.startsWith("Cyclist |")))return;
      originals.push({object:mesh,visible:mesh.visible});mesh.visible=!hideRider;
    });
    return ()=>originals.forEach(({object,visible})=>{object.visible=visible;});
  },[instance,hideRider]);
  const animator = useRef<CyclistAnimator | null>(null);
  const elapsed = useRef(1);
  useEffect(() => {
    const current = new CyclistAnimator(instance.wrapper, gltf.animations, { wheelRadius: instance.wheelRadius, initialPhase });
    animator.current = current;
    return () => { current.dispose(); animator.current = null; };
  }, [instance, gltf.animations, initialPhase]);
  useEffect(() => () => instance.allMaterials.forEach((material) => material.dispose()), [instance]);
  useFrame((_, dt) => {
    if (settings.paused && settings.inspectionPhase != null && animator.current) {
      animator.current.clock.phase = (settings.inspectionPhase + initialPhase) % 1;
    }
    const result = animator.current?.update(settings.paused ? 0 : dt, {
      posture: settings.posture, powerW: settings.power, speedMps: settings.speed,
      cadenceRpm: settings.autoCadence ? undefined : settings.cadence,
    });
    elapsed.current += dt;
    if (result && elapsed.current >= .1) { onSample?.(result); elapsed.current = 0; }
  });
  // The standing rock happens inside the model (the bike rocks under the rider), as in the ride.
  return <primitive object={instance.wrapper} dispose={null} />;
}

function PreviewCamera({ view, compare, isolated }: { view: View; compare: boolean; isolated:boolean }) {
  const { camera, scene } = useThree();
  const [target, setTarget] = useState(() => new THREE.Vector3(0, 1.65, 0));
  useEffect(() => {
    const focus = new THREE.Vector3(0, 1.65, 0);
    if(view==="bike"){
      focus.set(0,.72,0);camera.position.set(...(isolated?[3.15,1.1,2.25]:[3.8,1.2,2.7]) as [number,number,number]);
    } else if (view === "head" || view === "saddle" || view === "knee" || view === "shoulders") {
      scene.updateMatrixWorld(true);
      const names = { head: "Head", saddle: "seat", knee: "LowerLegL", shoulders: "UpperArmL" };
      const object = scene.getObjectByName(names[view]);
      if (!object) return;
      if (view === "head") {
        object.getWorldPosition(focus); focus.y += .15;
        camera.position.copy(focus).add(new THREE.Vector3(1.15, .08, .1));
      } else if (view === "saddle") {
        new THREE.Box3().setFromObject(object).getCenter(focus); focus.y -= .08;
        camera.position.copy(focus).add(new THREE.Vector3(1.1, -.015, -.3));
      } else if (view === "knee") {
        object.getWorldPosition(focus);
        camera.position.copy(focus).add(new THREE.Vector3(.95, .06, -.25));
      } else {
        object.getWorldPosition(focus); focus.x -= .15; focus.y -= .03;
        camera.position.copy(focus).add(new THREE.Vector3(.9, .4, -1.2));
      }
    } else {
      const positions = { quarter: [4.8, 3.2, 5.8], side: [7.2, 2, 0], front: [0, 2.1, 7.2] } as const;
      const position = positions[view];
      camera.position.set(position[0], position[1], position[2]);
    }
    if (compare) { focus.set(0, 1.65, 0); camera.position.set(5.5, 4, 13); }
    camera.lookAt(focus); setTarget(focus);
  }, [camera, scene, view, compare, isolated]);
  return <OrbitControls makeDefault target={target} minDistance={view === "quarter" || view === "side" || view === "front" ? 2.2 : .45} maxDistance={20} maxPolarAngle={Math.PI * .52} />;
}
