// The Bluetooth device chooser inside the OpenPack app: what Chrome shows on requestDevice(). The
// app scans while it is open; devices that match the request appear in the order they are heard
// (rows don't move under a finger), with their signal. Choosing one resolves; closing it rejects
// as Chrome does (NotFoundError), which the game treats as "the rider changed their mind".
import { nativeCall, onNativeEvent } from "./bridge";
import type { Advert } from "./bluetooth";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

const SEARCHING = "Searching. Wake your device: pedal the trainer, wear the strap, press a button.";
const BLUETOOTH: Record<string, string> = {
  off: "Bluetooth is off. Turn it on in Control Center.",
  unauthorized: "OpenPack isn't allowed to use Bluetooth. Allow it in Settings → OpenPack.",
  unsupported: "This device has no Bluetooth that OpenPack can use.",
};

/** Bars of signal for an RSSI (dBm): 4 strong … 1 weak. */
export const signalBars = (rssi: number) => rssi >= -60 ? 4 : rssi >= -70 ? 3 : rssi >= -82 ? 2 : 1;

export function chooseDevice(matches: (ad: Advert) => boolean): Promise<{ id: string; name: string | null }> {
  return new Promise((resolve, reject) => {
    const backdrop = el("div", "setup-dialog-backdrop native-chooser-backdrop");
    const dialog = el("section", "setup-dialog native-chooser");
    dialog.setAttribute("role", "dialog"); dialog.setAttribute("aria-modal", "true"); dialog.setAttribute("aria-label", "Choose a Bluetooth device");
    const header = el("header"), titles = el("div"), close = el("button", "setup-close", "✕");
    close.type = "button"; close.setAttribute("aria-label", "Close Bluetooth chooser");
    titles.append(el("span", "setup-eyebrow", "Bluetooth"), el("h2", "", "Pair a device"));
    header.append(titles, close);
    const body = el("div", "setup-dialog-body"), status = el("p", "native-chooser-status", SEARCHING), list = el("ul", "native-chooser-list");
    status.setAttribute("role", "status");
    body.append(status, list);
    const footer = el("footer", "setup-dialog-footer"), cancel = el("button", "setup-text-button", "Cancel");
    cancel.type = "button";
    footer.append(cancel);
    dialog.append(header, body, footer);
    backdrop.append(dialog);

    const rows = new Map<string, { button: HTMLButtonElement; bars: HTMLElement; ad: Advert }>();
    let done = false;
    const finish = (result: { id: string; name: string | null } | Error) => {
      if (done) return;
      done = true;
      stopEvents();
      window.removeEventListener("keydown", onKey, true);
      void nativeCall("scan", { on: false }).catch(() => {});
      backdrop.remove();
      if (result instanceof Error) reject(result); else resolve(result);
    };
    const cancelled = () => finish(new DOMException("User cancelled the requestDevice() chooser.", "NotFoundError"));
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); cancelled(); } };

    const show = (ad: Advert) => {
      const row = rows.get(ad.id);
      if (row) {
        row.ad = { ...row.ad, ...ad, name: ad.name ?? row.ad.name };
        row.bars.dataset.bars = String(signalBars(ad.rssi));
        row.button.querySelector(".native-chooser-name")!.textContent = row.ad.name ?? "Unnamed device";
        return;
      }
      const item = el("li"), button = el("button"), name = el("span", "native-chooser-name", ad.name ?? "Unnamed device"), bars = el("span", "native-chooser-signal");
      button.type = "button";
      bars.dataset.bars = String(signalBars(ad.rssi));
      bars.setAttribute("aria-hidden", "true");
      for (let i = 0; i < 4; i++) bars.append(el("i"));
      button.append(name, bars);
      button.addEventListener("click", () => { const r = rows.get(ad.id)!; finish({ id: r.ad.id, name: r.ad.name }); });
      item.append(button);
      list.append(item);
      rows.set(ad.id, { button, bars, ad });
      if (status.textContent === SEARCHING) status.textContent = "Choose your device. Still searching for more.";
    };
    const stopEvents = onNativeEvent(e => {
      if (e.type === "advert" && matches(e as unknown as Advert)) show(e as unknown as Advert);
      else if (e.type === "bluetooth") status.textContent = BLUETOOTH[String(e.state)] ?? (rows.size ? "Choose your device. Still searching for more." : SEARCHING);
    });

    backdrop.addEventListener("mousedown", e => { if (e.target === backdrop) cancelled(); });
    close.addEventListener("click", cancelled);
    cancel.addEventListener("click", cancelled);
    window.addEventListener("keydown", onKey, true);
    document.body.append(backdrop);
    cancel.focus({ preventScroll: true });
    nativeCall("scan", { on: true }).catch((error: Error) => finish(error));
  });
}
