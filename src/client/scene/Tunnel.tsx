import {useEffect,useMemo} from "react";
import * as THREE from "three";
import {getMap,getRouteWorld} from "../mapClient";
import type {TrackPath} from "../track";
import {buildingOwnsTunnel,tunnelGeometry,tunnelProfile} from "./tunnelGeometry";

export function Tunnel({track}:{track:TrackPath}){
  const spans=getMap().meta.realWorld?.structures.tunnels;
  const geometries=useMemo(()=>{
    const world=getRouteWorld(),outlines=world?.forts?.outlines??[];
    return (spans??[]).filter(s=>s.end>s.start&&!buildingOwnsTunnel(tunnelProfile(track,s),world?.buildings??[])).map(span=>{
      const p=track.positionAt(new THREE.Vector3(),(span.start+span.end)/2);
      const masonry=outlines.some(r=>{let inside=false;for(let i=0,j=r.length-2;i<r.length;j=i,i+=2)if((r[i+1]>p.z)!==(r[j+1]>p.z)&&p.x<(r[j]-r[i])*(p.z-r[i+1])/(r[j+1]-r[i+1])+r[i])inside=!inside;return inside;});
      return tunnelGeometry(track,span,masonry);
    });
  },[track,spans]);
  const material=useMemo(()=>new THREE.MeshLambertMaterial({vertexColors:true}),[]);
  useEffect(()=>()=>geometries.forEach(g=>g.dispose()),[geometries]);useEffect(()=>()=>material.dispose(),[material]);
  return <>{geometries.map((geometry,i)=><mesh key={i} name={`Mapped tunnel ${i}`} geometry={geometry} material={material} receiveShadow castShadow matrixAutoUpdate={false} dispose={null}/>)}</>;
}
