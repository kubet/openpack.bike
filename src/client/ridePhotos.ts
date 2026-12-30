// Ride photos: the 3D view kept at the moments worth sharing (a climb's top, a record, the finish,
// or whenever the rider presses Photo), shown with the ride summary beside a ride card to download
// or share. Riders asked for them (211 votes on TrainingPeaks Virtual; Zwift and MyWhoosh make them).
// Kept in memory for this ride only: a few JPEGs of about 150 KB.
import { create } from "zustand";
import { LOGO_HEIGHT, LOGO_OPEN, LOGO_PACK } from "./ui/logoPaths";
import { saveFile } from "./download";

export interface RidePhoto { id: number; label: string; at: number; blob: Blob; url: string }
const MAX_PHOTOS = 8, WIDTH = 1280, QUALITY = .88;
/** Moments the game picks itself stay this far apart (a rider pressing Photo is never held back). */
const AUTO_GAP_MS = 20_000;

export const useRidePhotos = create<{ photos: RidePhoto[] }>(() => ({ photos: [] }));

/** The 3D scene's side (PhotoTaker): asked for a frame, it copies the next one it draws. */
let pending: { label: string; resolve: (ok: boolean) => void } | null = null;
let requestFrame: (() => void) | null = null;
let lastAuto = -Infinity, nextId = 1;

/** A photo of what's on screen now. `auto`: a moment the game chose (spaced out). */
export function takePhoto(label: string, auto = false, now = performance.now()): Promise<boolean> {
  if (!requestFrame || pending) return Promise.resolve(false);
  if (auto) { if (now - lastAuto < AUTO_GAP_MS) return Promise.resolve(false); lastAuto = now; }
  return new Promise(resolve => {
    // No frame drawn within a second (a hidden tab): no photo, and nothing held up.
    const timer = setTimeout(() => { if (pending?.resolve === done) { pending = null; resolve(false); } }, 1000);
    const done = (ok: boolean) => { clearTimeout(timer); resolve(ok); };
    pending = { label, resolve: done }; requestFrame!();
  });
}
/** The scene asks each frame, cheaply, whether to copy it. */
export const photoWanted = () => pending !== null;

/** Called by the scene once a frame: `canvas` holds the frame just drawn (post-processing included)
 *  until the browser presents it, so the copy is made at once. */
export function photoFrame(canvas: HTMLCanvasElement) {
  const job = pending; if (!job) return;
  pending = null;
  try {
    const scale = Math.min(1, WIDTH / canvas.width), copy = document.createElement("canvas");
    copy.width = Math.round(canvas.width * scale); copy.height = Math.round(canvas.height * scale);
    copy.getContext("2d")!.drawImage(canvas, 0, 0, copy.width, copy.height);
    copy.toBlob(blob => {
      if (!blob) { job.resolve(false); return; }
      const photo = { id: nextId++, label: job.label, at: Date.now(), blob, url: URL.createObjectURL(blob) };
      useRidePhotos.setState(s => {
        const photos = [...s.photos, photo];
        for (const old of photos.splice(0, Math.max(0, photos.length - MAX_PHOTOS))) URL.revokeObjectURL(old.url);
        return { photos };
      });
      job.resolve(true);
    }, "image/jpeg", QUALITY);
  } catch { job.resolve(false); }
}

/** The scene registers how to get a frame drawn (and unregisters when it goes: simple mode has none). */
export function photoSource(request: (() => void) | null) { requestFrame = request; if (!request && pending) { pending.resolve(false); pending = null; } }

/** A new ride starts with none. */
export function clearPhotos() {
  for (const p of useRidePhotos.getState().photos) URL.revokeObjectURL(p.url);
  useRidePhotos.setState({ photos: [] }); lastAuto = -Infinity;
}

export interface CardStat { label: string; value: string }
/** The ride card: the photo (or the ride's colours without one), the route, the day and the
 *  numbers, 1080×1350 (the portrait size feeds and stories take whole). */
export async function rideCard(o: { title: string; kicker: string; stats: CardStat[]; photo?: Blob; note?: string }): Promise<Blob> {
  const W = 1080, H = 1350, PHOTO_H = 860, c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d")!;
  await document.fonts?.ready;
  g.fillStyle = "#0b0f14"; g.fillRect(0, 0, W, H);
  if (o.photo) {
    const img = await createImageBitmap(o.photo), s = Math.max(W / img.width, PHOTO_H / img.height);
    g.drawImage(img, (W - img.width * s) / 2, (PHOTO_H - img.height * s) / 2, img.width * s, img.height * s);
    img.close();
  } else {
    const sky = g.createLinearGradient(0, 0, 0, PHOTO_H); sky.addColorStop(0, "#1c3b4a"); sky.addColorStop(1, "#0b0f14");
    g.fillStyle = sky; g.fillRect(0, 0, W, PHOTO_H);
  }
  const fade = g.createLinearGradient(0, PHOTO_H - 320, 0, PHOTO_H + 2); fade.addColorStop(0, "rgba(11,15,20,0)"); fade.addColorStop(1, "#0b0f14");
  g.fillStyle = fade; g.fillRect(0, PHOTO_H - 320, W, 322);
  const X = 72;
  g.fillStyle = "#f5d547"; g.font = '600 30px "JetBrains Mono", monospace'; g.fillText(o.kicker.toUpperCase(), X, PHOTO_H - 120);
  g.fillStyle = "#e6edf3"; g.font = '96px "Bebas Neue", "Inter", sans-serif';
  g.fillText(fit(g, o.title.toUpperCase(), W - 2 * X), X, PHOTO_H - 30);
  const cols = Math.min(3, o.stats.length) || 1, colW = (W - 2 * X) / cols;
  o.stats.slice(0, 6).forEach((st, i) => {
    const x = X + (i % cols) * colW, y = PHOTO_H + 90 + Math.floor(i / cols) * 150;
    g.fillStyle = "rgba(230,237,243,.55)"; g.font = '600 26px "JetBrains Mono", monospace'; g.fillText(st.label.toUpperCase(), x, y);
    g.fillStyle = "#e6edf3"; g.font = '76px "Bebas Neue", "Inter", sans-serif'; g.fillText(fit(g, st.value, colW - 24), x, y + 76);
  });
  if (o.note) { g.fillStyle = "#8fd8a5"; g.font = '500 28px "Inter", sans-serif'; g.fillText(fit(g, o.note, W - 2 * X), X, H - 110); }
  // The wordmark, 40 px tall, standing on the same line as the tag beside it.
  const logo = 40 / LOGO_HEIGHT;
  g.save(); g.translate(X, H - 44 - 40); g.scale(logo, logo);
  for (const part of [LOGO_OPEN, LOGO_PACK]) { g.fillStyle = part.fill; g.fill(new Path2D(part.d)); }
  g.restore();
  g.fillStyle = "rgba(230,237,243,.55)"; g.font = '500 26px "Inter", sans-serif';
  const tag = "Real roads, in the browser"; g.fillText(tag, W - X - g.measureText(tag).width, H - 52);
  return new Promise((resolve, reject) => c.toBlob(b => b ? resolve(b) : reject(new Error("The card could not be drawn.")), "image/png"));
}
/** Shortened with an ellipsis to fit a width. */
function fit(g: CanvasRenderingContext2D, text: string, width: number) {
  if (g.measureText(text).width <= width) return text;
  let t = text; while (t.length > 1 && g.measureText(t + "…").width > width) t = t.slice(0, -1);
  return t + "…";
}

/** A phone or tablet shares the file (its share sheet: Instagram, Messages, Strava's app); a
 *  computer downloads it, to upload where the rider wants. */
export async function shareOrDownload(blob: Blob, filename: string, title: string) {
  const file = new File([blob], filename, { type: blob.type });
  if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title }); return "shared"; }
    catch (e) { if ((e as Error).name === "AbortError") return "cancelled"; }
  }
  await saveFile(blob, filename);
  return "downloaded";
}
