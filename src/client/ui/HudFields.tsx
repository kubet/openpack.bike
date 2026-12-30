// The HUD rows a rider picks under speed and power (Menu → HUD → Numbers): cadence, heart rate,
// W/kg, average power, normalized power, energy, what's left of the lap or route.
import { selectedTelemetry, useSensors } from "../ble/state";
import { cadenceFromPower } from "../scene/cyclistAnimation";
import type { HudField } from "../hudPrefs";
import { useHud } from "../hudPrefs";
import { getMap } from "../mapClient";
import { freshMetric } from "../rideEffort";
import { liveRef, useGame } from "../store";
import { distance, distanceUnit, useUnits } from "../units";
import { ridePower } from "../ridePower";
import { hrZone } from "../rideAnalysis";

export const HUD_FIELD_LABELS: Record<HudField, string> = { cadence: "Cadence", hr: "Heart rate", wkg: "W/kg", avgPower: "Avg power", np: "NP", energy: "Energy", kcal: "Calories", lap: "Lap / route" };

export function HudFieldRow({ field }: { field: HudField }) {
  // Only the cadence and heart-rate rows read live sensor values; the rest don't redraw with each one.
  const live = field === "cadence" || field === "hr";
  const sensorMode = useSensors(s => s.mode), readings = useSensors(s => live ? s.readings : null), telemetry = selectedTelemetry(), threeSeconds = useHud(s => s.power === "3s");
  void readings;
  const power = useGame(s => threeSeconds ? s.myPower3s : s.myPower), rideTime = useGame(s => s.rideTime), rideEnergy = useGame(s => s.rideEnergy);
  const measuredTime = useGame(s => s.rideMeasuredTime), measuredEnergy = useGame(s => s.rideMeasuredEnergy), unpoweredTime = useGame(s => s.rideUnpoweredTime), pedalledTime = useGame(s => s.ridePedalledTime), trainerPedalledTime = useGame(s => s.rideTrainerPedalledTime);
  // The ride's power as the summary says it (ridePower.ts): a measured ride's own, else called what it was.
  const ride = ridePower({ time: rideTime, energy: rideEnergy, measuredTime, measuredEnergy, unpoweredTime, pedalledTime, trainerPedalledTime }, !!telemetry.powerDevice?.estimated);
  const of = ride.kind === "measured" ? "" : ride.kind === "keyboard" ? " game" : ride.kind === "estimated" ? " est." : " mixed";
  const np = useGame(s => s.rideNp), laps = useGame(s => s.rideLaps), myS = useGame(s => s.myS), kcal = useGame(s => s.rideKcal), kcalFrom = useGame(s => s.rideKcalFrom);
  const units = useUnits(s => s.units);
  const hrMax = useGame(s => s.myHrMax);
  let label: string, value: string | number, unit: string, zone = 0;
  switch (field) {
    case "cadence": {
      const now = performance.now(), measured = sensorMode === "trainer" && freshMetric(telemetry.cadence, now);
      // Unmeasured: the 3D rider's legs while they turn (a fresh reading), else (no 3D drawn: the
      // simple mode, a hidden tab) the same estimate from the watts.
      const legs = now - liveRef.riderCadenceAt < 500 ? liveRef.riderCadence : 0;
      label = "CADENCE"; value = Math.round(measured ? telemetry.cadence!.value : legs || cadenceFromPower(liveRef.myPower)); unit = measured ? "rpm" : "rpm est."; break;
    }
    // (Its zone beside it, as the power's, from a max the rider set: one guessed from age is often 10 bpm off.)
    case "hr": label = "HR"; value = telemetry.heartRate ? Math.round(telemetry.heartRate) : "—"; unit = "bpm"; zone = telemetry.heartRate && hrMax ? hrZone(telemetry.heartRate, hrMax) : 0; break;
    case "wkg": label = "W/KG"; value = (power / liveRef.rideWeightKg).toFixed(1); unit = threeSeconds ? "3 s" : "now"; break;
    case "avgPower": label = "AVG"; value = Math.round(ride.watts); unit = of ? `W${of}` : "W ride"; break;
    // (Normalized power from measured watts: none for the keyboard's game watts, nor a mix with them.)
    case "np": label = "NP"; value = np === null || ride.kind === "keyboard" || ride.kind === "mixed" ? "—" : Math.round(np); unit = "W norm."; break;
    case "energy": label = "ENERGY"; value = Math.round(ride.joules / 1000); unit = `kJ${of}`; break;
    // Estimated (calories.ts): from power, else heart rate with age and sex; the keyboard's watts aren't yours.
    case "kcal": label = "CALORIES"; value = kcalFrom ? Math.round(kcal) : "—"; unit = kcalFrom === "heart" ? "kcal · HR" : kcalFrom ? "kcal est." : "needs power or HR"; break;
    // What's left of the lap (a loop) or the route: on a long one, the number a rider rides by.
    case "lap": {
      const map = getMap(), left = distance(Math.max(0, map.length - myS), units);
      label = map.closed === false ? "ROUTE" : `LAP ${laps + 1}`; value = left.toFixed(left < 10 ? 1 : 0); unit = `${distanceUnit(units)} to go`; break;
    }
  }
  return <div className="ride-stat" data-field={field}><span className="label">{label}{zone > 0 && <span className="ride-zone" data-zone={zone} title={`Heart-rate zone ${zone} · max ${hrMax} bpm`}>Z{zone}</span>}</span><span className="value">{value}</span><span className="unit">{unit}</span></div>;
}
