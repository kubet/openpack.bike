// The ride's controls on a touch screen without a trainer (a phone in Safari has no Bluetooth and
// no keyboard): PEDAL toggles pedalling, ATTACK and BRAKE are held. They drive the keyboard rider's
// input (input.ts touchInput), so everything downstream rides as with W, Shift and Space.
import { useEffect, useState, type PointerEvent } from "react";
import { touchInput } from "../input";

/** A button held with a finger: on while pressed (pointer captured, so sliding off still lets go). */
function holdProps(key: "attack" | "brake", set: (on: boolean) => void) {
  const on = (e: PointerEvent<HTMLButtonElement>) => {
    e.preventDefault(); touchInput[key] = true; set(true);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* not a live pointer: lifting it still lets go */ }
  };
  const off = () => { touchInput[key] = false; set(false); };
  return { onPointerDown: on, onPointerUp: off, onPointerCancel: off, onLostPointerCapture: off, onContextMenu: (e: { preventDefault(): void }) => e.preventDefault() };
}

export function TouchControls() {
  const [pedal, setPedal] = useState(touchInput.pedal), [attack, setAttack] = useState(false), [brake, setBrake] = useState(false);
  // Leaving the ride stops pedalling: the next ride starts standing still, as with keys.
  useEffect(() => () => { touchInput.pedal = touchInput.attack = touchInput.brake = false; }, []);
  const toggle = () => { touchInput.pedal = !touchInput.pedal; setPedal(touchInput.pedal); };
  return <div className="touch-controls" role="group" aria-label="Ride controls">
    <button type="button" className="touch-brake" data-held={brake || undefined} aria-label="Brake (hold)" {...holdProps("brake", setBrake)}>Brake</button>
    <button type="button" className="touch-attack" data-held={attack || undefined} aria-label="Attack (hold)" {...holdProps("attack", setAttack)}>Attack</button>
    <button type="button" className="touch-pedal" aria-pressed={pedal} onClick={toggle}>{pedal ? "Pedalling" : "Pedal"}</button>
  </div>;
}
