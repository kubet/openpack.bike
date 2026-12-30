/** Reusable low-poly silhouettes. Each complete asset is one vertex-coloured draw. */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { ChunkData } from "@terrain";
import { SCATTER_STRIDE, VARIANT_STEP, type WorldAssetKind, type WorldScatterPlan } from "../../terrain/scatter/worldScatter";
import { FURNITURE_SHADOWS, PLANTER_TREE_SOIL, banderaParts, furnitureParts, isFurnitureAsset, tagVariant } from "./streetFurniture";
import { VEGETATION_NEAR_ONLY, VEGETATION_SHADOWS, isVegetationAsset, vegetationParts } from "./vegetationAssets";

const MATERIAL = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
// Foliage lets light through: the shaded side of a crown keeps part of its own colour (a soft
// wrap), so trees stay bright yellow-green against the sky instead of going dark olive.
// The chase camera rides high behind the rider and passes through the crowns of street trees
// that overhang the road: within NEAR_FADE metres of the camera an asset dissolves (a stable
// per-pixel dither), so the lens never shows a crown sliced open or its inside.
const NEAR_FADE = [1.0, 3.0] as const;
MATERIAL.onBeforeCompile = shader => {
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", "#include <common>\nvarying float vNearDist;")
    .replace("#include <project_vertex>", "#include <project_vertex>\n  vNearDist = length(mvPosition.xyz);");
  shader.fragmentShader = shader.fragmentShader
    .replace("#include <common>", "#include <common>\nvarying float vNearDist;")
    .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>
  if (vNearDist < ${NEAR_FADE[1].toFixed(1)}) {
    float keep = smoothstep(${NEAR_FADE[0].toFixed(1)}, ${NEAR_FADE[1].toFixed(1)}, vNearDist);
    if (keep < fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))) discard;
  }`)
    .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\n  totalEmissiveRadiance += diffuseColor.rgb * 0.22;");
  // Variants (`ASSET_VARIANTS`): an instance's tint carries its variant above VARIANT_STEP; the
  // triangles tagged with another variant collapse to a point outside the view (no fragments).
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", "#include <common>\nattribute float variant;")
    .replace("#include <color_vertex>", `#include <color_vertex>
  float shownVariant = 0.0;
  #if defined( USE_INSTANCING_COLOR ) && defined( USE_COLOR )
    shownVariant = floor( instanceColor.r / ${VARIANT_STEP.toFixed(1)} );
    vColor.rgb = color.rgb * ( instanceColor.rgb - shownVariant * ${VARIANT_STEP.toFixed(1)} );
  #endif`)
    .replace("#include <fog_vertex>", "#include <fog_vertex>\n  if ( variant > 0.5 && abs( variant - 1.0 - shownVariant ) > 0.5 ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );");
};
MATERIAL.customProgramCacheKey = () => "world-assets-wrap-fade";
const CACHE = new Map<string,THREE.BufferGeometry>();
function painted(geometry: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const flat=geometry.index?geometry.toNonIndexed():geometry;
  if(flat!==geometry)geometry.dispose();
  flat.deleteAttribute("uv");
  const color=new THREE.Color(hex),values=new Float32Array(flat.attributes.position.count*3);
  for(let i=0;i<values.length;i+=3){values[i]=color.r;values[i+1]=color.g;values[i+2]=color.b;}
  flat.setAttribute("color",new THREE.BufferAttribute(values,3));return flat;
}
/** Foliage: each facet its own tone (±12 %, some a little yellower), so a flat-shaded crown
 *  reads as many leaves catching the light rather than one plastic blob. */
function foliage(geometry: THREE.BufferGeometry, hex: number, seed: number): THREE.BufferGeometry {
  const flat=geometry.index?geometry.toNonIndexed():geometry;
  if(flat!==geometry)geometry.dispose();
  flat.deleteAttribute("uv");
  const base=new THREE.Color(hex),yellow=new THREE.Color(0xc8d64a),c=new THREE.Color(),values=new Float32Array(flat.attributes.position.count*3);
  for(let f=0;f<values.length/9;f++){
    const r=Math.abs(Math.sin((f+1)*12.9898+seed*78.233)*43758.5453)%1,k=.88+r*.24;
    c.copy(base).lerp(yellow,r>.7?(r-.7)*.9:0).multiplyScalar(k);
    for(let v=0;v<3;v++){values[f*9+v*3]=c.r;values[f*9+v*3+1]=c.g;values[f*9+v*3+2]=c.b;}
  }
  flat.setAttribute("color",new THREE.BufferAttribute(values,3));return flat;
}
/** Stone: each facet its own tone (±12 %, some a little warmer), so a flat-shaded rock reads as
 *  the reference's faceted boulders (warm lit tops, cool shaded flanks come from the light). */
function stone(geometry: THREE.BufferGeometry, hex: number, seed: number): THREE.BufferGeometry {
  const flat=geometry.index?geometry.toNonIndexed():geometry;
  if(flat!==geometry)geometry.dispose();
  flat.deleteAttribute("uv");flat.deleteAttribute("normal");flat.computeVertexNormals();
  const base=new THREE.Color(hex),warm=new THREE.Color(0xb59a7c),c=new THREE.Color(),values=new Float32Array(flat.attributes.position.count*3);
  for(let f=0;f<values.length/9;f++){
    const r=Math.abs(Math.sin((f+1)*12.9898+seed*78.233)*43758.5453)%1,k=.88+r*.24;
    c.copy(base).lerp(warm,r>.75?(r-.75)*1.2:0).multiplyScalar(k);
    for(let v=0;v<3;v++){values[f*9+v*3]=c.r;values[f*9+v*3+1]=c.g;values[f*9+v*3+2]=c.b;}
  }
  flat.setAttribute("color",new THREE.BufferAttribute(values,3));return flat;
}
/** A faceted rock from a polyhedron: tipped so no corner points straight up, every corner pushed
 *  in or out (the same corner moves the same way on every face, so no cracks), the base flattened
 *  to sit on the ground; 1 m tall, its footprint in proportion (sx, sz). */
function rock(parts:THREE.BufferGeometry[],geometry:THREE.BufferGeometry,sx:number,sy:number,sz:number,seed:number,hex:number){
  geometry.rotateX(.37+seed*.1);geometry.rotateZ(.21-seed*.05);
  const p=geometry.attributes.position;
  for(let i=0;i<p.count;i++){
    const x=p.getX(i),y=p.getY(i),z=p.getZ(i),n=1+.16*Math.sin(x*5.1+seed)*Math.cos(z*4.3-y*3.7+seed)+.08*Math.sin(y*6.3-x*2.9);
    p.setXYZ(i,x*n*sx,Math.max(-.62,y*n)*sy,z*n*sz);
  }
  geometry.computeBoundingBox();const b=geometry.boundingBox!,k=1/Math.max(1e-3,b.max.y-b.min.y);geometry.translate(0,-b.min.y,0);geometry.scale(k,k,k);
  parts.push(stone(geometry,hex,seed));
}
/** Blades as thin double-sided triangles, dark at the base and light at the tip; `lean` pulls the
 *  tips outward (grass tufts), and a blade with `head` carries a seed head near its top. */
function blades(parts:THREE.BufferGeometry[],list:{a:number;r:number;h:number;w:number;lean:number;base:number;tip:number;head?:number}[]){
  const positions:number[]=[],colors:number[]=[],c0=new THREE.Color(),c1=new THREE.Color();
  const tri=(p:number[][],c:THREE.Color[])=>{for(const order of [[0,1,2],[2,1,0]])for(const k of order){positions.push(...p[k]);colors.push(c[k].r,c[k].g,c[k].b);}};
  for(const b of list){
    const x=Math.cos(b.a)*b.r,z=Math.sin(b.a)*b.r,dx=-Math.sin(b.a)*b.w,dz=Math.cos(b.a)*b.w,ox=Math.cos(b.a)*b.lean,oz=Math.sin(b.a)*b.lean;
    c0.setHex(b.base);c1.setHex(b.tip);
    const mid=[x+ox*.35,b.h*.55,z+oz*.35],tip=[x+ox,b.h,z+oz],cm=c0.clone().lerp(c1,.55);
    tri([[x-dx,0,z-dz],[x+dx,0,z+dz],[mid[0]+dx*.6,mid[1],mid[2]+dz*.6]],[c0,c0,cm]);
    tri([[x-dx,0,z-dz],[mid[0]+dx*.6,mid[1],mid[2]+dz*.6],[mid[0]-dx*.6,mid[1],mid[2]-dz*.6]],[c0,cm,cm]);
    tri([[mid[0]-dx*.6,mid[1],mid[2]-dz*.6],[mid[0]+dx*.6,mid[1],mid[2]+dz*.6],tip],[cm,cm,c1]);
    if(b.head!==undefined){
      // A cattail head: two crossed diamonds just under the tip.
      const hc=new THREE.Color(b.head),y0=b.h*.72,y1=b.h*.94,hx=tip[0]*.9+x*.1,hz=tip[2]*.9+z*.1;
      for(const [ux,uz] of [[.05,0],[0,.05]]){tri([[hx-ux,(y0+y1)/2,hz-uz],[hx+ux,(y0+y1)/2,hz+uz],[hx,y1,hz]],[hc,hc,hc]);tri([[hx+ux,(y0+y1)/2,hz+uz],[hx-ux,(y0+y1)/2,hz-uz],[hx,y0,hz]],[hc,hc,hc]);}
    }
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute("position",new THREE.Float32BufferAttribute(positions,3));geometry.setAttribute("color",new THREE.Float32BufferAttribute(colors,3));geometry.computeVertexNormals();
  parts.push(geometry);
}
function crownPiece(parts:THREE.BufferGeometry[],radius:number,detail:number,color:number,x:number,y:number,z:number,seed:number,squash=.9){
  const g=new THREE.IcosahedronGeometry(radius,detail);g.scale(1,squash,1);
  // Break the perfect sphere: nudge each vertex in and out a little.
  const p=g.attributes.position;for(let i=0;i<p.count;i++){const n=1+.1*Math.sin(p.getX(i)*3.1+seed)*Math.cos(p.getZ(i)*2.7-seed);p.setXYZ(i,p.getX(i)*n,p.getY(i)*n,p.getZ(i)*n);}
  g.translate(x,y,z);parts.push(foliage(g,color,seed));
}
function piece(parts:THREE.BufferGeometry[],geometry:THREE.BufferGeometry,color:number,x=0,y=0,z=0,rx=0,rz=0){
  geometry.rotateX(rx);geometry.rotateZ(rz);geometry.translate(x,y,z);parts.push(painted(geometry,color));
}
/** Town street tree above the ground at `lift`: a clean trunk to head height and a rounded crown
 *  of light low-poly lobes (`scale` shrinks the whole tree about its foot; `lobes` near). */
function streetTreeParts(parts:THREE.BufferGeometry[],low:boolean,lift=0,scale=1,count=5){
  piece(parts,new THREE.CylinderGeometry(.09*scale,.14*scale,3.1*scale,low?4:5,1,true),0x6b5641,0,lift+1.55*scale,0);
  const lobes=low?[[0,4.6,0,2.1]]:[[0,4.7,0,1.75],[-1.15,4.2,.4,1.3],[1.1,4.35,-.35,1.35],[.15,5.6,.1,1.2],[.3,4.0,-1.1,1.1]].slice(0,count);
  lobes.forEach(([x,y,z,r],i)=>crownPiece(parts,r*scale,low?0:1,[0x78a23e,0x6a9538,0x88b046,0x9cbd4f,0x7fa842][i],x*scale,lift+y*scale,z*scale,i+11,.92));
}
/** One fir tier: a faceted cone, a little irregular, turned by `phase` so the facets of the tiers
 *  do not line up. */
function firTier(radius:number,height:number,sides:number,phase:number):THREE.BufferGeometry{
  const geometry=new THREE.ConeGeometry(radius,height,sides,1);
  const position=geometry.attributes.position;
  for(let i=0;i<position.count;i++){const x=position.getX(i),z=position.getZ(i),k=1+.05*Math.sin(Math.atan2(z,x)*3+phase);position.setXYZ(i,x*k,position.getY(i),z*k);}
  geometry.rotateY(phase);geometry.computeVertexNormals();return geometry;
}

export function worldAssetGeometry(kind:WorldAssetKind,low=false):THREE.BufferGeometry{
  const key=kind+(low?":low":":near"),cached=CACHE.get(key);if(cached)return cached;
  const parts:THREE.BufferGeometry[]=[];
  if(kind==="pine"){
    // Fir: four overlapping faceted tiers, each one's skirt over the next one's top third, so the
    // crown reads as one tree; the trunk ends inside the second tier.
    piece(parts,new THREE.CylinderGeometry(.08,.2,2.6,low?5:6,1,true),0x584335,0,1.3,0);
    const tiers=low?[[1.65,2.9,1.1],[1.05,2.6,2.8]]:[[1.7,2.5,1.05],[1.38,2.3,2.05],[1.02,2.1,3.0],[.62,1.8,3.9]];
    // One tone per tier, darker below (per-facet tones, right for round crowns, made a cone's
    // neighbouring facets flicker and read as loose fins).
    tiers.forEach(([r,h,y],i)=>{const g=firTier(r,h,low?6:7,i*1.9);g.translate(0,y+h/2,0);parts.push(painted(g,[0x2c5a38,0x33653f,0x3a7046,0x437b4d][i]));});
  } else if(kind==="broadleaf"){
    // Both ends are hidden in the ground/crown, including the forked branches.
    piece(parts,new THREE.CylinderGeometry(.12,.29,3.5,5,1,true),0x66503a,0,1.75,0,0,.07);
    if(!low){
      piece(parts,new THREE.CylinderGeometry(.055,.12,1.9,5,1,true),0x66503a,.55,2.6,.12,0,-.65);
      piece(parts,new THREE.CylinderGeometry(.05,.11,1.6,5,1,true),0x66503a,-.5,2.6,-.2,0,.6);
    }
    const lobes=low?[[0,3.9,0,2.0]]:[[0,4.0,0,1.8],[-1.25,3.4,.25,1.35],[1.15,3.7,-.45,1.4],[.2,4.9,.3,1.15]];
    lobes.forEach(([x,y,z,r],i)=>crownPiece(parts,r,low?0:1,[0x6f9f40,0x64923b,0x7eae46,0x8cba4f][i],x,y,z,i+1,.88));
  } else if(isVegetationAsset(kind)){
    // Cypress/poplar, accent trees, shrubs and grass (reference TREES, HEDGES / PLANTERS, GRASS / PLANTS rows).
    parts.push(...vegetationParts(kind,low));
  } else if(kind==="streetTree"){
    // Town street tree: a clean trunk to head height, a rounded crown of light low-poly lobes,
    // standing in a square soil pit set into the sidewalk.
    streetTreeParts(parts,low);
    // Soil pit in the paving (the tree is seated 4 cm into the ground): the "paved" variant only,
    // a tree on a grass verge shows none (`ASSET_VARIANTS.streetTree`).
    if(!low){tagVariant(parts,-1);const pit:THREE.BufferGeometry[]=[];piece(pit,new THREE.BoxGeometry(.9,.03,.9),0x4a3b2e,0,.055,0);tagVariant(pit,0);parts.push(...pit);}
  } else if(kind==="cactus"){
    piece(parts,new THREE.CylinderGeometry(.19,.28,3.7,low?5:6),0x48765a,0,1.85,0);
    for(const [sign,y,h] of [[-1,1.65,1.3],[1,2.2,.8]]){
      piece(parts,new THREE.CylinderGeometry(.12,.15,.85,5),0x48765a,sign*.42,y,0,0,Math.PI/2);
      piece(parts,new THREE.CylinderGeometry(.105,.14,h,5),0x548263,sign*.8,y+h*.45,0);
      if(low)break;
    }
  } else if(kind==="deadTree"){
    piece(parts,new THREE.CylinderGeometry(.035,.21,4,5),0x514b45,0,2,0,0,.1);
    for(const [x,y,h,a] of [[.45,2.25,1.5,-.8],[-.5,2.7,1.4,.85],[.32,3.15,1,-.55]]){
      piece(parts,new THREE.CylinderGeometry(.015,.065,h,4),0x62584c,x,y,0,0,a);if(low)break;
    }
  } else if(kind==="granite"){
    piece(parts,new THREE.IcosahedronGeometry(1,0).scale(1.5,.85,1.15),0x858780,0,.65,0);
    if(!low)piece(parts,new THREE.IcosahedronGeometry(.65,0).scale(1,.8,1.1),0x99978b,1.1,.35,.35);
  } else if(kind==="sandstone"){
    piece(parts,new THREE.CylinderGeometry(1.25,1.65,.55,6),0x9d6546,0,.275,0);
    piece(parts,new THREE.CylinderGeometry(1.04,1.3,.65,6),0xb77c53,.08,.84,.04);
    if(!low)piece(parts,new THREE.CylinderGeometry(.78,1.08,.32,6),0xd29a69,.08,1.32,.04);
  } else if(kind==="basalt"){
    for(const [x,z,h,r] of [[0,0,2.6,.55],[.7,.15,1.8,.48],[-.48,.45,1.35,.45]]){
      piece(parts,new THREE.CylinderGeometry(r*.9,r,h,6),0x535b5d,x,h/2,z);if(low)break;
    }
  } else if(kind==="lamp"){
    // Street lamp, as the reference: a square charcoal pole rising from a tall square base on a
    // foot plate, a joint at the top, a short arm over the kerb (+x) and a flat luminaire with a pale lens.
    piece(parts,new THREE.BoxGeometry(.36,.06,.36),0x33373c,0,.03,0);
    piece(parts,new THREE.BoxGeometry(.24,1.2,.24),0x3a3e44,0,.66,0);
    piece(parts,new THREE.BoxGeometry(.12,5.5,.12),0x3a3e44,0,3.99,0);
    piece(parts,new THREE.BoxGeometry(.17,.22,.17),0x33373c,0,6.8,0);
    piece(parts,new THREE.BoxGeometry(.5,.08,.09),0x3a3e44,.33,6.84,0);
    piece(parts,new THREE.BoxGeometry(.8,.12,.34),0x2e3236,.95,6.84,0);
    piece(parts,new THREE.BoxGeometry(.66,.015,.26),0xeeeadb,.95,6.775,0);
    // Its second variant, the village and suburban concrete pole (`ASSET_VARIANTS.lamp`).
    tagVariant(parts,0);const pole=banderaParts();tagVariant(pole,1);parts.push(...pole);
  } else if(isFurnitureAsset(kind)){
    parts.push(...furnitureParts(kind));
    // The promenade's tree grows from its planter's soil, a little smaller than a street tree.
    if(kind==="planterTree")streetTreeParts(parts,low,PLANTER_TREE_SOIL-.1,.85,3);
  } else if(kind==="boulder"){
    // Riprap and bank rock (reference ROCKS): a rounded faceted boulder (a dodecahedron), 1 m tall.
    rock(parts,new THREE.DodecahedronGeometry(1,0),1,.82,.9,3.1,0x9a958d);
  } else if(kind==="slab"){
    // The angular, flatter rock of the set: a stretched icosahedron, 1 m tall, ~2 m across.
    rock(parts,new THREE.IcosahedronGeometry(1,0),1.2,.62,.95,7.3,0x938f88);
  } else if(kind==="tuft"){
    // Bank grass (reference GRASS / PLANTS): a clump of long blades arching out, dark at the foot.
    blades(parts,Array.from({length:low?4:9},(_,i)=>({a:i*2.399+.3,r:.05+(i%3)*.03,h:.55+((i*7)%5)*.09,w:.035,lean:.16+(i%4)*.07,base:0x46712c,tip:0xb6cc55})));
  } else if(kind==="reeds"){
    // Reeds: tall blades and a few cattail stalks.
    blades(parts,Array.from({length:low?4:8},(_,i)=>({a:i*2.399,r:.12+(i%3)*.05,h:1.25+(i%3)*.2+(i===2||i===5?.3:0),w:.03,lean:.1+(i%3)*.06,base:0x55752f,tip:0xa9b85a,...(i===2||i===5?{head:0x6e4f35}:{})})));
  } else if(kind==="dryBush"){
    const colors=[0x89815a,0xa19766,0x77714e];
    for(let i=0;i<(low?1:3);i++)piece(parts,new THREE.IcosahedronGeometry(.65,0).scale(1,.7,1),colors[i],Math.sin(i*2.1)*.4,.38+i*.07,Math.cos(i*2.1)*.3);
  }
  const geometry=mergeGeometries(parts)!;parts.forEach(part=>part.dispose());
  // One program for every asset: those in no variants are shown whole (variant 0).
  if(!geometry.attributes.variant)geometry.setAttribute("variant",new THREE.BufferAttribute(new Float32Array(geometry.attributes.position.count),1));
  geometry.computeBoundingBox();geometry.translate(0,-geometry.boundingBox!.min.y,0);geometry.computeBoundingBox();geometry.computeBoundingSphere();
  CACHE.set(key,geometry);return geometry;
}

/** The triangles of one variant of a kind drawn in variants (shared parts too), for tests and sheets. */
export function variantGeometry(kind:WorldAssetKind,variant:number):THREE.BufferGeometry{
  const g=worldAssetGeometry(kind),tag=g.attributes.variant,keep:number[]=[];
  for(let i=0;i<g.attributes.position.count;i+=3){const v=tag?tag.getX(i):0;if(v<.5||Math.abs(v-1-variant)<.5)keep.push(i,i+1,i+2);}
  const out=new THREE.BufferGeometry();
  for(const [name,attr] of Object.entries(g.attributes)){const a=attr as THREE.BufferAttribute,values=new Float32Array(keep.length*a.itemSize);keep.forEach((v,k)=>{for(let c=0;c<a.itemSize;c++)values[k*a.itemSize+c]=a.getComponent(v,c);});out.setAttribute(name,new THREE.BufferAttribute(values,a.itemSize));}
  out.computeBoundingBox();return out;
}

export function createWorldScatter(plan:WorldScatterPlan,data:ChunkData):THREE.LOD{
  const lod=new THREE.LOD();lod.name=`Regional props ${data.cx},${data.cz}`;
  const centre=new THREE.Vector3((data.cx+.5)*data.size,(data.stats.minHeight+data.stats.maxHeight)*.5,(data.cz+.5)*data.size);
  lod.position.copy(centre);
  const matrix=new THREE.Matrix4(),position=new THREE.Vector3(),scale=new THREE.Vector3(),rotation=new THREE.Quaternion(),axis=new THREE.Vector3(0,1,0),tint=new THREE.Color();
  for(const low of [false,true]){
    const group=new THREE.Group();group.name=low?"Regional distant silhouettes":"Regional near detail";
    for(const [kind,records] of Object.entries(plan.batches) as [WorldAssetKind,Float32Array][]){
      // A batch emptied by a later rule (props cleared off fortress walls) draws nothing; as a mesh it
      // would also be a shader variant without instance colours, linked mid-ride.
      if(records.length<SCATTER_STRIDE)continue;
      if(low && (kind==="reeds" || kind==="dryBush" || kind==="lamp" || kind==="boulder" || kind==="slab" || kind==="tuft" || VEGETATION_NEAR_ONLY.has(kind) || isFurnitureAsset(kind)))continue;
      const mesh=new THREE.InstancedMesh(worldAssetGeometry(kind,low),MATERIAL,records.length/SCATTER_STRIDE);
      mesh.name=`World ${kind} ${low?"far":"near"}`;
      for(let i=0;i<mesh.count;i++){
        const n=i*SCATTER_STRIDE;
        position.set(records[n]-centre.x,records[n+1]-centre.y,records[n+2]-centre.z);
        rotation.setFromAxisAngle(axis,records[n+3]);scale.set(records[n+4],records[n+5],records[n+6]);
        mesh.setMatrixAt(i,matrix.compose(position,rotation,scale));
        tint.setScalar(records[n+7]);mesh.setColorAt(i,tint);
      }
      mesh.instanceMatrix.needsUpdate=true;if(mesh.instanceColor)mesh.instanceColor.needsUpdate=true;
      mesh.castShadow=!low && (kind==="pine" || kind==="broadleaf" || kind==="cactus" || kind==="streetTree" || VEGETATION_SHADOWS.has(kind) || FURNITURE_SHADOWS.has(kind));
      mesh.computeBoundingBox();mesh.computeBoundingSphere();mesh.matrixAutoUpdate=false;
      group.add(mesh);
    }
    lod.addLevel(group,low?650:0,.12);
  }
  lod.updateMatrix();lod.matrixAutoUpdate=false;return lod;
}
