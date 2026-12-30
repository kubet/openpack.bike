// Rider & bike: callsign, weight, FTP, kit and bike paint. Saved on this device and
// applied to the next ride (and live, when opened during one). The same settings are the Rider &
// bike tab of the profile (RiderSettings); during a ride they open as this dialog.
import { pausedUntil, pickPref, setPickPref } from "../todayPickState";
import { useEffect, useRef, useState } from "react";
import { typedWeight, useUnits, weight as toWeight } from "../units";
import { createPortal } from "react-dom";
import { MAX_RIDER_KG, MIN_RIDER_KG } from "@shared/bikes";
import { useGame } from "../store";
import { useModalFocus } from "./useModalFocus";
import { LookPicker } from "./LookPicker";
import { renameAccount } from "../account";

/** Saves a typed callsign; signed in, it is the account's name, on every device. */
export function commitCallsign(name: string) {
  const { myName, setName } = useGame.getState(), next = name.trim() || "rider";
  setName(next);
  if (next !== myName) renameAccount(next);
}

export function RiderDialog({ close }: { close: () => void }) {
  const [name, setName] = useState(useGame.getState().myName);
  const finish = () => { commitCallsign(name); close(); };
  const ref = useModalFocus(finish);
  return createPortal(<div className="setup-dialog-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) finish(); }}>
    <section ref={ref} className="setup-dialog rider-dialog" role="dialog" aria-modal="true" aria-label="Rider and bike">
      <header>
        <div><span className="setup-eyebrow">WHO’S RIDING</span><h2>Rider &amp; bike</h2></div>
        <button type="button" data-dialog-close className="setup-close" aria-label="Close rider and bike" onClick={finish}><span aria-hidden="true">✕</span></button>
      </header>
      <div className="setup-dialog-body">
        <RiderSettings name={name} setName={setName} onEnter={finish} />
      </div>
      <footer className="setup-dialog-footer">
        <a className="setup-text-button" href="/animation-lab?tab=appearance" target="_blank" rel="noreferrer">Preview in 3D ↗</a>
        <button type="button" className="setup-primary" onClick={finish}>Done</button>
      </footer>
    </section>
  </div>, document.body);
}

/** A field's text: the saved value, followed while the rider isn't in the field (the account's
 *  settings arrive after a page opened straight on the profile; a field still showing this
 *  device's old value would save it back). `edit` is the rider typing; `leave(commit)` saves on
 *  leaving only what they typed, and a field they only passed through shows the saved value. */
function useSavedText(saved: string) {
  const [text, setText] = useState(saved), ref = useRef<HTMLInputElement>(null), typed = useRef(false);
  useEffect(() => { if (document.activeElement !== ref.current) setText(saved); }, [saved]);
  const edit = (value: string) => { typed.current = true; setText(value); };
  const leave = (commit: () => void) => () => { if (typed.current) { typed.current = false; commit(); } else setText(saved); };
  return [text, setText, ref, edit, leave] as const;
}

/** Callsign, weight, units, FTP, age and sex, kit and paint. The callsign is the caller's (it is
 *  saved when the caller is done with it; `nameField` false: the caller edits it elsewhere, as the
 *  profile does in its heading); the rest saves as it changes. */

export function RiderSettings({ name, setName, onEnter, look = true, nameField = true }: { name: string; setName: (name: string) => void; onEnter: () => void; look?: boolean; nameField?: boolean }) {
  const { myWeightKg, myFtp, myAge, mySex, setName: saveName, setWeight, setFtp, setAgeSex } = useGame();
  const [age, setAgeText, ageRef, editAge, leaveAge] = useSavedText(myAge === null ? "" : String(myAge));
  const [pick, setPick] = useState(pickPref);
  const { units, setUnits } = useUnits();
  // The weight in the rider's units (kept in kg): to the tenth of a kg, or the whole pound.
  const shown = (kg: number, u = units) => String(u === "imperial" ? Math.round(toWeight(kg, u)) : Math.round(kg * 10) / 10);
  const [weight, setWeightText, weightRef, editWeight, leaveWeight] = useSavedText(shown(myWeightKg)), [ftp, setFtpText, ftpRef, editFtp, leaveFtp] = useSavedText(String(myFtp));
  const riding = location.pathname.startsWith("/play");
  const commitWeight = () => { const value = Number(weight); if (Number.isFinite(value) && weight.trim()) { setWeight(typedWeight(value, units, myWeightKg)); setWeightText(shown(useGame.getState().myWeightKg)); } else setWeightText(shown(myWeightKg)); };
  const commitFtp = () => { const w = Number(ftp); if (Number.isFinite(w) && ftp.trim()) { setFtp(w); setFtpText(String(useGame.getState().myFtp)); } else setFtpText(String(myFtp)); };
  const commitAge = () => { const a = Number(age); setAgeSex(age.trim() && Number.isFinite(a) ? a : null, mySex); };
  const myHrMax = useGame(g => g.myHrMax), setHrMax = useGame(g => g.setHrMax), [hrMax, setHrMaxText, hrMaxRef, editHrMax, leaveHrMax] = useSavedText(myHrMax === null ? "" : String(myHrMax));
  // An empty field clears it; a number out of 120-230 (a typo) leaves the one there was.
  const commitHrMax = () => { const v = Number(hrMax); if (!hrMax.trim()) setHrMax(null); else if (Number.isFinite(v) && v >= 120 && v <= 230) setHrMax(v); setHrMaxText(useGame.getState().myHrMax === null ? "" : String(useGame.getState().myHrMax)); };
  // Every number a tile of the same size: its name, then its value and unit (each field as wide as
  // what is in it, in the tiles' monospaced figures, so the unit follows the number).
  const fit = (text: string, least = 2) => ({ width: `${Math.max(least, text.length) + .4}ch` });
  return <div className="rider-settings">
    {nameField && <label className="rider-tile rider-tile-wide"><span>Callsign</span>
      <input className="bare-input" value={name} maxLength={24} autoComplete="off" spellCheck={false} placeholder="rider" onChange={e => setName(e.target.value)} onBlur={() => saveName(name.trim() || "rider")} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); onEnter(); } }} data-modal-initial />
    </label>}
    <div className="rider-head">
      <span className="op-mono">You</span>
      <span className="rider-toggle" role="group" aria-label="Units">{(["metric", "imperial"] as const).map(u => <button key={u} type="button" aria-pressed={units === u} onClick={() => { setUnits(u); setWeightText(shown(useGame.getState().myWeightKg, u)); }}>{u === "metric" ? "km · kg" : "mi · lb"}</button>)}</span>
    </div>
    <div className="rider-tiles">
      <label className="rider-tile" title={`Climbs follow your watts per kilo${riding ? ", from your next ride" : ""}. Private.`}><span>Weight</span>
        <b><input ref={weightRef} className="bare-input" type="number" inputMode="decimal" min={Math.floor(toWeight(MIN_RIDER_KG, units))} max={Math.ceil(toWeight(MAX_RIDER_KG, units))} step={units === "imperial" ? 1 : 0.5} value={weight} style={fit(weight)} onChange={e => editWeight(e.target.value)} onBlur={leaveWeight(commitWeight)} /><i>{units === "imperial" ? "lb" : "kg"}</i></b>
      </label>
      <label className="rider-tile" title="What you can hold for an hour; workouts use it."><span>FTP</span>
        <b><input ref={ftpRef} className="bare-input" type="number" inputMode="numeric" min={50} max={600} step={1} value={ftp} style={fit(ftp)} onChange={e => editFtp(e.target.value)} onBlur={leaveFtp(commitFtp)} /><i>W</i></b>
      </label>
      <div className="rider-tile is-readout" title="Your FTP per kilo: what decides the climbs."><span>W/kg</span><b>{(myFtp / myWeightKg).toFixed(1)}</b></div>
      <label className="rider-tile" title="Optional: for calories from heart rate."><span>Age</span>
        <b><input ref={ageRef} className="bare-input" type="number" inputMode="numeric" aria-label="Age" min={10} max={100} step={1} placeholder="—" value={age} style={fit(age, 1)} onChange={e => editAge(e.target.value)} onBlur={leaveAge(commitAge)} /><i>yrs</i></b>
      </label>
      <div className="rider-tile rider-tile-two" role="group" aria-label="Sex" title="Optional: for calories from heart rate."><span>Sex</span>
        <b className="rider-toggle">{(["female", "male"] as const).map(x => <button key={x} type="button" aria-pressed={mySex === x} onClick={() => setAgeSex(myAge, mySex === x ? null : x)}>{x === "female" ? "Female" : "Male"}</button>)}</b>
      </div>
      <label className="rider-tile" title="Optional: the highest heart rate you've seen (a hard test or a race). Work me out sets its heart bands from it; without it, from your age, which can be 10 bpm out."><span>Max HR</span>
        <b><input ref={hrMaxRef} className="bare-input" type="number" inputMode="numeric" aria-label="Max heart rate" min={120} max={230} step={1} placeholder="—" value={hrMax} style={fit(hrMax, 1)} onChange={e => editHrMax(e.target.value)} onBlur={leaveHrMax(commitHrMax)} /><i>bpm</i></b>
      </label>
      {/* Today's pick (todayPick.ts): Work me out starts on the session picked from your rides; off or
          paused for a week (ill, away), it keeps your last choice. */}
      <div className="rider-tile rider-tile-two" role="group" aria-label="Today's pick" title={pick === "paused" ? `Paused until ${new Date(pausedUntil() ?? Date.now()).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}.` : "Work me out starts on a session picked from your rides, with the reason."}><span>Today's pick</span>
        <b className="rider-toggle">{([["on", "On"], ["pause", "Pause 7 d"], ["off", "Off"]] as const).map(([v, label]) => <button key={v} type="button" aria-pressed={pick === (v === "pause" ? "paused" : v)} onClick={() => { setPickPref(v); setPick(pickPref()); }}>{label}</button>)}</b>
      </div>
    </div>
    {look && <LookPicker className="look-in-panel" />}
  </div>;
}
