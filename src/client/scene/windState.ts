// Global wind state — shared between visual effects and physics.

import {windForWeather,type RideWind} from "@shared/ridePhysics";
export type WindState=RideWind;

let globalWind: WindState = { direction: Math.PI * 0.25, speed: 5, gust: 0.3 };

export function getWind(): WindState {
  return globalWind;
}

export function updateWindFromWeather(weather: string) {
  globalWind=windForWeather(weather);
}
