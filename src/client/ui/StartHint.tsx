// The keyboard's first word: a rider who has not moved off yet is told how (W pedals). In the middle
// cue slot, until they roll or the road's own word takes the slot (RideCue: a climb's foot, after a
// jump along the road); not on a touch screen (its buttons say it), with a controller, in a workout
// (its own word has the slot) or while the ride is held.
import { useEffect, useRef, useState } from "react";
import { TOUCH_ONLY } from "../input";
import { useSensors } from "../ble/state";
import { useGame } from "../store";
import { selectReady, useLoading } from "../loadingStore";
import { useWorkout } from "../workoutPlayer";

export function StartHint() {
  const keyboard = useSensors(s => s.mode === "keyboard" && !s.devices.some(d => d.capabilities.controller));
  // (Every hook on every render: no short-circuit between them.)
  const ready = useLoading(selectReady), stopped = useGame(s => s.summaryOpen || s.paused), held = !ready || stopped;
  const workout = useWorkout(s => !!s.workout && !s.done), mounted = useRef(performance.now());
  const moving = useGame(s => s.myV > 1), cued = useGame(s => s.roadCueAt > mounted.current), [gone, setGone] = useState(false);
  useEffect(() => { if (moving || cued) setGone(true); }, [moving, cued]);
  if (TOUCH_ONLY || !keyboard || gone || moving || cued || held || workout) return null;
  return <div className="hud-workout-cue" role="status" data-start-hint>
    <strong>Hold W to ride</strong><span>A / D steer · Shift attacks · Esc pauses</span>
  </div>;
}
