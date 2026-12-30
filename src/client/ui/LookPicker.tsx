// Your looks, kit and bike, in one compact picker: a row of coordinated presets, and the colours
// themselves when you want your own. Part of Rider & bike, on the profile (where your rider beside it
// wears what you pick) and during a ride. Looks only: every rider rides the same bike.
import { useState } from "react";
import { APPEARANCE_PARTS, APPEARANCE_PRESETS, appearancePreset, type CyclistAppearance } from "@shared/appearance";
import { BIKE_APPEARANCE_PRESETS, BIKE_PATTERNS, bikeAppearanceEquals, type BikeAppearance } from "@shared/bikeAppearance";
import { useGame } from "../store";
import { useAccount } from "../account";

type Category = "kit" | "bike";
const MAIN_PARTS = new Set(["jersey", "shorts", "accent", "helmet"]);
let lastCategory: Category = "kit";

/** A bike swatch draws its pattern: a band, the rear half, a fade, or the primary alone. */
export function bikeSwatch(style: BikeAppearance): string {
  const { primary: p, secondary: s } = style;
  switch (style.pattern) {
    case "stripe": return `linear-gradient(180deg, ${p} 0 38%, ${s} 38% 62%, ${p} 62%)`;
    case "twotone": return `linear-gradient(90deg, ${p} 0 52%, ${s} 52%)`;
    case "fade": return `linear-gradient(90deg, ${p} 10%, ${s} 90%)`;
    // Dots over the back two thirds; checks in a band across the middle.
    case "speckle": return `linear-gradient(90deg, ${p} 0 32%, transparent 32%), radial-gradient(${s} 1.1px, transparent 1.7px) 0 0 / 5px 5px, ${p}`;
    case "checker": return `linear-gradient(180deg, ${p} 0 30%, transparent 30% 70%, ${p} 70%), repeating-conic-gradient(${s} 0 25%, ${p} 0 50%) 0 0 / 8px 8px`;
    default: return `linear-gradient(90deg, ${p} 0 78%, ${s} 78%)`;
  }
}
const kitSwatch = (c: CyclistAppearance) => `linear-gradient(90deg, ${c.jersey} 0 58%, ${c.shorts} 58% 84%, ${c.accent} 84%)`;

function Colour({ label, value, onChange }: { label: string; value: string; onChange: (hex: string) => void }) {
  return <label className="look-colour"><input type="color" aria-label={label} value={value} onChange={e => onChange(e.target.value)} /><span>{label}</span></label>;
}

export function LookPicker({ className = "" }: { className?: string }) {
  const { myAppearance: kit, myBikeAppearance: bike, setAppearance, setBikeAppearance } = useGame();
  const [category, setCategoryState] = useState<Category>(lastCategory);
  const [customOpen, setCustom] = useState(false), [more, setMore] = useState(false), [why, setWhy] = useState(false);
  // Your own colours come with the paid plan (plans.go: customLooks); the presets are everyone's.
  const canCustomise = useAccount(s => s.status === "signedIn" && !!s.plan?.customLooks), custom = customOpen && canCustomise;
  const riding = location.pathname.startsWith("/play");
  const setCategory = (c: Category) => { lastCategory = c; setCategoryState(c); };
  const kitPreset = appearancePreset(kit), bikePreset = BIKE_APPEARANCE_PRESETS.find(p => bikeAppearanceEquals(p.style, bike));
  const name = category === "kit" ? kitPreset?.name ?? "Your own kit" : bikePreset?.name ?? "Your own paint";

  return <section className={"look-picker " + className} aria-label="Your looks">
    <header>
      <div className="look-tabs" role="tablist" aria-label="Looks">
        {(["kit", "bike"] as const).map(c => <button key={c} type="button" role="tab" aria-selected={category === c} onClick={() => setCategory(c)}>{c === "kit" ? "Kit" : "Bike"}</button>)}
      </div>
      <span className="look-name op-mono">{name}</span>
      {canCustomise
        ? <button type="button" className="look-custom-toggle op-mono" aria-expanded={custom} onClick={() => setCustom(!custom)}>{custom ? "Done" : "Customise"}</button>
        : <button type="button" className="look-custom-toggle op-mono" data-locked aria-expanded={why} aria-label="Customise: with a paid account" onClick={() => setWhy(!why)}><svg viewBox="0 0 12 12" aria-hidden="true"><rect x="2" y="5.5" width="8" height="5.5" rx="1" /><path d="M4 5.5V4a2 2 0 0 1 4 0v1.5" /></svg>Customise</button>}
    </header>
    {why && !canCustomise && <p className="look-locked">Your own colours come with a paid account. Every preset is free.{!riding && <> <a href="/profile/account">Your account ▸</a></>}</p>}
    <div className="look-swatches" role="listbox" aria-label={category === "kit" ? "Kit colours" : "Bike paint"}>
      {category === "kit"
        ? APPEARANCE_PRESETS.map(p => <button key={p.id} type="button" role="option" aria-selected={kitPreset?.id === p.id} title={p.name} aria-label={p.name} onClick={() => setAppearance({ ...p.colors })}><i style={{ background: kitSwatch(p.colors) }} /></button>)
        : BIKE_APPEARANCE_PRESETS.map(p => <button key={p.id} type="button" role="option" aria-selected={bikePreset?.id === p.id} title={p.name} aria-label={p.name} data-bike-preset={p.id} onClick={() => setBikeAppearance({ ...p.style })}><i style={{ background: bikeSwatch(p.style) }} /></button>)}
    </div>
    {custom && category === "kit" && <div className="look-custom">
      <div className="look-colours">
        {APPEARANCE_PARTS.filter(p => more || MAIN_PARTS.has(p.key)).map(({ key, label }) => <Colour key={key} label={label} value={kit[key]} onChange={hex => setAppearance({ ...kit, [key]: hex })} />)}
      </div>
      <button type="button" className="look-more op-mono" onClick={() => setMore(v => !v)}>{more ? "Fewer parts" : "Glasses, gloves, socks, shoes ▸"}</button>
    </div>}
    {custom && category === "bike" && <div className="look-custom look-custom-bike">
      <div className="look-colours">
        <Colour label="Primary" value={bike.primary} onChange={hex => setBikeAppearance({ ...bike, primary: hex })} />
        <Colour label="Secondary" value={bike.secondary} onChange={hex => setBikeAppearance({ ...bike, secondary: hex })} />
      </div>
      <div className="look-choices">
      <div className="look-choice" role="group" aria-label="Pattern">
        <span className="op-mono">Pattern</span>
        {BIKE_PATTERNS.map(p => <button key={p.id} type="button" aria-pressed={bike.pattern === p.id} onClick={() => setBikeAppearance({ ...bike, pattern: p.id })}>{p.name}</button>)}
      </div>
      <div className="look-choice" role="group" aria-label="Finish">
        <span className="op-mono">Finish</span>
        {(["gloss", "satin", "matte"] as const).map(f => <button key={f} type="button" aria-pressed={bike.finish === f} onClick={() => setBikeAppearance({ ...bike, finish: f })}>{f[0].toUpperCase() + f.slice(1)}</button>)}
      </div>
      </div>
    </div>}
  </section>;
}
