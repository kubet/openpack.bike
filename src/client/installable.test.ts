import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The app installs (Add to Home Screen / Install app): Chrome checked it has no installability
// errors (DevTools' Page.getInstallabilityErrors); this keeps what that took in place.
const PUBLIC = join(import.meta.dir, "../../public");
test("the page links a manifest whose icons are there, at the sizes it says", () => {
  const html = readFileSync(join(PUBLIC, "index.html"), "utf8");
  expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
  expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />');
  const manifest = JSON.parse(readFileSync(join(PUBLIC, "manifest.webmanifest"), "utf8"));
  expect(manifest).toMatchObject({ name: "OpenPack", start_url: "/", display: "standalone" });
  for (const icon of manifest.icons) {
    const file = join(PUBLIC, icon.src);
    expect(existsSync(file)).toBe(true);
    if (icon.type !== "image/png") continue;
    const png = readFileSync(file);
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(icon.sizes);
  }
  // A maskable icon (Android's shapes) and an any-purpose one of at least 512 px.
  expect(manifest.icons.some((i: { purpose: string }) => i.purpose === "maskable")).toBe(true);
  expect(manifest.icons.some((i: { purpose: string; sizes: string }) => i.purpose === "any" && i.sizes === "512x512")).toBe(true);
});
