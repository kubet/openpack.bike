// Keyboard attacks. Holding Shift while pedalling rides above threshold power on a
// finite anaerobic reserve (W′ in cycling physiology): it drains at the power above
// threshold and refills while riding at or below it. Server and client run this same
// step, so the predicted and the authoritative power agree.

/** Attack power as a multiple of threshold (a strong amateur surge). */
export const ATTACK_MULTIPLIER = 2.2;
/** Anaerobic reserve in joules: about a minute of full attack. */
export const RESERVE_J = 16000;
/** Refill time constant (s) at zero power; slower when riding near threshold. */
export const RECOVERY_S = 35;
/** Below this much reserve the surge fades out instead of stopping dead. */
const FADE_J = 2500;

/** Keyboard power for one step and the reserve after it.
 *  `threshold` is the rider's sustainable power (KEYBOARD_THRESHOLD_W for keyboard riders). */
export function keyboardAttack(pedal: number, attack: boolean, threshold: number, reserve: number, dt: number): { power: number; reserve: number } {
  const p = Math.max(0, Math.min(1, Number.isFinite(pedal) ? pedal : 0));
  let left = Math.max(0, Math.min(RESERVE_J, Number.isFinite(reserve) ? reserve : RESERVE_J));
  const step = Math.max(0, Math.min(.25, dt));
  const steady = p * threshold;
  if (attack && p > 0) {
    const surge = p * threshold * (ATTACK_MULTIPLIER - 1) * Math.min(1, left / FADE_J);
    const used = Math.min(left, surge * step);
    left -= used;
    return { power: steady + (step > 0 ? used / step : surge), reserve: left };
  }
  // Refill: fastest when coasting, slower while holding threshold.
  const rate = (1 - .6 * p) / RECOVERY_S;
  left += (RESERVE_J - left) * (1 - Math.exp(-rate * step));
  return { power: steady, reserve: left };
}
