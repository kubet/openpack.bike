// A first ride's setup, on its loading screen while the world loads: who's riding (callsign, weight
// for the climbs, FTP for workouts, a "don't know" estimate from how you ride), then the trainer and
// heart rate, paired and read live (or the keyboard for now). It is the rider's to finish: loaded or
// not, the ride waits for it (Save while the world loads, Ride once it has), and only then joins the
// room, with this weight and name. No account: that is asked for only when a ride is saved to one.
import { useEffect, useState } from "react";
import { typedWeight, useUnits } from "../units";
import { MAX_RIDER_KG, MIN_RIDER_KG } from "@shared/bikes";
import { useGame } from "../store";
import { useLoading } from "../loadingStore";
import { markRideSetupDone } from "../firstRide";
import { useModalFocus } from "./useModalFocus";
import { commitCallsign } from "./RiderDialog";
import { BluetoothUnavailable } from "./BluetoothUnavailable";
import { bleManager } from "../ble/manager";
import { useSensors, selectedTelemetry } from "../ble/state";
import { freshMetric } from "../rideEffort";
import type { SensorKind } from "../ble/types";
import { TOUCH_ONLY } from "../input";

const LB = 2.20462;
/** "Don't know" FTP: watts per kilo for how someone rides (Zwift-like estimates). */
const LEVELS = [{ id: "new", label: "New to riding", wkg: 2 }, { id: "regular", label: "I ride regularly", wkg: 2.8 }, { id: "trains", label: "I train or race", wkg: 3.5 }] as const;

type Step = "you" | "devices";

/** `worldReady`: the ride can be shown now (the last button says Ride, not Save); `pct`: how far the
 *  world has loaded until then. */
export function Onboarding({ worldReady, pct }: { worldReady: boolean; pct: number }) {
  const [step, setStep] = useState<Step>("you");
  const finish = () => { markRideSetupDone(); useLoading.getState().closeSetup(); };
  // Escape steps back; it never throws away what was typed.
  const ref = useModalFocus(() => { if (step === "devices") setStep("you"); });
  // Each step starts at its first field (on a phone, not by opening the keyboard).
  useEffect(() => { if (!(TOUCH_ONLY && step === "you")) ref.current?.querySelector<HTMLElement>("[data-step-initial]")?.focus({ preventScroll: true }); }, [step]);
  const { setWeight, setFtp } = useGame();
  const [name, setName] = useState(() => { const n = useGame.getState().myName; return n === "rider" ? "" : n; });
  const [unit, setUnit] = useState<"kg" | "lb">(() => useUnits.getState().units === "imperial" ? "lb" : "kg");
  const [weight, setWeightText] = useState(""), [ftp, setFtpText] = useState(""), [level, setLevel] = useState("");
  const kg = Number(weight) / (unit === "lb" ? LB : 1), weightOk = weight.trim() !== "" && kg >= MIN_RIDER_KG && kg <= MAX_RIDER_KG;
  const ftpTyped = Number(ftp), ftpOk = ftp.trim() !== "" && ftpTyped >= 50 && ftpTyped <= 600;
  const estimate = weightOk && level ? Math.round(LEVELS.find(l => l.id === level)!.wkg * kg) : null;
  const next = () => {
    commitCallsign(name);
    // As Rider & bike keeps it: what was typed (156 lb went in as 71 kg, 157 lb back).
    setWeight(typedWeight(Number(weight), unit === "lb" ? "imperial" : "metric", useGame.getState().myWeightKg));
    // A rider who weighs in pounds reads miles and feet too (changeable in Rider & bike).
    useUnits.getState().setUnits(unit === "lb" ? "imperial" : "metric");
    if (ftpOk) setFtp(Math.round(ftpTyped)); else if (estimate) setFtp(estimate);
    setStep("devices");
  };
  return <section ref={ref} className="setup-dialog onboarding" role="dialog" aria-modal="true" aria-labelledby="onboard-title" data-step={step}>
    <header>
      <div>
        <span className="setup-eyebrow">First ride · {step === "you" ? 1 : 2} of 2</span>
        {/* A phone starts on the title: a field would open the keyboard over the card. */}
        <h2 id="onboard-title" tabIndex={-1} data-modal-initial={TOUCH_ONLY || undefined}>{step === "you" ? "About you" : "Your trainer"}</h2>
      </div>
      <ol className="onboard-steps" aria-hidden="true"><li data-on="true" /><li data-on={step === "devices"} /></ol>
    </header>
    <form className="setup-dialog-body" id="onboard-form" onSubmit={e => { e.preventDefault(); if (step === "you") { if (weightOk) next(); } else finish(); }}>
      {step === "you" ? <>
        <label className="route-field rider-weight">Callsign <em className="onboard-optional">optional</em>
          <span className="rider-weight-row"><input type="text" data-step-initial value={name} maxLength={24} autoComplete="nickname" spellCheck={false} placeholder="rider" onChange={e => setName(e.target.value)} /></span>
          <small>Shown over your rider and on the segment boards.</small>
        </label>
        <label className="route-field rider-weight">Weight
          <span className="rider-weight-row">
            <input type="number" inputMode="decimal" placeholder={unit === "kg" ? "e.g. 72" : "e.g. 160"} value={weight} onChange={e => setWeightText(e.target.value)} aria-describedby="onboard-weight-note" />
            <span className="onboard-unit" role="group" aria-label="Weight unit">{(["kg", "lb"] as const).map(u => <button key={u} type="button" aria-pressed={unit === u} onClick={() => setUnit(u)}>{u}</button>)}</span>
          </span>
          <small id="onboard-weight-note">On a trainer or power meter, climbs follow your watts per kilo, as outside. Kept private.</small>
        </label>
        <label className="route-field rider-weight">FTP <em className="onboard-optional">optional</em>
          <span className="rider-weight-row"><input type="number" inputMode="numeric" placeholder="watts" value={ftp} onChange={e => { setFtpText(e.target.value); setLevel(""); }} /><span className="onboard-unit-label">W</span></span>
          <small>The power you can hold for about an hour: workouts are set from it.</small>
        </label>
        {!ftpOk && <div className="onboard-levels" role="radiogroup" aria-label="Don't know your FTP? How do you ride?">
          <span>Don't know? How do you ride?</span>
          {LEVELS.map(l => <button key={l.id} type="button" role="radio" aria-checked={level === l.id} onClick={() => setLevel(l.id)}>{l.label}</button>)}
          {estimate && <small>We'll start from about {estimate} W; the ramp test in the ride menu finds the real number.</small>}
        </div>}
      </> : <Devices />}
    </form>
    <footer className="setup-dialog-footer">
      {step === "you"
        ? <button type="button" className="setup-text-button" onClick={finish}>Skip</button>
        : <button type="button" className="setup-text-button" onClick={() => setStep("you")}>Back</button>}
      <span className="onboard-world" data-ready={worldReady}>{worldReady ? "World ready" : `World ${pct}%`}</span>
      {step === "you"
        ? <button type="submit" form="onboard-form" className="setup-primary" disabled={!weightOk}>Next</button>
        : <button type="submit" form="onboard-form" className="setup-primary" data-ride-now={worldReady}>{worldReady ? "Ride" : "Done"}</button>}
    </footer>
  </section>;
}

/** The trainer (or a power meter) and a heart-rate sensor: pair, then see them read. Nothing paired
 *  rides the keyboard. */
function Devices() {
  const state = useSensors(), [, tick] = useState(0);
  useEffect(() => { const id = setInterval(() => tick(n => n + 1), 500); return () => clearInterval(id); }, []);
  const reason = bleManager.unavailableReason();
  const now = performance.now(), t = selectedTelemetry(now), busy = state.status !== "idle";
  const trainer = state.devices.find(d => d.id === state.sources.control) ?? state.devices.find(d => d.id === state.sources.power);
  const heart = state.devices.find(d => d.id === state.sources.hr);
  const pair = (kind: SensorKind) => () => { bleManager.requestAndConnect(kind).catch(() => {}); };
  const pairing = (kind: "control" | "power" | "hr") => busy && state.pairing === kind;
  const watts = freshMetric(t.power, now, 3500) ? Math.round(t.power!.value) : null;
  const caps = trainer ? ([["Hill feel", trainer.capabilities.simulation], ["ERG", trainer.capabilities.erg], ["Virtual gears", trainer.capabilities.erg]] as const).filter(([, ok]) => ok).map(([label]) => label) : [];
  return <>
    {reason ? <BluetoothUnavailable reason={reason} /> : <ul className="onboard-devices">
      <li data-paired={!!trainer}>
        <Icon d="M5 4v16M12 4v16M19 4v16M2 8h6M9 16h6M16 10h6" />
        <div>
          <b>{trainer ? trainer.name : "Smart trainer"}</b>
          <small>{trainer ? [trainer.protocol, ...caps].join(" · ") : "Turn the pedals to wake it, and close Zwift or the maker's app first."}</small>
        </div>
        {trainer
          ? <span className="onboard-live" data-live={watts !== null}>{watts !== null ? <>{watts}<small>W</small></> : "Pedal"}</span>
          : <button type="button" className="onboard-pair" data-step-initial disabled={busy} onClick={pair("control")}>{pairing("control") ? "Pairing…" : "Pair"}</button>}
        {!trainer && <button type="button" className="setup-text-button onboard-alt" disabled={busy} onClick={pair("power")}>{pairing("power") ? "Pairing…" : "Power meter instead"}</button>}
      </li>
      <li data-paired={!!heart}>
        <Icon d="M20 5c-3-3-7-1-8 1-1-2-5-4-8-1-5 5 3 11 8 15 5-4 13-10 8-15Z" />
        <div><b>Heart rate</b><small>{heart ? heart.name : "A strap, or a watch that broadcasts it. Optional."}</small></div>
        {heart
          ? <span className="onboard-live" data-live={t.heartRate !== undefined}>{t.heartRate !== undefined ? <>{Math.round(t.heartRate)}<small>bpm</small></> : "Waiting"}</span>
          : <button type="button" className="onboard-pair" disabled={busy} onClick={pair("hr")}>{pairing("hr") ? "Pairing…" : "Pair"}</button>}
      </li>
    </ul>}
    {state.error && <p className="ride-save-note" role="alert" data-error="true">{state.error}</p>}
    <p className="onboard-note">{TOUCH_ONLY
      ? trainer ? "Gears, resistance and controllers are in the ride menu." : "No trainer yet? Pair one any time from the ride menu."
      : trainer ? "[ and ] shift gears, as do a controller's buttons. Esc pauses." : "No trainer? Ride with the keyboard: W pedals, Shift attacks. Pair one any time from the ride menu (Esc)."}</p>
  </>;
}

function Icon({ d }: { d: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
}
