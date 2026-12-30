// Rides saved in this browser (a guest's saves), newest first, and deleting one.
import { useEffect, useMemo, useState } from "react";
import { deleteSavedRide, listSavedRides, ridersRide } from "../world/savedRides";
import type { SavedRide } from "../rideRecorder";
import { useAccount } from "../account";

export function useSavedRides() {
  const [all, setRides] = useState<SavedRide[]>([]), [loaded, setLoaded] = useState(false);
  // On a browser two riders share, each sees their own (and the ones ridden signed out).
  // (Kept as long as they are: the Rides tab's best power is worked out from them.)
  const status = useAccount(a => a.status), me = useAccount(a => a.user?.id), rides = useMemo(() => all.filter(r => ridersRide(r, status, me)), [all, status, me]);
  useEffect(() => { let alive = true; listSavedRides().then(r => { if (alive) setRides(r); }, () => {}).finally(() => { if (alive) setLoaded(true); }); return () => { alive = false; }; }, []);
  const remove = async (id: string) => { await deleteSavedRide(id).catch(() => {}); setRides(r => r.filter(x => x.id !== id)); };
  return { rides, loaded, remove };
}
