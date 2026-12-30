// Screen effects — camera shake from wind and speed blur.

import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { useGame } from "../store";
import { getWind } from "./windState";

export function ScreenEffects() {
  const myV = useGame((s) => s.myV);
  const weather = useGame((s) => s.weather);
  const shakeRef = useRef({ x: 0, y: 0, intensity: 0 });

  useFrame((_state, dt) => {
    const wind = getWind();
    const speedFactor = Math.min(1, myV / 20);
    const isWindy = weather === "wind" || weather === "windy";
    const isRaining = weather === "rain" || weather === "rainy";
    const isSnowing = weather === "snow" || weather === "snowy";

    // Wind shake
    let targetIntensity = 0;
    if (isWindy) {
      targetIntensity = 0.02 + wind.gust * 0.03;
    } else if (isRaining) {
      targetIntensity = 0.01;
    } else if (isSnowing) {
      targetIntensity = 0.005;
    }

    // Speed vibration
    if (speedFactor > 0.7) {
      targetIntensity += (speedFactor - 0.7) * 0.04;
    }

    // Smooth intensity changes
    shakeRef.current.intensity += (targetIntensity - shakeRef.current.intensity) * 5 * dt;

    if (shakeRef.current.intensity > 0.001) {
      const time = performance.now() * 0.001;
      shakeRef.current.x = Math.sin(time * 15) * shakeRef.current.intensity;
      shakeRef.current.y = Math.cos(time * 12) * shakeRef.current.intensity;
      
      // Apply to camera
      const camera = _state.camera;
      camera.position.x += shakeRef.current.x;
      camera.position.y += shakeRef.current.y;
    }
  });

  return null;
}
