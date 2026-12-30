// The rider's race access now (raceAccess.ts): signed in, and on measured power.
import { useAccount } from "./account";
import { useSensors } from "./ble/state";
import { onMeasuredPower, raceNeed, type RaceNeed } from "./raceAccess";

const measured = (s: ReturnType<typeof useSensors.getState>) => onMeasuredPower(s.mode, s.sources.power, !!s.devices.find(d => d.id === s.sources.power)?.estimated);

export const raceNeedNow = (): RaceNeed | null => raceNeed(useAccount.getState().status === "signedIn", measured(useSensors.getState()));

/** Kept current as the rider signs in, pairs a trainer or picks the keyboard. */
export function useRaceNeed(): RaceNeed | null {
  const signedIn = useAccount(s => s.status === "signedIn"), power = useSensors(measured);
  return raceNeed(signedIn, power);
}
