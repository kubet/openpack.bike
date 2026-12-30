import { useMemo } from "react";
import * as THREE from "three";
import type { TrackPath } from "../track";
import { getMap } from "../mapClient";
import { WORLD_PRESETS, type WorldName } from "@terrain";

const RIVER_OFFSET = -82;
const RIVER_HALF_WIDTH = 18;
const RIVER_DEPTH = 7;
const RIVER_WATER_LIFT = 1.2;

export function River({ track }: { track: TrackPath }) {
  const map = getMap();
  const worldName = map.meta.world as WorldName | undefined;
  if (!worldName || !WORLD_PRESETS[worldName]) return null;
  if (worldName !== "alpine" && worldName !== "fjord") return null;
  return <RiverRibbon track={track} />;
}

function RiverRibbon({ track }: { track: TrackPath }) {
  const geom = useMemo(() => {
    const g = track.buildRibbon({
      halfWidth: RIVER_HALF_WIDTH,
      lateralOffset: RIVER_OFFSET,
      y: -RIVER_DEPTH + RIVER_WATER_LIFT,
      segs: 1200,
      uvRepeatV: Math.max(1, track.length / 18),
    });
    g.computeBoundingSphere();
    return g;
  }, [track]);

  return (
    <mesh geometry={geom} frustumCulled={false} renderOrder={-1}>
      <meshLambertMaterial
        color={0x2d8fbd}
        emissive={0x0b2d40}
        emissiveIntensity={0.12}
        transparent
        opacity={0.86}
        side={THREE.DoubleSide}
      />
    </mesh>
  );
}
