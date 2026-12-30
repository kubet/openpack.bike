import { unfoldOffsetLine, type TrackPath } from "../track";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { ROAD_HALF } from "@shared/track";
import { roadConformedHeight } from "@shared/roadProfile";
import { BRIDGE_PROFILE,bridgeWeightAt } from "./bridgeProfile";

export interface RibbonSection { start: number; end: number; segments: number; firstSegment: number }

/** One global sampling grid: chunk seams, texture phase and dashes line up. */
export function roadSections(length: number, step = 2, chunkLength = 500): RibbonSection[] {
  const total = Math.max(1, Math.ceil(length / step));
  const perChunk = Math.max(1, Math.round(chunkLength / step));
  const sections: RibbonSection[] = [];
  for (let first = 0; first < total; first += perChunk) {
    const last = Math.min(total, first + perChunk);
    sections.push({ start: first / total * length, end: last / total * length, segments: last-first, firstSegment: first });
  }
  return sections;
}

export function buildRoadRibbonChunks(track: TrackPath, halfWidth: number | ((s: number) => number), y: number, metresPerTile = 6, skip?: (s0: number, s1: number) => boolean): THREE.BufferGeometry[] {
  return roadRibbonSections(track).map((section) => {
    const geometry = track.buildRibbon({ halfWidth, y, start: section.start, end: section.end, segs: section.segments,
      uvOffsetV: section.start / metresPerTile, uvRepeatV: (section.end-section.start) / metresPerTile, skip });
    geometry.computeBoundingBox(); geometry.computeBoundingSphere();
    return geometry;
  });
}

export function roadRibbonSections(track:TrackPath):RibbonSection[]{
  const main=roadSections(track.length);
  return track.closed?main:[{start:-12,end:0,segments:6,firstSegment:-6},...main,{start:track.length,end:track.length+6,segments:3,firstSegment:Math.ceil(track.length/2)}];
}

/** Shaped gravel verges connect the tarmac to the shared ground cross-section. */
export function buildRoadShoulderChunks(track: TrackPath, roadLift: number, bridges: readonly { start: number; end: number }[] = [], groundColor=0x92856e, overlap?: { hidden(s: number): boolean; paint(s: number, lateral: number): number }, vergeWidth=2.4): THREE.BufferGeometry[] {
  const innerLift=roadLift-.004,land=new THREE.Color(groundColor),concrete=new THREE.Color(0x858b87),color=new THREE.Color();
  return roadRibbonSections(track).map(section=>{
    const parts=[-1,1].map(side=>{
      const positions:number[]=[],colors:number[]=[],uvs:number[]=[],indices:number[]=[];
      const point=new THREE.Vector3();
      for(let i=0;i<=section.segments;i++){
        const station=section.start+i/section.segments*(section.end-section.start);
        const wrapped=track.closed && station>=track.length?0:station;
        const bridge=bridgeWeightAt(wrapped,bridges,track.length,track.closed);
        const rough=(.10*Math.sin(wrapped*.13+side)+.05*Math.sin(wrapped*.41))*(1-bridge);
        const width=vergeWidth+(BRIDGE_PROFILE.shoulder-vergeWidth)*bridge+rough*vergeWidth/2.4;
        const half=track.halfWidthAt(station),landOuter=roadConformedHeight(0,0,ROAD_HALF+width)+.015;
        color.copy(land).multiplyScalar(.96+.04*Math.sin(wrapped*.17)).lerp(concrete,bridge);
        // Verges give way where a street joins or another pass of the ride crosses.
        const open=overlap?overlap.paint(wrapped,side*(half+width*.5)):1;
        // Solid gravel to 70 % of the width, then a short fade into the ground.
        for(const f of [0,.7,1]){
          track.positionAtExtended(point,station,side*(half+width*f));
          positions.push(point.x,point.y+innerLift+(landOuter-innerLift)*f*(1-bridge),point.z);
          colors.push(color.r,color.g,color.b,(bridge+(1-bridge)*(f===1?0:1))*open);
          uvs.push(f,station/6);
        }
      }
      // Tight corners fold the offset lines back on themselves; cut the loops (see unfoldOffsetLine).
      for(let k=0;k<3;k++)unfoldOffsetLine(positions,9,k*3,section.segments+1);
      for(let i=0;i<section.segments;i++)for(let j=0;j<2;j++){
        if(overlap){const s0=section.start+i/section.segments*(section.end-section.start);if(overlap.hidden(track.closed&&s0>=track.length?0:s0))continue;}
        const a=i*3+j,b=a+1,c=a+3,d=b+3;
        if(side>0)indices.push(a,c,b,b,c,d);else indices.push(a,b,c,b,d,c);
      }
      const geometry=new THREE.BufferGeometry();geometry.setAttribute("position",new THREE.Float32BufferAttribute(positions,3));
      geometry.setAttribute("uv",new THREE.Float32BufferAttribute(uvs,2));geometry.setAttribute("color",new THREE.Float32BufferAttribute(colors,4));geometry.setIndex(indices);
      geometry.computeVertexNormals();return geometry;
    });
    const merged=mergeGeometries(parts)!;parts.forEach(part=>part.dispose());
    merged.computeBoundingBox();merged.computeBoundingSphere();return merged;
  });
}
