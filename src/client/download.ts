// Hands the rider a file the page made (a ride's .FIT, a photo, a calendar entry): a download in a
// browser; in the OpenPack app, whose web view can't download, the share sheet (Files, AirDrop, apps).
import { isNativeApp, nativeCall, toBase64 } from "./native/bridge";

export async function saveFile(blob: Blob, filename: string) {
  if (isNativeApp()) {
    await nativeCall("save", { name: filename, type: blob.type, data: toBase64(new Uint8Array(await blob.arrayBuffer())) });
    return;
  }
  const url = URL.createObjectURL(blob), a = Object.assign(document.createElement("a"), { href: url, download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
