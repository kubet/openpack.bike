// Chip rows (role=radiogroup) answer the arrow keys as WAI-ARIA's radio group does: ←/↑ and →/↓ move
// to the previous or next chip and choose it (wrapping round). Ahead of the page's own arrow keys
// (the home's route list, the ride's steering): on a chip, the arrows are the chips'.
const KEYS: Record<string, -1 | 1> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };

export function installRadioKeys() {
  window.addEventListener("keydown", e => {
    const el = document.activeElement as HTMLElement | null, step = KEYS[e.key];
    if (!step || !el || el.getAttribute("role") !== "radio" || e.altKey || e.ctrlKey || e.metaKey) return;
    const group = el.closest('[role="radiogroup"]');
    if (!group) return;
    const radios = [...group.querySelectorAll<HTMLElement>('[role="radio"]')].filter(r => !(r as HTMLButtonElement).disabled);
    const i = radios.indexOf(el);
    if (i < 0) return;
    e.preventDefault(); e.stopPropagation();
    const next = radios[(i + step + radios.length) % radios.length];
    next.focus(); next.click();
  }, true);
}
