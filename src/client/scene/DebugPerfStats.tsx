// Full-frame telemetry, including all composer passes and shadow draws.
import { useGame } from "../store";
import { useLayoutEffect, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { perfRef, pushFrameMs, readPerfSnapshot } from "../perfRef";
import { getTraceEvents } from "../perfTrace";
import { getTrack } from "../mapClient";
import { liveRef } from "../store";
import {useControllers,heldControllerActions} from "../ble/controllers";
import {useSensors} from "../ble/state";
import { renderCell } from "./renderOrigin";
import { useWorkout } from "../workoutPlayer";
import { debugParam } from "../debugTools";

interface FrameMeasurement {
  ms: number;
  cpuMs: number;
  renderMs: number;
  gpuMs: number | null;
  draws: number;
  triangles: number;
  dpr:number;
}
interface ProfileApi {
  start(): void;
  stop(): FrameMeasurement[];
  snapshot: typeof readPerfSnapshot;
  events(): ReturnType<typeof getTraceEvents>;
  setPower(watts: number | null): void;
  teleport(metres: number): void;
  /** Moves the workout under way to `seconds` from its start (a profiling run checks its cues). */
  workoutAt(seconds: number): void;
  /** Inspection camera around the rider (profile mode only); null returns to the chase camera. */
  orbit(view: { yaw: number; pitch: number; distance: number } | null): void;
  /** The live scene graph, for inspection scripts (lights, materials). */
  scene(): THREE.Scene;
  /** Where the camera is and a point 50 m ahead of it, to pin the current view with `look`. */
  camera(): { position: [number, number, number]; target: [number, number, number] } | null;
  /** The ride's centre line at the rider and its direction (world metres), to aim `look`. */
  pos(): { x: number; y: number; z: number; dx: number; dz: number; s: number };
  /** Inspection camera fixed at `from` looking at `to` (world metres; profile mode only). */
  look(from: [number, number, number], to: [number, number, number]): void;
  /** Show or hide scene objects whose name starts with a prefix (visual inspection). */
  layer(prefix: string, visible: boolean): number;
  sceneStats(): object;
  terrainAt(x:number,z:number):{height:number;source:string}|null;
  /** Every visible mesh a vertical ray at (x, z) hits, top first: what covers what. */
  probe(x:number,z:number):{name:string;y:number}[];
  /** Hide (or show) the nth visible mesh anywhere in the scene, for bisecting a stray shape. */
  meshes():{i:number;name:string;path:string;triangles:number;visible:boolean}[];
  showMesh(i:number,visible:boolean):void;
  /** Props (instanced "World …" meshes) within `radius` m of the rider whose base floats more
   *  than 5 cm above the surface under it: counts by kind and the worst few. */
  floaters(radius?:number):{checked:number;floating:number;byKind:Record<string,number>;worst:{kind:string;gap:number;x:number;z:number}[]};
  /** Meshes under a screen point (CSS pixels), nearest first. */
  pick(x:number,y:number):{name:string;path:string;distance:number;point:number[]}[];
  riderPose():object|null;
  controllerState():object;
  /** Grid of the render origin in metres (0: draw in world coordinates; see renderOrigin.ts). */
  renderCell(metres:number):void;
}
declare global { interface Window { __openpackProfile?: ProfileApi } }

export function DebugPerfStats() {
  const { gl, scene } = useThree();
  const cameraRef = useRef<THREE.Camera>(null!);
  useFrame(({ camera }) => { cameraRef.current = camera; });
  const timing = useRef({ start: 0, render: 0, open: false, dt: 0, target:[0,0] });
  const capture = useRef<FrameMeasurement[] | null>(null);
  const gpu = useRef<{ context: WebGL2RenderingContext; extension: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }; active: WebGLQuery | null; pending: WebGLQuery[] } | null>(null);

  useLayoutEffect(() => {
    const originalRender = gl.render;
    const autoReset = gl.info.autoReset;
    gl.info.autoReset = false;
    const profiling = debugParam("profile");
    const context = gl.getContext() as WebGL2RenderingContext;
    const extension = profiling ? context.getExtension("EXT_disjoint_timer_query_webgl2") : null;
    if (extension) gpu.current = { context, extension, active: null, pending: [] };
    gl.render = function (root, camera) {
      const t = timing.current;
      if (!t.open) return originalRender.call(gl, root, camera);
      if(t.render===0){const target=gl.getRenderTarget();t.target[0]=target?.width??gl.domElement.width;t.target[1]=target?.height??gl.domElement.height;}
      const query = gpu.current;
      if (query && !query.active && query.pending.length < 4) {
        query.active = context.createQuery();
        if (query.active) context.beginQuery(query.extension.TIME_ELAPSED_EXT, query.active);
      }
      const start = performance.now();
      try { return originalRender.call(gl, root, camera); }
      finally { t.render += performance.now() - start; }
    };
    const api: ProfileApi = {
      start: () => { capture.current = []; },
      stop: () => { const result = capture.current ?? []; capture.current = null; return result; },
      snapshot: readPerfSnapshot,
      events: () => getTraceEvents().slice(),
      setPower: (watts) => { liveRef.wattOverride = watts; },
      renderCell: (metres) => { renderCell.value = metres; },
      controllerState:()=>{const c=useControllers.getState(),s=useSensors.getState();return {now:performance.now(),lastAction:c.lastAction,gear:s.gear,testing:c.testing,repeatNavigation:c.repeatNavigation,held:[...heldControllerActions()],entries:c.entries,focus:document.activeElement?.getAttribute("aria-label")??document.activeElement?.tagName,control:{preference:s.controlPreference,mode:s.controlMode,status:s.resistance,live:s.controlLive}};},
      teleport: (metres) => { liveRef.teleportS = metres; },
      workoutAt: (seconds) => { useWorkout.setState({ elapsed: Math.max(0, seconds) }); },
      layer: (prefix, visible) => { let count = 0; scene.traverse(object => { if (object.name.startsWith(prefix)) { object.visible = visible; count++; } }); return count; },
      scene: () => scene,
      camera: () => { const c = cameraRef.current; if (!c) return null; const d = c.getWorldDirection(new THREE.Vector3()); return { position: c.position.toArray() as [number, number, number], target: c.position.clone().addScaledVector(d, 50).toArray() as [number, number, number] }; },
      pos: () => { const track = getTrack(), p = track.positionAt(new THREE.Vector3(), liveRef.myS, 0), d = track.tangentAt(new THREE.Vector3(), liveRef.myS); return { x: p.x, y: p.y, z: p.z, dx: d.x, dz: d.z, s: liveRef.myS }; },
      look: (from, to) => { liveRef.debugLook = [...from, ...to]; useGame.setState({ debugOrbit: true }); },
      orbit: (view) => {
        liveRef.debugLook = null;
        if (!view) { useGame.setState({ debugOrbit: false }); return; }
        useGame.setState({ debugOrbit: true });
        requestAnimationFrame(() => { liveRef.orbitYaw = view.yaw; liveRef.orbitPitch = view.pitch; liveRef.orbitDist = view.distance; });
      },
      riderPose:()=>{
        let root:THREE.Object3D|undefined;scene.traverse(object=>{if(object.userData.localRider)root=object;});if(!root)return null;
        root.updateMatrixWorld(true);const points:Record<string,number[]>={};
        root.traverse(object=>{const name=object.name.replace(/[^a-z0-9]/gi,"").toLowerCase();if(name==="footl"||name==="footr")points[name]=root!.worldToLocal(object.getWorldPosition(new THREE.Vector3())).toArray();});
        // Where the rendered rider is across the road, from world geometry alone (not the lateral
        // sign convention): metres right of the centre line, looking along the direction of travel.
        const track=getTrack(),centre=track.positionAt(new THREE.Vector3(),liveRef.myS,0),dir=track.tangentAt(new THREE.Vector3(),liveRef.myS),at=root.getWorldPosition(new THREE.Vector3());
        const rightOfCentre=((at.x-centre.x)*-dir.z+(at.z-centre.z)*dir.x)/(Math.hypot(dir.x,dir.z)||1);
        return {rightOfCentre,phase:liveRef.riderPhase,standing:liveRef.riderStanding,drops:liveRef.riderDrops,cadence:liveRef.riderCadence,power:liveRef.myPower,source:liveRef.inputSource,signal:liveRef.inputSignal,s:liveRef.myS,lat:liveRef.myLat,speedMps:liveRef.myV,brake:liveRef.brake,steer:liveRef.steer,points};
      },
      terrainAt:(x,z)=>{
        let result:{height:number;source:string}|null=null;
        if(!Number.isFinite(x)||!Number.isFinite(z))return null;
        scene.traverse(object=>{
          const mesh=object as THREE.Mesh,c=mesh.userData.terrainChunk;
          if(result||!mesh.isMesh||!c||x<c.cx*c.size||x>=(c.cx+1)*c.size||z<c.cz*c.size||z>=(c.cz+1)*c.size)return;
          const gx=(x-c.cx*c.size)/c.size*c.resolution,gz=(z-c.cz*c.size)/c.size*c.resolution,ix=Math.floor(gx),iz=Math.floor(gz),u=gx-ix,v=gz-iz;
          const p=mesh.geometry.attributes.position,a=iz*(c.resolution+1)+ix,b=a+1,d=a+c.resolution+1,e=d+1;
          const height=u+v<=1?p.getY(a)+(p.getY(b)-p.getY(a))*u+(p.getY(d)-p.getY(a))*v:p.getY(e)+(p.getY(d)-p.getY(e))*(1-u)+(p.getY(b)-p.getY(e))*(1-v);
          result={height,source:mesh.userData.terrainSource};
        });return result;
      },
      probe:(x,z)=>{
        const ray=new THREE.Raycaster(new THREE.Vector3(x,1e4,z),new THREE.Vector3(0,-1,0));
        return ray.intersectObjects(scene.children,true).filter(hit=>{for(let o:THREE.Object3D|null=hit.object;o;o=o.parent)if(!o.visible)return false;return true;})
          .map(hit=>({name:hit.object.name||hit.object.parent?.name||hit.object.type,y:Math.round(hit.point.y*1000)/1000}));
      },
      meshes:()=>{const out:{i:number;name:string;path:string;triangles:number;visible:boolean}[]=[];let i=0;scene.traverse(o=>{const m=o as THREE.Mesh;if(!m.isMesh)return;const path:string[]=[];let visible=true;for(let p:THREE.Object3D|null=o;p&&p!==scene;p=p.parent){path.unshift(p.name||p.type);visible&&=p.visible;}out.push({i:i++,name:m.name,path:path.join("/"),triangles:(m.geometry.index?.count??m.geometry.attributes.position?.count??0)/3,visible});});return out;},
      floaters:(radius=180)=>{
        const rider=new THREE.Vector3(),surfaces:THREE.Object3D[]=[],props:THREE.InstancedMesh[]=[];
        getTrack().positionAt(rider,liveRef.myS,liveRef.myLat);
        scene.traverse(o=>{const m=o as THREE.Mesh;if(!m.isMesh)return;if((m as THREE.InstancedMesh).isInstancedMesh&&/^World /.test(m.name)&&!/ far$/.test(m.name))props.push(m as THREE.InstancedMesh);else if(/^(Terrain|Mapped sidewalks|Mapped roads|Road asphalt|Road edges)/.test(m.name))surfaces.push(m);});
        const ray=new THREE.Raycaster(),matrix=new THREE.Matrix4(),p=new THREE.Vector3(),down=new THREE.Vector3(0,-1,0);let checked=0,floating=0;const byKind:Record<string,number>={},worst:{kind:string;gap:number;x:number;z:number}[]=[];
        for(const mesh of props){
          let visible=true;for(let o:THREE.Object3D|null=mesh;o;o=o.parent)visible&&=o.visible;if(!visible)continue;
          mesh.updateMatrixWorld(true);
          for(let i=0;i<mesh.count;i++){
            mesh.getMatrixAt(i,matrix);p.setFromMatrixPosition(matrix).applyMatrix4(mesh.matrixWorld);
            if(Math.hypot(p.x-rider.x,p.z-rider.z)>radius)continue;
            ray.set(new THREE.Vector3(p.x,p.y+30,p.z),down);const hit=ray.intersectObjects(surfaces,false)[0];if(!hit)continue;
            checked++;const gap=p.y-hit.point.y,kind=mesh.name.replace(/^World | near$/g,"");
            if(gap>.05){floating++;byKind[kind]=(byKind[kind]??0)+1;worst.push({kind,gap:Math.round(gap*100)/100,x:Math.round(p.x),z:Math.round(p.z)});}
          }
        }
        return {checked,floating,byKind,worst:worst.sort((a,b)=>b.gap-a.gap).slice(0,8)};
      },
      pick:(x,y)=>{
        const rect=gl.domElement.getBoundingClientRect(),ray=new THREE.Raycaster();
        ray.setFromCamera(new THREE.Vector2((x-rect.left)/rect.width*2-1,-((y-rect.top)/rect.height)*2+1),cameraRef.current);
        return ray.intersectObjects(scene.children,true).filter(hit=>{for(let o:THREE.Object3D|null=hit.object;o;o=o.parent)if(!o.visible)return false;return true;}).slice(0,6).map(hit=>{
          const path:string[]=[];for(let p:THREE.Object3D|null=hit.object;p&&p!==scene;p=p.parent)path.unshift(p.name||p.type);
          return {name:hit.object.name,path:path.join("/"),distance:Math.round(hit.distance*100)/100,point:hit.point.toArray()};});
      },
      showMesh:(target,visible)=>{let i=0;scene.traverse(o=>{if((o as THREE.Mesh).isMesh){if(i===target)o.visible=visible;i++;}});},
      sceneStats: () => {
        const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>();
        const heavy: { name: string; triangles: number; instances: number; shadows: boolean }[] = [];
        let meshes = 0, instances = 0, skinned = 0;
        const terrainSources:Record<string,number>={},bridges:object[]=[];
        // Terrain chunks with streets painted into the ground (street coverage in the mask's alpha).
        let streetChunks=0;
        scene.traverse((object) => {
          if(object.userData.span)bridges.push(object.userData.span);
          const mesh = object as THREE.Mesh;
          if (!mesh.isMesh) return;
          const mask=(mesh.material as THREE.Material).userData?.roadMask as THREE.DataTexture|undefined,data=mask?.image.data as Uint8Array|undefined;
          if(data)for(let i=3;i<data.length;i+=4)if(data[i]>127){streetChunks++;break;}
          if(mesh.userData.terrainSource)terrainSources[mesh.userData.terrainSource]=(terrainSources[mesh.userData.terrainSource]??0)+1;
          meshes++; geometries.add(mesh.geometry);
          (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach(material => materials.add(material));
          const count = (mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh).count : 1;
          instances += count;
          if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) skinned++;
          heavy.push({ name: mesh.name || mesh.parent?.name || "unnamed", triangles: (mesh.geometry.index?.count ?? mesh.geometry.attributes.position?.count ?? 0) / 3 * count, instances: count, shadows: mesh.castShadow });
        });
        // Where the objects live: meshes and matrix-updated objects per top-level scene child.
        const groups: Record<string, { meshes: number; objects: number; autoMatrix: number; shadow: number }> = {};
        // Unnamed wrapper groups are looked through, so the keys are the meaningful layers.
        const visit = (node: THREE.Object3D, depth: number) => {
          if (!node.name && depth < 3 && node.children.length && !(node as THREE.Mesh).isMesh) { for (const c of node.children) visit(c, depth + 1); return; }
          const key = (node.name || node.type).replace(/[-\d.,]+$/, "").trim();
          const g = groups[key] ??= { meshes: 0, objects: 0, autoMatrix: 0, shadow: 0 };
          node.traverse(o => { g.objects++; if (o.matrixAutoUpdate) g.autoMatrix++; if ((o as THREE.Mesh).isMesh) { g.meshes++; if (o.castShadow) g.shadow++; } });
        };
        for (const child of scene.children) visit(child, 0);
        return { meshes, instances, skinned, terrainSources,bridges,streetChunks,geometries: geometries.size, materials: materials.size, pixelRatio:gl.getPixelRatio(), renderTargetSize:[...timing.current.target], heaviest: heavy.sort((a,b) => b.triangles-a.triangles).slice(0,25), groups };
      },
    };
    if (profiling) window.__openpackProfile = api;
    return () => {
      gl.render = originalRender; gl.info.autoReset = autoReset;
      if (window.__openpackProfile === api) delete window.__openpackProfile;
      const query = gpu.current;
      if (query) {
        if (query.active) { context.endQuery(query.extension.TIME_ELAPSED_EXT); context.deleteQuery(query.active); }
        query.pending.forEach(q => context.deleteQuery(q));
      }
      gpu.current = null; capture.current = null;
    };
  }, [gl, scene]);

  useFrame((_state, dt) => {
    const t = timing.current;
    t.start = performance.now(); t.render = 0; t.open = true; t.dt = dt * 1000;
    pushFrameMs(t.dt);
    gl.info.reset();
  }, -1000);

  // Effects renders at priority 1; read/reset only once around the whole frame.
  useFrame(() => {
    const t = timing.current; t.open = false;
    perfRef.cpuFrameMs = performance.now() - t.start;
    perfRef.renderCpuMs = t.render;
    const query = gpu.current;
    if (query) {
      const { context, extension } = query;
      if (query.active) { context.endQuery(extension.TIME_ELAPSED_EXT); query.pending.push(query.active); query.active = null; }
      const disjoint = context.getParameter(extension.GPU_DISJOINT_EXT);
      while (query.pending.length && context.getQueryParameter(query.pending[0], context.QUERY_RESULT_AVAILABLE)) {
        const q = query.pending.shift()!;
        if (!disjoint) perfRef.gpuMs = context.getQueryParameter(q, context.QUERY_RESULT) / 1e6;
        context.deleteQuery(q);
      }
    }
    const info = gl.info;
    perfRef.drawCalls = info.render.calls; perfRef.triangles = info.render.triangles;
    perfRef.lines = info.render.lines; perfRef.points = info.render.points;
    perfRef.geometries = info.memory.geometries; perfRef.textures = info.memory.textures;
    perfRef.programs = info.programs?.length ?? 0;
    if (capture.current && capture.current.length < 12000) capture.current.push({ ms: t.dt, cpuMs: perfRef.cpuFrameMs,
      renderMs: t.render, gpuMs: perfRef.gpuMs, draws: info.render.calls, triangles: info.render.triangles, dpr:gl.getPixelRatio() });
  }, 2);
  return null;
}
