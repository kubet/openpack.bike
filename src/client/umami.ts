// What riders choose, counted for openpack.bike's own analytics (Umami, cookieless, on our server;
// see /privacy): a mode, a kind of device, how they signed in. Never who they are, never values a
// rider typed. Nothing happens without the tracker (development, Do Not Track, blockers).
type Data = Record<string, string | number | boolean>;
type Umami = { track(name: string, data?: Data): void };

export function track(name: string, data?: Data) {
  try { (window as unknown as { umami?: Umami }).umami?.track(name, data); } catch { /* counting never breaks the game */ }
}

/** A ride's length in coarse steps (minutes), so it says how riders ride, not when or who. */
export const minutesBand = (seconds: number) => seconds < 600 ? "under 10" : seconds < 1800 ? "10-30" : seconds < 3600 ? "30-60" : seconds < 7200 ? "60-120" : "120+";
