// Keyboard steering/braking/pedalling. Paired trainer telemetry is resolved in rideEffort.ts.
// `InputSource.poll()` returns normalised pedal/brake in [0,1] each frame.

export interface InputState {
  pedal: number;
  brake: number;
  // -1 = full left, +1 = full right. A/D or ←/→.
  steer: number;
  /** Attack (Shift) held: pedalling surges above threshold on the sprint reserve. */
  attack: boolean;
}

export interface InputSource {
  start(): void;
  stop(): void;
  poll(): InputState;
}

/** Phones and tablets: a touch screen and, as far as a page can tell, no keyboard to ride with. */
export const TOUCH_ONLY=typeof matchMedia==="function"&&matchMedia("(hover: none) and (pointer: coarse)").matches;

/** The on-screen ride controls (TouchControls, on touch screens): pedalling is toggled on and off
 *  (a held finger for a whole ride is no way to ride), attack and brake are held. The keyboard
 *  source reads them with its keys, so the ride, the server and races see one input. */
export const touchInput={pedal:false,attack:false,brake:false};

export function focusRideCanvas(){
  const canvas=document.querySelector<HTMLCanvasElement>(".play-root canvas[data-engine]");
  if(canvas){canvas.tabIndex=0;if(!canvas.hasAttribute("aria-label"))canvas.setAttribute("aria-label","Ride view");canvas.focus({preventScroll:true});}
}

export class KeyboardSource implements InputSource {
  private pedal = 0;
  private brake = 0;
  private steer = 0;
  // Targets are set instantly by key events; smoothing happens during poll().
  private targetPedal = 0;
  private targetBrake = 0;
  private targetSteer = 0;

  private down = new Set<string>();

  private onDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (e.ctrlKey || e.metaKey || e.altKey || target?.isContentEditable ||
        /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? "")) return;
    const k = e.code;
    if(k==="Space" && target?.closest?.("button,a,[role=button]"))return;
    if(["KeyW","KeyS","KeyA","KeyD","ArrowUp","ArrowDown","ArrowLeft","ArrowRight","Space"].includes(k))e.preventDefault();
    this.down.add(k);
    if (k === "KeyW" || k === "ArrowUp") this.targetPedal = 1;
    if (k === "Space" || k === "KeyS" || k === "ArrowDown") this.targetBrake = 1;
    this.recomputeSteer();
  };
  private onUp = (e: KeyboardEvent) => {
    const k = e.code;
    this.down.delete(k);
    if ((k === "KeyW" || k === "ArrowUp") && !this.down.has("KeyW") && !this.down.has("ArrowUp"))
      this.targetPedal = 0;
    if (
      (k === "Space" || k === "KeyS" || k === "ArrowDown") &&
      !this.down.has("Space") &&
      !this.down.has("KeyS") &&
      !this.down.has("ArrowDown")
    )
      this.targetBrake = 0;
    this.recomputeSteer();
  };
  private onBlur = () => {
    this.down.clear();
    this.targetPedal = this.targetBrake = this.targetSteer = 0;
    // A held finger can't outlast leaving the page; the pedalling toggle stays as the rider set it.
    touchInput.attack = touchInput.brake = false;
  };

  // Compute steer from currently-held keys. A/← = -1, D/→ = +1, both = 0.
  private recomputeSteer() {
    const left = this.down.has("KeyA") || this.down.has("ArrowLeft") ? 1 : 0;
    const right = this.down.has("KeyD") || this.down.has("ArrowRight") ? 1 : 0;
    this.targetSteer = right - left;
  }

  start() {
    window.addEventListener("keydown", this.onDown);
    window.addEventListener("keyup", this.onUp);
    window.addEventListener("blur", this.onBlur);
  }
  stop() {
    window.removeEventListener("keydown", this.onDown);
    window.removeEventListener("keyup", this.onUp);
    window.removeEventListener("blur", this.onBlur);
    this.onBlur();
  }

  poll(): InputState {
    // First-order smoothing — feels less binary than 0/1 toggling.
    const k = 0.15;
    this.pedal += (Math.max(this.targetPedal, touchInput.pedal ? 1 : 0) - this.pedal) * k;
    this.brake += (Math.max(this.targetBrake, touchInput.brake ? 1 : 0) - this.brake) * k;
    // Steer ramps a touch faster so the bike feels responsive.
    this.steer += (this.targetSteer - this.steer) * 0.22;
    return { pedal: this.pedal, brake: this.brake, steer: this.steer, attack: this.down.has("ShiftLeft") || this.down.has("ShiftRight") || touchInput.attack };
  }
}
