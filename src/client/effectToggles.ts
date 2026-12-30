// Reactive effect toggles. Backed by a tiny zustand store so components
// that gate JSX on a toggle (e.g. `<World>`) actually re-render — and
// unmount the gated effect — when the user flips a chip in the perf panel.

import { create } from "zustand";

export type EffectToggle =
  | "minimapWind"
  | "weatherParticles"
  | "dustClouds"
  | "surfaceParticles"
  | "finishLineBurst"
  | "screenShake";

type EffectState = Record<EffectToggle, boolean>;

interface EffectStore {
  effects: EffectState;
  setEffect(key: EffectToggle, value: boolean): void;
}

const DEFAULTS: EffectState = {
  minimapWind: true,
  weatherParticles: true,
  dustClouds: true,
  // Disabled until it is rebuilt without visible cube/card particles.
  surfaceParticles: false,
  finishLineBurst: true,
  screenShake: true,
};

const useEffectStore = create<EffectStore>((set) => ({
  effects: { ...DEFAULTS },
  setEffect(key, value) {
    set((s) => ({ effects: { ...s.effects, [key]: value } }));
  },
}));

/** Subscribe to a single toggle's value from inside a React component. */
export function useIsEffectEnabled(effect: EffectToggle): boolean {
  return useEffectStore((s) => s.effects[effect]);
}

/** Subscribe to the whole toggle map (e.g. for a perf panel). */
export function useEffectToggles(): Readonly<EffectState> {
  return useEffectStore((s) => s.effects);
}

/** Imperative read for places outside React (frame loops, callbacks). */
export function isEffectEnabled(effect: EffectToggle): boolean {
  return useEffectStore.getState().effects[effect];
}

/** Imperative write — triggers re-render of any subscribers. */
export function setEffectEnabled(effect: EffectToggle, enabled: boolean): void {
  useEffectStore.getState().setEffect(effect, enabled);
}
