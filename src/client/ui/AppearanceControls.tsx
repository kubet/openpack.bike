import { APPEARANCE_PARTS, APPEARANCE_PRESETS, appearancePreset, type CyclistAppearance } from "@shared/appearance";

export function AppearanceControls({ value, onChange, compact = false }: {
  value: CyclistAppearance; onChange: (appearance: CyclistAppearance) => void; compact?: boolean;
}) {
  const preset = appearancePreset(value);
  const shuffle = () => {
    const current = APPEARANCE_PRESETS.findIndex((candidate) => candidate.id === preset?.id);
    const next = (Math.max(0, current) + 1 + Math.floor(Math.random() * (APPEARANCE_PRESETS.length - 1))) % APPEARANCE_PRESETS.length;
    onChange({ ...APPEARANCE_PRESETS[next].colors });
  };
  return (
    <div className={"appearance-controls" + (compact ? " appearance-compact" : "")}>
      <div className="appearance-heading"><span>{preset?.name ?? "Custom kit"}</span><button type="button" onClick={shuffle} title="Choose another coordinated look">Shuffle</button></div>
      {compact ? (
        <select aria-label="Rider colour preset" value={preset?.id ?? "custom"} onChange={(event) => {
          const selected = APPEARANCE_PRESETS.find((candidate) => candidate.id === event.target.value);
          if (selected) onChange({ ...selected.colors });
        }}>
          {!preset && <option value="custom">Custom kit</option>}
          {APPEARANCE_PRESETS.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
        </select>
      ) : (
        <div className="appearance-presets">
          {APPEARANCE_PRESETS.map((candidate) => (
            <button type="button" key={candidate.id} aria-pressed={preset?.id === candidate.id} onClick={() => onChange({ ...candidate.colors })}>
              <span className="appearance-swatch" style={{ background: `linear-gradient(110deg, ${candidate.colors.helmet} 0 24%, ${candidate.colors.jersey} 24% 66%, ${candidate.colors.shorts} 66% 86%, ${candidate.colors.accent} 86%)` }} />
              <span>{candidate.name}</span>
            </button>
          ))}
        </div>
      )}
      <details className="appearance-custom" open={!compact}>
        <summary>Individual colours</summary>
        <div className="appearance-colors">
          {APPEARANCE_PARTS.map(({ key, label }) => (
            <label key={key}><input type="color" aria-label={label} value={value[key]} onChange={(event) => onChange({ ...value, [key]: event.target.value })} /><span>{label}</span></label>
          ))}
        </div>
      </details>
      <p className="appearance-hint">Saved to your rider · Visible to the pack</p>
    </div>
  );
}
