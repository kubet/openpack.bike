// Errors in riders' browsers go to the server log (src/server/clientErrors.ts), so a crash on a
// phone or in Bluefy is seen, not guessed. Code paths and the browser kind only: no URLs with
// queries, no account. At most a few a page, each once.
import { deviceInfo } from "./renderQuality";

const MAX_A_PAGE = 5;
const sent = new Set<string>();

/** "https://openpack.bike/dist/main.js?rev=x:12:34" → "/dist/main.js:12:34". */
export function codePath(s: string): string {
  return s.replace(/[a-z][a-z0-9+.-]*:\/\/[^/\s)]+/gi, "").replace(/\?[^:\s)]*/g, "");
}

export function platformOf(ua: string, touchPoints = 0): string {
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) return "ios";
  if (/Android/.test(ua)) return "android";
  if (/CrOS/.test(ua)) return "chromeos";
  if (/Windows/.test(ua)) return "windows";
  if (/Macintosh/.test(ua)) return "mac";
  if (/Linux/.test(ua)) return "linux";
  return "other";
}
export function browserOf(ua: string): string {
  if (/OpenPackApp/.test(ua)) return "openpack-app";
  if (/Bluefy/i.test(ua)) return "bluefy";
  if (/SamsungBrowser/.test(ua)) return "samsung";
  if (/Edg\//.test(ua)) return "edge";
  if (/Firefox|FxiOS/.test(ua)) return "firefox";
  if (/Chrome|CriOS|Chromium/.test(ua)) return "chrome";
  if (/Safari/.test(ua)) return "safari";
  return "other";
}

/** Noise that isn't ours: extensions, cross-origin scripts, a known-harmless browser warning. */
function ignored(message: string, source: string): boolean {
  return /^Script error\.?$/.test(message) || /ResizeObserver loop/.test(message) || /extension:\/\//.test(source);
}

export function reportError(error: unknown, where: string, source = "") {
  try {
    const e = error instanceof Error ? error : new Error(String(error));
    const message = `${e.name === "Error" ? "" : e.name + ": "}${e.message}`.slice(0, 300), at = codePath(source || (e.stack?.split("\n").find(l => /:\d+:\d+/.test(l)) ?? ""));
    if (ignored(message, source) || sent.size >= MAX_A_PAGE) return;
    const key = `${message}|${at}`;
    if (sent.has(key)) return;
    sent.add(key);
    const d = deviceInfo(), body = JSON.stringify({
      message, source: at.trim().slice(0, 160), stack: codePath(e.stack ?? "").split("\n").slice(0, 6).join("\n"), where, page: location.pathname,
      platform: platformOf(navigator.userAgent, navigator.maxTouchPoints), browser: browserOf(navigator.userAgent), gpu: d.renderer.slice(0, 80), webgl: d.webgl !== false,
    });
    if (!navigator.sendBeacon?.("/api/client-errors", new Blob([body], { type: "application/json" })))
      fetch("/api/client-errors", { method: "POST", body, headers: { "Content-Type": "application/json" }, keepalive: true }).catch(() => {});
  } catch { /* reporting must never be the thing that breaks */ }
}

export function installErrorReports() {
  if (typeof window === "undefined") return;
  window.addEventListener("error", ev => reportError(ev.error ?? ev.message, "window", ev.filename && ev.filename !== "undefined" ? `${ev.filename}:${ev.lineno}:${ev.colno}` : ""));
  window.addEventListener("unhandledrejection", ev => reportError(ev.reason, "promise"));
}
