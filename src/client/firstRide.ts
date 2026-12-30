// The first ride's setup (ui/Onboarding.tsx): asked once, on the loading screen of a rider's first
// ride, of a rider who has neither been through it nor set a weight (riders from before it aren't).
const DONE = "op:onboarded";

export function needsRideSetup(): boolean {
  try { return !localStorage.getItem(DONE) && !localStorage.getItem("op:weight"); } catch { return false; }
}

export function markRideSetupDone() {
  try { localStorage.setItem(DONE, "1"); } catch { /* asked again next visit */ }
}
