// Text over riders' heads, in the world: the ghosts (whose ride they are). Bare words in the HUD's
// type, drawn by the DOM over the 3D at a point above the rider, so they read at any distance and
// cost no draw calls. (The draft the wheel you're on gives is the grade card's, GradeProfile.tsx.)
import type { MutableRefObject } from "react";
import { Html } from "@react-three/drei";

/** Height of a tag above the road (m): over a rider's helmet. */
export const TAG_HEIGHT = 1.95;

/** A tag at its parent's origin, hidden until a frame shows it (the DOM doesn't know its rider is hidden). */
export function OverheadTag({ tagRef, tone }: { tagRef: MutableRefObject<HTMLSpanElement | null>; tone?: "ghost-best" | "ghost-ride" }) {
  return <Html center zIndexRange={[20, 0]} style={{ pointerEvents: "none", display: "none" }}>
    <span ref={tagRef} className="overhead-tag" data-tone={tone} />
  </Html>;
}

/** Shows or hides a tag and sets its words, touching the DOM only on a change. */
export function paintTag(tag: HTMLSpanElement | null, text: string | null, tone?: string) {
  const box = tag?.parentElement;
  if (!tag || !box) return;
  const display = text === null ? "none" : "block";
  if (box.style.display !== display) box.style.display = display;
  if (text !== null && tag.textContent !== text) tag.textContent = text;
  if (tone !== undefined && (tag.dataset.tone ?? "") !== tone) { if (tone) tag.dataset.tone = tone; else delete tag.dataset.tone; }
}
