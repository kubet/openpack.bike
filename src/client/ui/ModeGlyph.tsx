// A glyph for each ride mode (ridePlan.ts), in the game's icon style (the device roles', the
// onboarding's): a 24-unit grid, 1.5 strokes with round ends, drawn in the text's colour.
import type { RideMode } from "../ridePlan";

/** `d`: the strokes; `solid`: shapes filled in; `tint`: a shape filled faintly (the workout's area). */
const GLYPHS: Record<RideMode, { d: string; solid?: string; tint?: boolean }> = {
  // The open road, to the horizon.
  free: { d: "M4 21 10 3.5M20 21 14 3.5M12 21v-3M12 14.5v-2.5M12 9v-1.6" },
  // A workout's power: warm up, two efforts with a rest between, cool down.
  workout: { d: "M3 20v-4h3V6h4v8h4V6h4v10h3v4Z", tint: true },
  // How hard today feels: the dial Work me out builds the session from.
  coach: { d: "M4.2 17.5a8 8 0 1 1 15.6 0M12 17.5l4-6M6.6 10.6l1.3 1M12 7.5v1.6M17.4 10.6l-1.3 1", solid: "M12 19.1a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2Z" },
  // The finish flag.
  race: { d: "M5 21V4M5 4.5h14v9H5", solid: "M5 4.5h4.67V9H5ZM14.33 4.5H19V9h-4.67ZM9.67 9h4.66v4.5H9.67Z" },
  // Riding with friends.
  group: { d: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM3.5 20a5.5 5.5 0 0 1 11 0M16 11a2.5 2.5 0 1 0 0-5M17.5 14.6A5 5 0 0 1 20.5 19" },
  // Your best ride, riding again beside you.
  ghost: { d: "M5.5 20.5V11a6.5 6.5 0 0 1 13 0v9.5l-2.17-1.6-2.16 1.6L12 18.9l-2.17 1.6-2.16-1.6Z", solid: "M10 12.2a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4ZM14 12.2a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4Z" },
};

export function ModeGlyph({ mode }: { mode: RideMode }) {
  const g = GLYPHS[mode];
  return <svg className="op-mode-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={g.d} {...(g.tint ? { fill: "currentColor", fillOpacity: 0.3 } : {})} />
    {g.solid && <path d={g.solid} fill="currentColor" stroke="none" />}
  </svg>;
}
