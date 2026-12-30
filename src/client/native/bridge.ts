// The OpenPack app for iPhone and iPad (companion/ios) shows this site in a web view and lends it
// what Safari gives no web page: Bluetooth (CoreBluetooth), Google sign-in in the system's sign-in
// sheet (Google refuses web views), keeping the screen on, and the share sheet for files. The app
// answers messages posted to `webkit.messageHandlers.openpack` ({ op, ...args } → { ok, value } or
// { ok: false, error: { name, message } }) and sends events to `window.__openpackNative`.

export interface NativeEvent { type: string; [key: string]: unknown }
type Reply = { ok: true; value?: unknown } | { ok: false; error?: { name?: string; message?: string } };
interface Handler { postMessage(message: unknown): Promise<unknown> }
type NativeWindow = Window & { webkit?: { messageHandlers?: { openpack?: Handler } }; __openpackNative?: (event: NativeEvent) => void };

const handler = () => typeof window === "undefined" ? undefined : (window as NativeWindow).webkit?.messageHandlers?.openpack;

/** Running inside the OpenPack app. */
export const isNativeApp = () => !!handler();

/** One request to the app; its failures arrive as DOMExceptions with the app's name and words. */
export async function nativeCall<T = unknown>(op: string, args: Record<string, unknown> = {}): Promise<T> {
  const h = handler();
  if (!h) throw new DOMException("This needs the OpenPack app.", "NotSupportedError");
  const reply = await h.postMessage({ op, ...args }) as Reply | null;
  if (!reply?.ok) throw new DOMException(reply?.error?.message || "The app couldn't do that.", reply?.error?.name || "OperationError");
  return reply.value as T;
}

const listeners = new Set<(event: NativeEvent) => void>();
/** Events the app sends (Bluetooth values, disconnections, scan results). */
export function onNativeEvent(listener: (event: NativeEvent) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function listenToNative() {
  (window as NativeWindow).__openpackNative = event => { for (const l of [...listeners]) { try { l(event); } catch (e) { console.error(e); } } };
}

export function toBase64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromBase64(text: string) {
  const s = atob(text), bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
}

/** The screen stays on through the app (its web view has no Screen Wake Lock). A lock is let go
 *  when the page is hidden, as browsers do, and asked for again by its owner (screenAwake.ts). */
export function nativeWakeLock() {
  const held = new Set<EventTarget & { released: boolean }>();
  const sync = () => { void nativeCall("awake", { on: held.size > 0 }).catch(() => {}); };
  const release = (s: EventTarget & { released: boolean }) => {
    if (s.released) return;
    s.released = true; held.delete(s); sync(); s.dispatchEvent(new Event("release"));
  };
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") for (const s of [...held]) release(s); });
  return {
    async request(type: "screen" = "screen") {
      if (document.visibilityState !== "visible") throw new DOMException("The page is not visible.", "NotAllowedError");
      const s = Object.assign(new EventTarget(), { type, released: false, release: async () => release(s) });
      held.add(s); sync();
      return s;
    },
  };
}
