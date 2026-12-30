// Buttons for the riding actions, set by pressing them: a Click or Play button, any gamepad button
// (cheap remotes included), or a key (a Bluetooth presentation clicker's Page Up / Page Down too).
// One button does one thing; binding it elsewhere moves it.
import { useEffect, useState } from "react";
import { learnNextButton, useControllers, type ControlAction } from "../ble/controllers";
import { buttonLabel, RIDING_KEYS } from "../ble/keyboardController";
import { OBC_ACTIONS } from "../ble/openBikeControl";

const RIDE_ACTIONS: [ControlAction, string][] = [
  ["shift-up", "Shift harder"], ["shift-down", "Shift easier"], ["steer-left", "Steer left"], ["steer-right", "Steer right"],
  ["brake", "Brake"], ["attack", "Attack"], ["menu", "Pause · menu"], ["photo", "Take a photo"], ["say-numbers", "Say my numbers"], ["mini-view", "Mini view"], ["ride-on", "Give a ride on"],
];
const LEARN_MS = 8000;
const bridge = (id: number) => (OBC_ACTIONS[id as keyof typeof OBC_ACTIONS] ?? String(id)).replaceAll("-", " ");
const actionName = (a: ControlAction) => RIDE_ACTIONS.find(([k]) => k === a)?.[1] ?? a.replaceAll("-", " ");

export function ControllerBindings() {
  const mapping = useControllers(s => s.mapping), setMapping = useControllers(s => s.setMapping);
  const [learning, setLearning] = useState<ControlAction | null>(null), [note, setNote] = useState("");
  useEffect(() => {
    if (!learning) return;
    const done = () => { learnNextButton(null); setLearning(null); };
    learnNextButton(button => {
      const was = useControllers.getState().mapping[button];
      setMapping(button, learning);
      setNote(was && was !== "none" && was !== learning ? `${buttonLabel(button, bridge)} now does ${actionName(learning)} (it was ${actionName(was)}).` : `${buttonLabel(button, bridge)}: ${actionName(learning)}.`);
      done();
    });
    const timeout = setTimeout(() => { setNote("Nothing heard. A Bluetooth remote the browser can't see works through the Open Bike Control app."); done(); }, LEARN_MS);
    // Esc cancels; a riding key (it pedals, steers or brakes) can't be taken.
    const cancel = (e: KeyboardEvent) => {
      if (e.code === "Escape") { e.stopPropagation(); setNote(""); done(); }
      else if (RIDING_KEYS.has(e.code)) { e.preventDefault(); e.stopPropagation(); setNote(`${buttonLabel(`key-${e.code}`)} already rides (pedal, steer or brake): pick another.`); done(); }
    };
    window.addEventListener("keydown", cancel, true);
    return () => { clearTimeout(timeout); learnNextButton(null); window.removeEventListener("keydown", cancel, true); };
  }, [learning, setMapping]);

  return <div className="controller-bindings">
    {RIDE_ACTIONS.map(([action, name]) => {
      const bound = Object.entries(mapping).filter(([, a]) => a === action).map(([b]) => b);
      return <div key={action} className="binding-row" data-learning={learning === action}>
        <span className="binding-name">{name}</span>
        <span className="binding-buttons">{bound.length ? bound.map(b => <span key={b} className="binding-chip">{buttonLabel(b, bridge)}<button type="button" aria-label={`Remove ${buttonLabel(b, bridge)} from ${name}`} onClick={() => setMapping(b, "none")}>×</button></span>) : <i>none</i>}</span>
        <button type="button" className="setup-text-button" onClick={() => { setNote(""); setLearning(learning === action ? null : action); }}>{learning === action ? "Press a button… (Esc)" : "Set button"}</button>
      </div>;
    })}
    <p className="setup-note" role="status">{note || "Hold a gamepad or key shift button to keep shifting. Menus always work with the arrows, A and B."}</p>
  </div>;
}
