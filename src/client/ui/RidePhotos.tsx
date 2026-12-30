// The ride's photos in its summary: pick one, save it, or make the ride card (the photo with the
// route and the numbers) to share or download.
import { useEffect, useState } from "react";
import { rideCard, shareOrDownload, takePhoto, useRidePhotos, type CardStat } from "../ridePhotos";

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "ride";

export function RidePhotos({ title, kicker, stats, note }: { title: string; kicker: string; stats: CardStat[]; note?: string }) {
  const photos = useRidePhotos(s => s.photos), [pick, setPick] = useState<number | null>(null), [status, setStatus] = useState("");
  // None yet (a ride ended early): the view behind the summary is one.
  useEffect(() => { if (!useRidePhotos.getState().photos.length) void takePhoto("Your ride"); }, []);
  const chosen = photos.find(p => p.id === pick) ?? photos.at(-1);
  const card = async () => {
    setStatus("Drawing…");
    try {
      const blob = await rideCard({ title, kicker, stats, note, photo: chosen?.blob });
      const how = await shareOrDownload(blob, `openpack-${slug(title)}.png`, title);
      setStatus(how === "shared" ? "Shared." : how === "downloaded" ? "Saved to your downloads." : "");
    } catch (e) { setStatus((e as Error).message); }
  };
  return <div className="ride-photos">
    {photos.length > 0 && <div className="ride-photos-strip" role="group" aria-label="Photos from this ride">
      {photos.map(p => <button key={p.id} type="button" aria-pressed={p === chosen} title={p.label} onClick={() => setPick(p.id)}><img src={p.url} alt={p.label} /></button>)}
    </div>}
    <button type="button" className="setup-text-button" onClick={card}>Ride card ↗</button>
    {chosen && <button type="button" className="setup-text-button" onClick={() => void shareOrDownload(chosen.blob, `openpack-${slug(title)}-${chosen.id}.jpg`, chosen.label)}>Save photo</button>}
    {status && <small role="status">{status}</small>}
  </div>;
}
