import { useEffect } from "react";
import { useThree } from "@react-three/fiber";

/** Draws the Canvas (frameloop "demand") `fps` times a second: every other frame of a 60 Hz
 *  display, every fourth at 120 Hz, every one at 30 Hz. It draws inside its own display frame
 *  (`advance`) rather than asking for the next one (`invalidate`): a request made while R3F's
 *  frame is already queued merges into it, so a display running at the cap's rate (a laptop on
 *  low power, a throttled phone) got half the frames. R3F keeps its own clock, so each frame's
 *  delta is the real time since the last. A late frame keeps the cadence; one far behind starts
 *  it from now. */
export function FrameCap({ fps }: { fps: number }) {
  const advance = useThree(s => s.advance);
  useEffect(() => {
    const interval = 1000 / fps;
    let raf = 0, next = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      // 2 ms of slack: display frames jitter around their 16.7 ms.
      if (now < next - 2) return;
      next += interval;
      if (next <= now) next = now + interval;
      advance(now);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [fps, advance]);
  return null;
}
