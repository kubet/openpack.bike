// When this browser can't pair: why, and the way to a browser that can (Bluefy on iPhone and iPad,
// Chrome's flag on Linux). Riding with the keyboard (on a phone, the on-screen buttons) and the
// phone link still work meanwhile.
import { useState } from "react";
import { BLUEFY_APP_STORE, LINUX_FLAG, bluetoothPlatform, bluetoothUnavailableText } from "../ble/platform";
import { TOUCH_ONLY } from "../input";

export function BluetoothUnavailable({ reason }: { reason: string }) {
  const [copied, setCopied] = useState("");
  // Not a missing Bluetooth API (e.g. HTTP instead of HTTPS): the reason alone.
  if (!/can't reach Bluetooth|behind a flag|use Bluetooth/.test(reason)) return <p className="setup-error" data-error="true">{reason}</p>;
  const platform = bluetoothPlatform(navigator.userAgent, navigator.maxTouchPoints);
  const copy = (text: string, note: string) => navigator.clipboard?.writeText(text).then(() => setCopied(note), () => setCopied(`Copy this: ${text}`));
  return <div className="bluetooth-unavailable" role="status">
    <p>{bluetoothUnavailableText(platform)}</p>
    {platform === "ios" && <span>
      <a className="setup-primary" href={BLUEFY_APP_STORE} target="_blank" rel="noreferrer">Get Bluefy (free)</a>
      <button type="button" className="setup-text-button" onClick={() => copy(location.href, "Link copied: paste it into Bluefy's address bar.")}>Copy this page's link</button>
    </span>}
    {platform === "linux" && <span><code>{LINUX_FLAG}</code><button type="button" className="setup-text-button" onClick={() => copy(LINUX_FLAG, "Copied: paste it into Chrome's address bar.")}>Copy</button></span>}
    {copied && <small>{copied}</small>}
    <small>{TOUCH_ONLY
      ? "Until then, ride right here with the on-screen buttons: tap PEDAL to ride, hold ATTACK to surge."
      : "Until then you can ride with the keyboard, and your phone can still be the second screen."}</small>
  </div>;
}
