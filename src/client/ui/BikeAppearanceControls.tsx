import { BIKE_APPEARANCE_PRESETS, BIKE_PATTERNS, bikeAppearanceEquals, type BikeAppearance } from "@shared/bikeAppearance";
import { bikeSwatch } from "./LookPicker";

/** The bike's paint for the animation lab: presets, the two colours, the pattern and the finish. */
export function BikeAppearanceControls({ value, onChange }: { value: BikeAppearance; onChange: (style: BikeAppearance) => void }) {
  const preset = BIKE_APPEARANCE_PRESETS.find(p => bikeAppearanceEquals(value, p.style));
  return <section className="bike-appearance" aria-label="Bike styling">
    <div className="appearance-heading"><strong>BIKE PAINT</strong><span>{preset?.name ?? "Your own paint"}</span></div>
    <div className="bike-livery-presets">
      {BIKE_APPEARANCE_PRESETS.map(p => <button type="button" key={p.id} data-bike-preset={p.id} aria-pressed={preset?.id === p.id} onClick={() => onChange({ ...p.style })}>
        <span className="appearance-swatch" style={{ background: bikeSwatch(p.style) }} /><strong>{p.name}</strong>
      </button>)}
    </div>
    <div className="appearance-colors">
      <label><input type="color" aria-label="Primary" value={value.primary} onChange={e => onChange({ ...value, primary: e.target.value })} /><span>Primary</span></label>
      <label><input type="color" aria-label="Secondary" value={value.secondary} onChange={e => onChange({ ...value, secondary: e.target.value })} /><span>Secondary</span></label>
    </div>
    <label className="bike-finish">Pattern<select aria-label="Bike pattern" value={value.pattern} onChange={e => onChange({ ...value, pattern: e.target.value as BikeAppearance["pattern"] })}>{BIKE_PATTERNS.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    <label className="bike-finish">Finish<select aria-label="Bike finish" value={value.finish} onChange={e => onChange({ ...value, finish: e.target.value as BikeAppearance["finish"] })}><option value="gloss">Gloss</option><option value="satin">Satin</option><option value="matte">Matte</option></select></label>
  </section>;
}
