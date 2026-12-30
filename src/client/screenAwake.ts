// Keeps the screen on while riding. A phone pedalling by its on-screen toggle gets no touches, and a
// laptop on a trainer no keys: both would dim and lock mid-ride. The lock is dropped by the browser
// whenever the page is hidden, so it is asked for again each time the page is shown.
import { useEffect } from "react";

interface Sentinel { released: boolean; release(): Promise<void> }
type WakeLockApi = { request(type: "screen"): Promise<Sentinel> };

export function useScreenAwake(active = true) {
  useEffect(() => {
    const api = (navigator as Navigator & { wakeLock?: WakeLockApi }).wakeLock;
    if (!active || !api) return;
    let sentinel: Sentinel | null = null, gone = false;
    const ask = () => {
      if (gone || document.visibilityState !== "visible" || (sentinel && !sentinel.released)) return;
      api.request("screen").then(s => { if (gone) s.release().catch(() => {}); else sentinel = s; }, () => { /* refused (battery saver): the screen may dim */ });
    };
    ask();
    document.addEventListener("visibilitychange", ask);
    return () => { gone = true; document.removeEventListener("visibilitychange", ask); sentinel?.release().catch(() => {}); };
  }, [active]);
}
