// Where the sun stood when and where a ride was recorded (NOAA solar position
// approximation, accurate to a fraction of a degree between 1900 and 2100).

export interface SolarPosition {
  /** Degrees clockwise from true north. */
  azimuth: number;
  /** Degrees above the horizon (negative below). */
  elevation: number;
}

const rad = Math.PI / 180;

export function solarPosition(latitude: number, longitude: number, time: Date | number): SolarPosition {
  const ms = typeof time === "number" ? time : time.getTime();
  const jd = ms / 86400000 + 2440587.5, t = (jd - 2451545) / 36525;
  const l0 = (280.46646 + t * (36000.76983 + t * .0003032)) % 360;
  const m = 357.52911 + t * (35999.05029 - .0001537 * t);
  const e = .016708634 - t * (.000042037 + .0000001267 * t);
  const c = Math.sin(m * rad) * (1.914602 - t * (.004817 + .000014 * t)) + Math.sin(2 * m * rad) * (.019993 - .000101 * t) + Math.sin(3 * m * rad) * .000289;
  const lambda = l0 + c - .00569 - .00478 * Math.sin((125.04 - 1934.136 * t) * rad);
  const epsilon = 23 + (26 + (21.448 - t * (46.815 + t * (.00059 - t * .001813))) / 60) / 60 + .00256 * Math.cos((125.04 - 1934.136 * t) * rad);
  const declination = Math.asin(Math.sin(epsilon * rad) * Math.sin(lambda * rad));
  const y = Math.tan(epsilon * rad / 2) ** 2;
  const eqTime = 4 / rad * (y * Math.sin(2 * l0 * rad) - 2 * e * Math.sin(m * rad) + 4 * e * y * Math.sin(m * rad) * Math.cos(2 * l0 * rad) - .5 * y * y * Math.sin(4 * l0 * rad) - 1.25 * e * e * Math.sin(2 * m * rad));
  const minutes = ((ms / 60000) % 1440 + 1440) % 1440;
  const trueSolar = ((minutes + eqTime + 4 * longitude) % 1440 + 1440) % 1440;
  const hourAngle = trueSolar / 4 < 0 ? trueSolar / 4 + 180 : trueSolar / 4 - 180;
  const phi = latitude * rad;
  const cosZenith = Math.max(-1, Math.min(1, Math.sin(phi) * Math.sin(declination) + Math.cos(phi) * Math.cos(declination) * Math.cos(hourAngle * rad)));
  const zenith = Math.acos(cosZenith);
  let azimuth = Math.acos(Math.max(-1, Math.min(1, (Math.sin(phi) * cosZenith - Math.sin(declination)) / (Math.cos(phi) * Math.sin(zenith) || 1e-9)))) / rad;
  azimuth = hourAngle > 0 ? (azimuth + 180) % 360 : (540 - azimuth) % 360;
  return { azimuth, elevation: 90 - zenith / rad };
}

/** Unit vector toward the sun in route-local space (x east, y up, z south), with the
 *  elevation kept between `minElevation` and `maxElevation` degrees so a late evening or
 *  night ride still reads as a lit (dusk) scene. */
export function sunVector(position: SolarPosition, minElevation = 7, maxElevation = 68): { x: number; y: number; z: number } {
  const elevation = Math.max(minElevation, Math.min(maxElevation, position.elevation)) * rad, azimuth = position.azimuth * rad;
  return { x: Math.sin(azimuth) * Math.cos(elevation), y: Math.sin(elevation), z: -Math.cos(azimuth) * Math.cos(elevation) };
}
