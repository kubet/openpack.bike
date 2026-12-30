// Where Web Bluetooth isn't: iPhone and iPad (no browser there has it: they all run Safari's engine;
// Bluefy and WebBLE are Bluetooth browsers from the App Store), and Linux (Chrome keeps it behind a
// flag). Everything else: Chrome or Edge on Windows, Mac, ChromeOS or Android.
export type BluetoothPlatform = "ios" | "linux" | "other";

/** iPadOS reports a Mac; a Mac with a touch screen is an iPad. */
export function bluetoothPlatform(userAgent: string, maxTouchPoints = 0): BluetoothPlatform {
  if (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) return "ios";
  if (/Linux/.test(userAgent) && !/Android|CrOS/.test(userAgent)) return "linux";
  return "other";
}

export const BLUEFY_APP_STORE = "https://apps.apple.com/app/id1492822055";
export const LINUX_FLAG = "chrome://flags/#enable-experimental-web-platform-features";

/** Why this browser can't pair, in words for the rider (the actions are shown with it). */
export function bluetoothUnavailableText(platform: BluetoothPlatform): string {
  if (platform === "ios") return "Apple doesn't let any browser on iPhone or iPad use Bluetooth, so trainers can't pair in Safari or Chrome here. Bluefy, a free browser that can, opens OpenPack with Bluetooth: pair your trainer there.";
  if (platform === "linux") return "Chrome on Linux keeps Bluetooth behind a flag: turn on Experimental Web Platform features, restart Chrome, and pair again (needs BlueZ 5.41 or later).";
  return "This browser can't reach Bluetooth. Use Chrome or Edge on Windows, Mac, ChromeOS or Android.";
}
