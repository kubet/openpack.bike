// HDRI environment from Poly Haven. Used for **image-based lighting only** —
// the visible scene background is a uniform gradient sky (see World.tsx).
// Why not use the HDRI as background? Most photographic HDRIs are not 360°-
// symmetric: half the panorama has mountains, the other half is bare sky.
// As the rider rotates this reads as "the mountains disappeared" — better to
// have a uniform sky and let our procedural cones own the horizon ring.

import { Environment } from "@react-three/drei";
import { Suspense } from "react";
import { usePolyAsset } from "../polyhaven";
import { getMap } from "../mapClient";

function HdrEnv() {
  const map = getMap();
  const id = map.meta.assets?.hdri ?? "kloofendal_43d_clear";
  const url = usePolyAsset(id, "hdri", "1k");
  return <Environment files={url} background={false} environmentIntensity={0.9} />;
}

export function PolyHavenEnv() {
  return (
    <Suspense fallback={null}>
      <HdrEnv />
    </Suspense>
  );
}
