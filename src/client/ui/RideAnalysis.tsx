// A signed-in rider's ride as the account analyses it (backend/internal/analysis): four numbers on
// top and the rest in More numbers; what stood out; the ride over its distance (the height, one of
// power, heart rate or speed over it); the power curve against the rider's 90 days; the climbs; the
// zones; and in More, where the energy went (what only a game that knows its own physics can say:
// the air, the tyres, the climbing, and what the pack carried), W′, heart against power, and how
// honest the data was. Everything explains itself.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useModalFocus } from "./useModalFocus";
import { fetchRideAnalysis, type Fitness, type RideAnalysisDoc } from "../accountAnalysis";
import { standouts } from "../rideStandouts";
import { POWER_ZONES } from "../rideAnalysis";
import { climb, climbUnit, distance, distanceUnit, speed, useUnits, type Units } from "../units";
import { formatRideTime } from "./RideSave";
import { ACCENT, GRID, MUTED, sized, useWidth } from "./chartKit";
import { rideHero, type Tile } from "../ridePage";
import { More, NumberRow, RideChart } from "./ScreenParts";

const HR_ZONES = ["Recovery", "Endurance", "Tempo", "Threshold", "Maximum"];
const SOURCE: Record<RideAnalysisDoc["summary"]["power"]["source"], string> = { measured: "Measured power", mixed: "Partly keyboard power", estimated: "Power estimated from wheel speed", keyboard: "Keyboard ride", none: "No power" };
const CURVE_MARKS: [number, string][] = [[1, "1s"], [5, "5s"], [30, "30s"], [60, "1m"], [300, "5m"], [1200, "20m"], [3600, "1h"]];
const kj = (v: number) => v >= 100 ? Math.round(v).toString() : v.toFixed(1);
const durationLabel = (s: number) => s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${+(s / 3600).toFixed(1)} h`;

/** Energy in and out, the same total both ways (the analysis's account balances): what the legs
 *  and the descents put in, what the air, the tyres, the climbing and the chain took. */
function flows(e: RideAnalysisDoc["energy"]) {
  const into = [
    { id: "legs", label: "Your legs", kj: e.pedal },
    { id: "descents", label: "Descents", kj: e.gravityDown },
    { id: "carried", label: "Speed you carried in", kj: Math.max(0, -e.kinetic) },
    { id: "other", label: "Unaccounted", kj: Math.max(0, -e.residual) },
  ];
  const out = [
    { id: "air", label: "Air", kj: e.aero },
    { id: "tyres", label: "Tyres", kj: e.rolling },
    { id: "climbing", label: "Climbing", kj: e.gravityUp },
    { id: "chain", label: "Chain", kj: e.drivetrain },
    { id: "speed", label: "Speed you finished with", kj: Math.max(0, e.kinetic) },
    { id: "other", label: "Unaccounted", kj: Math.max(0, e.residual) },
  ];
  // Parts under half a percent are noise next to the rest (the quality line still gives the balance).
  const total = into.reduce((t, p) => t + p.kj, 0), shown = (parts: typeof into) => parts.filter(p => p.kj >= 0.005 * total);
  return { into: shown(into), out: shown(out), total };
}

function EnergyBar({ parts, total, label }: { parts: { id: string; label: string; kj: number }[]; total: number; label: string }) {
  return <div className="analysis-flow">
    <span className="analysis-flow-label op-mono">{label}</span>
    <div className="analysis-flow-bar" role="img" aria-label={`${label}: ${parts.map(p => `${p.label} ${kj(p.kj)} kJ`).join(", ")}`}>
      {parts.map(p => <i key={p.id} data-part={p.id} style={{ width: `${p.kj / total * 100}%` }} title={`${p.label}: ${kj(p.kj)} kJ`} />)}
    </div>
    <ul className="analysis-flow-legend op-mono">{parts.map(p => <li key={p.id} data-part={p.id}><i />{p.label}<b>{kj(p.kj)}<small>kJ</small></b><span>{Math.round(p.kj / total * 100)}%</span></li>)}</ul>
  </div>;
}

/** `fallback`: the ride's own page in this browser, offered when the account has no analysis of it. */
export function RideAnalysis({ rideId, title, startedAt, fitness, close, fallback, actions }: { rideId: string; title: string; startedAt: number; fitness: Fitness | null; close: () => void; fallback?: () => void; /** The kept ride's actions (.FIT, delete), beside the close. */ actions?: ReactNode }) {
  const ref = useModalFocus(close), units = useUnits(s => s.units);
  const [state, setState] = useState<{ a: RideAnalysisDoc } | { error: string } | null>(null);
  useEffect(() => { let live = true; fetchRideAnalysis(rideId).then(r => { if (live) setState(r.ok ? { a: r.analysis } : { error: r.message }); }); return () => { live = false; }; }, [rideId]);
  const a = state && "a" in state ? state.a : null;

  return createPortal(<div className="setup-dialog-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
    <section ref={ref} className="setup-dialog ride-detail ride-analysis" role="dialog" aria-modal="true" aria-label={`${title}: ride analysis`}>
      <header>
        <div><span className="setup-eyebrow">{new Date(startedAt).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}{a ? ` · ${SOURCE[a.summary.power.source]}` : ""}</span><h2>{title}</h2></div>
        {actions}
        <button type="button" data-dialog-close className="setup-close" aria-label="Close ride analysis" onClick={close}><span aria-hidden="true">✕</span></button>
      </header>
      <div className="setup-dialog-body">
        {!state && <p className="ride-detail-note" role="status">Analysing your ride…</p>}
        {state && "error" in state && <>
          <p className="ride-detail-note" role="alert">{state.error}</p>
          {fallback && <button type="button" className="setup-text-button" onClick={fallback}>Open its page in this browser ▸</button>}
        </>}
        {a && <AnalysisBody a={a} units={units} fitness={fitness} rideId={rideId} />}
      </div>
    </section>
  </div>, document.body);
}

function AnalysisBody({ a, units, fitness, rideId }: { a: RideAnalysisDoc; units: Units; fitness: Fitness | null; rideId: string }) {
  const s = a.summary, p = s.power, measured = p.source === "measured" || p.source === "mixed" || p.source === "estimated";
  // Four on top (average power, or with none measured average speed); the rest in More numbers.
  const { hero, more } = rideHero({ distanceM: s.distanceM, time: formatRideTime(s.movingS), climbM: s.climbM, avgPowerW: measured ? p.avg : null, avgSpeedMs: s.avgSpeed }, units);
  const rest: Tile[] = [
    ...more,
    ...(p.source !== "none" ? [...(measured ? [] : [{ label: "Game watts", value: String(Math.round(p.avg)), unit: "W" }]), { label: "Max power", value: String(Math.round(p.max)), unit: "W" }, { label: "Work", value: String(Math.round(p.kj)), unit: "kJ" }] : []),
    ...(p.np ? [{ label: "Normalized", value: String(Math.round(p.np)), unit: "W" }, { label: "W/kg", value: p.wkg.toFixed(2) }] : []),
    ...(p.if && p.tss ? [{ label: "Intensity", value: p.if.toFixed(2) }, { label: "Training load", value: String(Math.round(p.tss)), unit: "TSS" }] : []),
    ...(p.vi ? [{ label: "Variability", value: p.vi.toFixed(2) }] : []),
    ...(s.hr ? [{ label: "Heart rate", value: String(Math.round(s.hr.avg)), unit: "bpm" }, { label: "Max heart rate", value: String(Math.round(s.hr.max)), unit: "bpm" }] : []),
    ...(s.cadence ? [{ label: "Cadence", value: String(Math.round(s.cadence.avg)), unit: "rpm" }] : []),
  ];
  // The ride over its distance: the series' points (the analysis has no cadence a point).
  const chart = useMemo(() => {
    const sr = a.series;
    return { d: sr.d.map(v => v ?? 0), alt: sr.alt.map(v => v === null ? null : climb(v, units)), series: { p: sr.p, hr: sr.hr, v: sr.v.map(v => v === null ? null : speed(v, units)) } };
  }, [a, units]);
  const f = flows(a.energy), e = a.energy, stood = standouts(a, rideId, fitness);
  return <>
    <NumberRow tiles={hero} label="The ride's numbers" />
    {rest.length > 0 && <More label="More numbers">
      <dl className="ride-detail-stats op-mono">{rest.map(t => <div key={t.label}><dt>{t.label}</dt><dd>{t.value}{t.unit && <small>{t.unit}</small>}</dd></div>)}</dl>
    </More>}
    {stood.length > 0 && <ul className="analysis-standouts" aria-label="What stood out">{stood.map(x => <li key={x.key}>{x.text}</li>)}</ul>}
    {p.source === "keyboard" && <p className="ride-detail-note">Ridden on the keyboard: the game's watts move the rider, so the energy below is the ride's, but power curves, zones and training load need a trainer or a power meter.</p>}
    {measured && p.ftpSource !== "set" && <p className="ride-detail-note">Set your FTP in Rider for intensity, training load and zones.</p>}

    <RideChart d={chart.d} alt={chart.alt} altUnit={climbUnit(units)} series={chart.series} units={units} />

    {a.curve?.length ? <PowerCurve a={a} fitness={fitness} rideId={rideId} /> : null}

    {a.climbs.length > 0 && <>
      <h3 className="ride-detail-h">Climbs<span className="op-mono">VAM: metres climbed an hour</span></h3>
      <table className="analysis-climbs op-mono">
        <thead><tr><th>Climb</th><th>Length</th><th>Grade</th><th>Time</th><th>VAM</th>{measured && <th>W/kg</th>}</tr></thead>
        <tbody>{a.climbs.map(c => <tr key={c.startD}>
          <td>{c.category ? <span className="analysis-cat">{c.category === "HC" ? "HC" : `Cat ${c.category}`}</span> : null} at {distance(c.startD, units).toFixed(1)} {distanceUnit(units)}</td>
          <td>{distance(c.lengthM, units).toFixed(2)} {distanceUnit(units)}</td><td>{c.avgGrade.toFixed(1)}%</td><td>{formatRideTime(c.timeS)}</td><td>{Math.round(c.vam)}</td>
          {measured && <td title={`From VAM alone (Ferrari's rule) it would be ${c.ferrariWkg.toFixed(1)}`}>{c.wkg ? c.wkg.toFixed(2) : "—"}</td>}
        </tr>)}</tbody>
      </table>
    </>}

    <Zones title="Time in power zones" zones={a.zones.power} names={POWER_ZONES.map(z => z.name)} note={p.ftp ? `FTP ${Math.round(p.ftp)} W` : ""} />
    <Zones title="Time in heart-rate zones" zones={a.zones.hr} names={HR_ZONES} note="% of max heart rate" />

    {/* What only the analysis says (where the energy went, W′, heart against power, the data's
        quality): long, so closed until asked for. */}
    <More label="More">
      <h3 className="ride-detail-h">Where your watts went<span className="op-mono">{kj(e.pedal)} kJ pedalled</span></h3>
      {f.total > 0 && <>
        <EnergyBar label="In" parts={f.into} total={f.total} />
        <EnergyBar label="Out" parts={f.out} total={f.total} />
      </>}
      <p className="ride-detail-note analysis-draft">{e.draftSaved >= 0.5
        ? <>The pack carried you <b>{kj(e.draftSaved)} kJ</b>: {Math.round(e.draftShareOfAeroPct)}% of the air you'd have pushed alone, in a draft {Math.round(e.draftTimePct)}% of the time{p.avg > 0 ? <>. That's {formatRideTime(e.draftSaved * 1000 / p.avg)} of riding at your average power, free.</> : "."}</>
        : <>No draft on this ride: every bit of air was yours to push. Ride with others to share it.</>}
        {e.gravityUp > 1 && <> Climbing stored {kj(e.gravityUp)} kJ in height; the descents gave back {kj(e.gravityDown)} kJ.</>}</p>

      {a.wbal && <>
        <h3 className="ride-detail-h">W′ balance<span className="op-mono">CP {Math.round(a.wbal.cp)} W · W′ {(a.wbal.wPrime / 1000).toFixed(1)} kJ{a.wbal.source === "ftp" ? " · from your FTP" : " · your model"}{(a.wbal.recovery ?? 1) >= 1.1 ? ` · back ${a.wbal.recovery!.toFixed(1)}× usual` : ""}</span></h3>
        <p className="ride-detail-note">{a.wbal.breach
          ? <>You went deeper than your model says you can: it underrates you. A few more all-out efforts will fit it to you.</>
          : <>W′ is the work you can do above your critical power before you must ease off; riding below it, it comes back. Yours ran lowest at <b>{(a.wbal.min / 1000).toFixed(1)} kJ</b> ({Math.round(a.wbal.min / a.wbal.wPrime * 100)}% left) at {formatRideTime(a.wbal.minAt)}, and {Math.round(a.wbal.end / a.wbal.wPrime * 100)}% was back at the end.</>}
          {a.wbal.source === "ftp" && " An estimate: critical power taken as your FTP and W′ as 20 kJ until your own efforts fit a model."}</p>
      </>}

      {s.hr && (s.hr.ef || s.hr.decoupling) && <>
        <h3 className="ride-detail-h">Heart and power</h3>
        <p className="ride-detail-note">{s.hr.ef ? <>Efficiency <b>{s.hr.ef.toFixed(2)}</b> watts a heartbeat (normalized power over average heart rate): the same ride with a higher number means fitter. </> : null}
          {s.hr.decoupling && (s.hr.decoupling.applies
            ? <>Heart rate drifted <b>{s.hr.decoupling.pct.toFixed(1)}%</b> against power from the first half to the second{s.hr.decoupling.pct < 5 ? ": a solid aerobic base." : ": endurance still building (under 5% is the mark)."}</>
            : <>Drift isn't measured on this ride: {s.hr.decoupling.why?.replace(/\.?$/, ".")}</>)}</p>
      </>}

      <p className="ride-detail-note analysis-quality op-mono">{a.quality.samples} seconds{a.quality.gapSeconds ? ` · ${a.quality.gapSeconds} s paused` : ""}{a.quality.spikesFixed ? ` · ${a.quality.spikesFixed} power spike${a.quality.spikesFixed > 1 ? "s" : ""} smoothed` : ""}{a.quality.powerDropoutSeconds ? ` · ${a.quality.powerDropoutSeconds} s without power` : ""}{a.quality.hrDropoutSeconds ? ` · ${a.quality.hrDropoutSeconds} s without heart rate` : ""} · energy balances to {Math.abs(e.residualPct) < 0.05 ? "0" : Math.abs(e.residualPct).toFixed(1)}%</p>
    </More>
  </>;
}

function Zones({ title, zones, names, note }: { title: string; zones?: { zone: number; seconds: number }[]; names: readonly string[]; note: string }) {
  const total = zones?.reduce((t, z) => t + z.seconds, 0) ?? 0;
  if (!zones || !total) return null;
  return <>
    <h3 className="ride-detail-h">{title}<span className="op-mono">{note}</span></h3>
    <ol className="ride-detail-zones">{zones.map(z => <li key={z.zone} data-zone={z.zone}>
      <span className="op-mono">Z{z.zone}</span><span>{names[z.zone - 1]}</span>
      <i style={{ width: `${z.seconds / total * 100}%` }} />
      <b className="op-mono">{formatRideTime(z.seconds)}</b>
    </li>)}</ol>
  </>;
}

/** This ride's power curve (gold) on a log scale of time, over the rider's best of 90 days (grey). */
function PowerCurve({ a, fitness, rideId }: { a: RideAnalysisDoc; fitness: Fitness | null; rideId: string }) {
  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), width = useWidth(box);
  const curve = a.curve ?? [], best = fitness?.curve90 ?? [];
  useEffect(() => {
    const c = canvas.current; if (!c || !width || !curve.length) return;
    const h = 190, ctx = sized(c, width, h), longest = Math.max(...curve.map(p => p.s), ...best.map(p => p.s));
    const top = Math.max(...curve.map(p => p.w), ...best.map(p => p.w)) * 1.12, left = 34, bottom = h - 18;
    const x = (s: number) => left + Math.log(s) / Math.log(Math.max(2, longest)) * (width - left - 10), y = (w: number) => bottom - w / top * (bottom - 8);
    ctx.font = '700 9px "JetBrains Mono",monospace';
    for (const [s, label] of CURVE_MARKS) if (s <= longest) { ctx.fillStyle = GRID; ctx.fillRect(Math.round(x(s)), 8, 1, bottom - 8); ctx.fillStyle = MUTED; ctx.fillText(label, x(s) - 6, h - 4); }
    for (let w = 100; w < top; w += top > 900 ? 200 : 100) { ctx.fillStyle = GRID; ctx.fillRect(left, Math.round(y(w)), width - left - 10, 1); ctx.fillStyle = MUTED; ctx.fillText(String(w), 2, y(w) + 3); }
    const line = (pts: { s: number; w: number }[], color: string, dash: number[]) => { ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(x(p.s), y(p.w)) : ctx.moveTo(x(p.s), y(p.w))); ctx.setLineDash(dash); ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.stroke(); ctx.setLineDash([]); };
    if (best.length) line(best, "rgba(139,148,158,.7)", [4, 4]);
    line(curve, ACCENT, []);
  }, [curve, best, width]);
  // A 90-day best is this ride's own point on the 90 days' curve (an older ride is judged against
  // its own 90 days, which this curve isn't, so it says nothing).
  const bestAt = (s: number) => best.some(p => p.s === s && p.ride === rideId) ? best.find(p => p.s === s)!.w : undefined;
  return <>
    <h3 className="ride-detail-h">Power curve{best.length > 0 && <span className="op-mono"><i className="ride-detail-key" data-key="this" />this ride <i className="ride-detail-key" data-key="best" />your best in 90 days</span>}</h3>
    <div ref={box} className="ride-detail-curve"><canvas ref={canvas} style={{ height: 190 }} role="img" aria-label="Power curve" /></div>
    {a.efforts?.length ? <ul className="ride-detail-best op-mono">{a.efforts.map(ef => { const was = bestAt(ef.s); return <li key={ef.s} data-record={was !== undefined && ef.w >= was || undefined}><span>{durationLabel(ef.s)}</span><b>{Math.round(ef.w)} W</b><small> {ef.wkg.toFixed(1)} W/kg</small>{was !== undefined && ef.w >= was && <em>90-day best</em>}</li>; })}</ul> : null}
  </>;
}
