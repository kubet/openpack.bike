// In the OpenPack app (bridge.ts) the app's Bluetooth and screen lock stand in for the browser's,
// before anything asks for them (a saved setup reconnects at start).
import { isNativeApp, listenToNative, nativeWakeLock } from "./bridge";
import { nativeBluetooth } from "./bluetooth";

export function installNativeApp() {
  if (!isNativeApp()) return false;
  listenToNative();
  Object.defineProperty(navigator, "bluetooth", { configurable: true, value: nativeBluetooth() });
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: nativeWakeLock() });
  document.documentElement.classList.add("native-app");
  return true;
}
