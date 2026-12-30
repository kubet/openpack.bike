import type { TrackPath } from "../track";
import type { WindState } from "../scene/windState";

const TRAIL_STEPS = 14; // 30 Hz updates retain the original ~0.47 s trail duration
const PARTICLES = 150;
const ALPHA_BUCKETS = 8;
const TRAIL_FADE = Array.from({ length: TRAIL_STEPS }, (_, i) => Math.pow(1 - i / TRAIL_STEPS, .75));

export interface MinimapProjection {
  scale: number;
  offsetX: number;
  offsetZ: number;
}

type Particle = {
  x: number;
  y: number;
  age: number;
  life: number;
  trailX: number[];
  trailY: number[];
};

export type MinimapWindState = {
  particles: Particle[];
  /** perf: trail segments per alpha bucket in fixed arrays (re-grown arrays churned ~2 MB/s). */
  segments: Int32Array[];
  counts: Int32Array;
};

export function createMinimapWindState(size: number): MinimapWindState {
  const particles: Particle[] = [];
  for (let i = 0; i < PARTICLES; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    particles.push({
      x,
      y,
      age: Math.random() * 120,
      life: 190 + Math.random() * 220,
      trailX: Array(TRAIL_STEPS).fill(x),
      trailY: Array(TRAIL_STEPS).fill(y),
    });
  }
  return { particles, segments: Array.from({ length: ALPHA_BUCKETS }, () => new Int32Array(PARTICLES * TRAIL_STEPS)), counts: new Int32Array(ALPHA_BUCKETS) };
}

function resetParticle(p: Particle, size: number) {
  p.x = Math.random() * size;
  p.y = Math.random() * size;
  p.age = 0;
  p.life = 190 + Math.random() * 220;
  p.trailX.fill(p.x);
  p.trailY.fill(p.y);
}

/** The field's direction at (x, y) (radians). */
function angleAt(x: number, y: number, now: number, wind: WindState) {
  // Coherent field: all particles share the same base wind with a small global curl.
  const curl =
    Math.sin(y * 0.038 + now * 0.00016) * 0.10 +
    Math.cos(x * 0.034 - now * 0.00013) * 0.07;
  return wind.direction + curl;
}

export function drawMinimapWindField(
  ctx: CanvasRenderingContext2D,
  state: MinimapWindState,
  wind: WindState,
  size: number,
  dt: number,
  now: number
) {
  if (wind.speed <= 0.5) return;

  const speedScale = 0.20 + wind.speed * 0.026;
  const alphaBase = Math.min(0.30, 0.11 + wind.speed * 0.012);

  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = 1;

  const { segments, counts } = state;
  counts.fill(0);
  for (let particle = 0; particle < state.particles.length; particle++) {
    const p = state.particles[particle];
    const a = angleAt(p.x, p.y, now, wind);
    p.x += Math.cos(a) * speedScale * dt;
    p.y += Math.sin(a) * speedScale * dt;
    p.age += dt;

    for (let i = TRAIL_STEPS - 1; i > 0; i--) {
      p.trailX[i] = p.trailX[i - 1];
      p.trailY[i] = p.trailY[i - 1];
    }
    p.trailX[0] = p.x;
    p.trailY[0] = p.y;

    const fade = Math.max(0, Math.min(p.age / 48, (p.life - p.age) / 70, 1));
    for (let i = TRAIL_STEPS - 1; i > 0; i--) {
      const x0 = p.trailX[i];
      const y0 = p.trailY[i];
      const x1 = p.trailX[i - 1];
      const y1 = p.trailY[i - 1];
      if ((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0) > 400) continue;

      const strength = fade * TRAIL_FADE[i];
      if (strength < .015) continue;
      const bucket = Math.min(ALPHA_BUCKETS - 1, Math.floor(strength * ALPHA_BUCKETS));
      segments[bucket][counts[bucket]++] = particle * TRAIL_STEPS + i;
    }

    if (
      p.age > p.life ||
      p.x < -18 || p.x > size + 18 ||
      p.y < -18 || p.y > size + 18 ||
      Math.random() < (0.0008 + wind.speed * 0.00008) * dt
    ) {
      resetParticle(p, size);
    }
  }

  // Eight batched paths replace thousands of stroke/style operations. The
  // quantized opacity ramp is visually smooth at the minimap's 200 px scale.
  ctx.strokeStyle = "rgb(160,170,176)";
  for (let bucket = 0; bucket < ALPHA_BUCKETS; bucket++) {
    if (!counts[bucket]) continue;
    ctx.globalAlpha = alphaBase * (bucket + .5) / ALPHA_BUCKETS;
    ctx.beginPath();
    for (let k = 0; k < counts[bucket]; k++) {
      const encoded = segments[bucket][k];
      const p = state.particles[Math.floor(encoded / TRAIL_STEPS)];
      const i = encoded % TRAIL_STEPS;
      ctx.moveTo(p.trailX[i], p.trailY[i]);
      ctx.lineTo(p.trailX[i - 1], p.trailY[i - 1]);
    }
    ctx.stroke();
  }

  ctx.restore();
}

export function drawTrackWindOverlay(
  ctx: CanvasRenderingContext2D,
  track: TrackPath,
  projection: MinimapProjection,
  wind: WindState,
  size: number
) {
  if (wind.speed <= 0.5 || track.length <= 0) return;

  const wx = (x: number) => x * projection.scale + projection.offsetX;
  const wz = (z: number) => z * projection.scale + projection.offsetZ;
  const windX = Math.cos(wind.direction);
  const windZ = Math.sin(wind.direction);
  const samples = 26;

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  for (let i = 0; i < samples; i++) {
    const s0 = (i / samples) * track.length;
    const s1 = ((i + 1) / samples) * track.length;
    const mid = (s0 + s1) * 0.5;
    const p0 = track.curve.getPointAt(track.uAt(s0));
    const p1 = track.curve.getPointAt(track.uAt(s1));
    const tan = track.curve.getTangentAt(track.uAt(mid));
    const along = windX * tan.x + windZ * tan.z;
    const strength = Math.abs(along);

    // Only mark sections where wind noticeably helps or hurts along the track.
    if (strength < 0.25) continue;

    ctx.beginPath();
    ctx.moveTo(wx(p0.x), wz(p0.z));
    ctx.lineTo(wx(p1.x), wz(p1.z));
    ctx.strokeStyle = along < 0
      ? `rgba(210, 216, 220, ${0.16 + strength * 0.16})` // headwind: subtle light gray
      : `rgba(105, 116, 124, ${0.12 + strength * 0.12})`; // tailwind: subtle dark gray
    ctx.lineWidth = 5;
    ctx.stroke();
  }

  // Sparse wind arrows on the route. Direction is actual wind, not route direction.
  ctx.strokeStyle = "rgba(185, 194, 200, 0.42)";
  ctx.fillStyle = "rgba(185, 194, 200, 0.42)";
  ctx.lineWidth = 1.2;
  for (let i = 0; i < 5; i++) {
    const s = ((i + 0.5) / 7) * track.length;
    const p = track.curve.getPointAt(track.uAt(s));
    const x = wx(p.x);
    const y = wz(p.z);
    const len = 6 + Math.min(4, wind.speed * 0.25);
    const x0 = x - windX * len * 0.45;
    const y0 = y - windZ * len * 0.45;
    const x1 = x + windX * len * 0.55;
    const y1 = y + windZ * len * 0.55;

    if (x < 10 || x > size - 10 || y < 10 || y > size - 10) continue;

    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - windX * 3 - windZ * 2.2, y1 - windZ * 3 + windX * 2.2);
    ctx.lineTo(x1 - windX * 3 + windZ * 2.2, y1 - windZ * 3 - windX * 2.2);
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
}
