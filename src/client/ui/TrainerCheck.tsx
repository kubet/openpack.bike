// Test my trainer: pair, watch readings arrive, see what the trainer can do, and feel one hill, all
// before riding and without an account. Finds a trainer that pairs but ignores the road (another app
// holding control, a firmware update) before the first climb does.
import { useEffect, useRef, useState } from "react";
import { BluetoothUnavailable } from "./BluetoothUnavailable";
import { createPortal } from "react-dom";
import { useModalFocus } from "./useModalFocus";
import { bleManager } from "../ble/manager";
import { useSensors, selectedTelemetry, supportsRole } from "../ble/state";
import { hillVerdict, readingRate, HILL_STEP_MS, TEST_GRADE, type PowerSample } from "../ble/trainerCheck";

type Phase = "idle" | "flat" | "hill" | "done";

export function TrainerCheck({ close }: { close: () => void }) {
  const ref = useModalFocus(close), state = useSensors();
  const trainer = state.devices.find(d => d.id === state.sources.control) ?? state.devices.find(d => d.id === state.sources.power);
  const [phase, setPhase] = useState<Phase>("idle"), [left, setLeft] = useState(0);
  const [verdict, setVerdict] = useState<ReturnType<typeof hillVerdict> | null>(null), [asked, setAsked] = useState<"yes" | "no" | null>(null);
  const times = useRef<number[]>([]), samples = useRef<PowerSample[]>([]), [, tick] = useState(0);
  // Every reading from the trainer: for the rate, and the hill test's power trace.
  useEffect(() => bleManager.subscribe(event => {
    // One notification carries power, cadence and speed readings: count power ones.
    if (event.t !== "data" || event.id !== trainer?.id || event.reading.kind !== "power") return;
    const now = performance.now();
    times.current = [...times.current.filter(t => t > now - 5000), now];
    samples.current.push({ t: now, w: event.reading.value });
  }), [trainer?.id]);
  useEffect(() => { const id = setInterval(() => tick(n => n + 1), 250); return () => clearInterval(id); }, []);
  // Leaving mid-test puts the trainer back as it was.
  const restore = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => () => { restore.current?.(); }, []);

  const pair = () => bleManager.requestAndConnect("control").catch(() => {});
  const pairMeter = () => bleManager.requestAndConnect("power").catch(() => {});
  const canHill = !!trainer?.capabilities.simulation && supportsRole(trainer, "control");

  const runHill = async () => {
    const s = useSensors.getState(), before = { mode: s.controlMode, difficulty: s.difficulty };
    restore.current = async () => { bleManager.updateGrade(0); s.setControlTuning({ difficulty: before.difficulty }); await bleManager.setControlMode(before.mode).catch(() => {}); restore.current = null; };
    setVerdict(null); setAsked(null); samples.current = [];
    try {
      s.setControlTuning({ difficulty: 1 });
      await bleManager.setControlMode("route");
      const step = async (grade: number, name: Phase) => {
        setPhase(name);
        const end = performance.now() + HILL_STEP_MS;
        while (performance.now() < end) {
          bleManager.updateGrade(grade);
          setLeft(Math.ceil((end - performance.now()) / 1000));
          await new Promise(r => setTimeout(r, 250));
        }
        return performance.now();
      };
      const flatEnd = await step(0, "flat"), flat = samples.current.slice();
      const hillEnd = await step(TEST_GRADE, "hill");
      setVerdict(hillVerdict(flat, flatEnd, samples.current.filter(x => x.t > flatEnd), hillEnd));
    } catch (error) {
      useSensors.setState({ error: (error as Error).message });
    } finally {
      await restore.current?.();
      setPhase("done");
    }
  };

  const now = performance.now(), telemetry = selectedTelemetry(now), rate = readingRate(times.current, now);
  const works = verdict?.works ?? (asked === "yes" ? true : asked === "no" ? false : null);
  return createPortal(<div className="setup-dialog-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
    <section ref={ref} className="setup-dialog trainer-check" role="dialog" aria-modal="true" aria-label="Test my trainer">
      <header>
        <div><span className="setup-eyebrow">30-second check · no account needed</span><h2>Test my trainer</h2></div>
        <button type="button" data-dialog-close className="setup-close" aria-label="Close trainer check" onClick={close}><span aria-hidden="true">✕</span></button>
      </header>
      <div className="setup-dialog-body">
        {bleManager.unavailableReason() ? <BluetoothUnavailable reason={bleManager.unavailableReason()!} />
        : !trainer ? <div className="check-step">
          <p>Wake your trainer (turn the pedals), then pair it. Nothing else needs to be connected to it: close Zwift or the maker's app first.</p>
          <div className="check-row">
            <button type="button" className="setup-primary" disabled={state.status !== "idle"} onClick={pair} data-modal-initial>{state.status === "idle" ? "Pair trainer" : "Pairing…"}</button>
            <button type="button" className="setup-text-button" disabled={state.status !== "idle"} onClick={pairMeter}>Power meter instead</button>
          </div>
        </div>
        : <>
          <div className="check-device"><b>{trainer.name}</b><small>{trainer.protocol}</small></div>
          <ul className="check-caps" aria-label="What it can do">
            {([["Power", trainer.capabilities.power], ["Cadence", trainer.capabilities.cadence], ["Hill feel", trainer.capabilities.simulation], ["ERG", trainer.capabilities.erg], ["Virtual gears", trainer.capabilities.erg]] as const).map(([label, ok]) =>
              <li key={label} data-ok={ok}>{ok ? "✓" : "—"} {label}</li>)}
          </ul>
          <dl className="ride-pause-stats check-live">
            <div><dt>Power</dt><dd>{telemetry.power ? Math.round(telemetry.power.value) : "—"}<small>W</small></dd></div>
            <div><dt>Cadence</dt><dd>{telemetry.cadence ? Math.round(telemetry.cadence.value) : "—"}<small>rpm</small></dd></div>
            <div><dt>Readings</dt><dd>{rate.toFixed(1)}<small>/s</small></dd></div>
            <div><dt>Signal</dt><dd>{rate >= .8 ? "Good" : rate > 0 ? "Weak" : "None"}</dd></div>
          </dl>
          {rate === 0 && <p className="ride-save-note" data-error="true">No readings yet. Turn the pedals: most trainers only send while the flywheel moves.</p>}
          {canHill ? <div className="check-step">
            <h3>Feel a hill</h3>
            {phase === "idle" && <><p>Pedal at an easy, steady cadence and keep the same gear. We hold the road flat for 6 seconds, then tilt it to 8 %.</p>
              <button type="button" className="setup-primary" disabled={rate === 0} onClick={runHill}>Start the hill</button></>}
            {(phase === "flat" || phase === "hill") && <p className="check-now" aria-live="polite">{phase === "flat" ? "Flat road" : "8 % climb"} · keep pedalling · {left} s</p>}
            {phase === "done" && <>
              {works === true && <p className="check-ok">Resistance works{verdict?.works ? `: power rose ${Math.round(verdict.rise * 100)} % on the hill (${Math.round(verdict.flatW)} → ${Math.round(verdict.hillW)} W).` : "."} You're ready to ride.</p>}
              {works === false && <div className="check-bad">
                <p>{verdict?.works === false ? `Power barely changed on the hill (${Math.round(verdict.flatW)} → ${Math.round(verdict.hillW)} W).` : "The hill wasn't felt."} Try this:</p>
                <ol><li>Close any other app connected to the trainer (Zwift, the maker's app, a phone nearby).</li><li>Turn the trainer off and on, then pair again.</li><li>Run a spin-down calibration in the maker's app, and update its firmware.</li></ol>
              </div>}
              {works === null && <div className="check-row"><p>Couldn't tell from the power alone. Did the pedals get heavier?</p>
                <button type="button" className="setup-text-button" onClick={() => setAsked("yes")}>Yes, I felt it</button>
                <button type="button" className="setup-text-button" onClick={() => setAsked("no")}>No</button></div>}
              <button type="button" className="setup-text-button" onClick={runHill}>Run it again</button>
            </>}
          </div> : <p className="ride-save-note">This device reports power but doesn't take control, so hills won't change its resistance. You can still ride with it.</p>}
        </>}
        {state.error && <p className="ride-save-note" role="alert" data-error="true">{state.error}</p>}
      </div>
      <footer className="setup-dialog-footer"><span /><button type="button" className="setup-primary" onClick={close}>Done</button></footer>
    </section>
  </div>, document.body);
}
