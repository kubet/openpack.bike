// A saved ride's own page (Your rides → Details): four numbers on top and the rest in More numbers,
// the ride over its distance (the height, one of power, heart rate, cadence or speed over it), the
// power curve against your best on the other rides kept here, the time in each power zone, and the
// segments it rode with their medals. Everything from the ride's own record.
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { SavedRide } from "../rideRecorder";
import type { RideSample } from "../world/fitExport";
import { useModalFocus } from "./useModalFocus";
import { useGame } from "../store";
import { bestCurve, heldPeak, meanMax, moving, normalizedPower, overDistance, POWER_ZONES, powerCurve, rideLoad, zoneSeconds, type CurvePoint } from "../rideAnalysis";
import { climb, climbUnit, speed, useUnits } from "../units";
import { formatRideTime } from "./RideSave";
import { ACCENT, GRID, MUTED, sized, useWidth } from "./chartKit";
import { lapClock } from "../segmentBoards";
import { rideSegments } from "../segmentRecords";
import { rideHero, type Tile } from "../ridePage";
import { More, NumberRow, RideChart } from "./ScreenParts";

/** The power curve's axis marks (s). */
const CURVE_MARKS: [number, string][] = [[1, "1s"], [5, "5s"], [30, "30s"], [60, "1m"], [300, "5m"], [1200, "20m"], [3600, "1h"]];

const durationLabel = (s: number) => s < 60 ? `${s} s` : s < 3600 ? `${s / 60} min` : `${s / 3600} h`;

export function RideDetail({ ride, others, close, actions }: { ride: SavedRide; others: readonly SavedRide[]; close: () => void; /** Its own actions (.FIT, delete), beside the close. */ actions?: ReactNode }) {
  const ref = useModalFocus(close), units = useUnits(s => s.units), ftp = useGame(s => s.myFtp);
  // An FTP the rider never set is the default: the numbers from it say so.
  const ftpSet = useMemo(() => { try { return localStorage.getItem("op:ftp") !== null; } catch { return false; } }, []);
  const a = useMemo(() => {
    const samples = ride.samples, np = normalizedPower(samples);
    return {
      curve: powerCurve(samples), np, power: meanMax(samples, s => moving(s) ? s.p : undefined), hr: meanMax(samples, s => moving(s) ? s.hr : undefined), hrPeak: heldPeak(samples, s => s.hr),
      cadence: meanMax(samples, s => s.c !== undefined && s.c > 0 ? s.c : undefined), zones: zoneSeconds(samples, ftp),
      load: rideLoad(samples, ftp, np),
      best: bestCurve(others.filter(o => o.id !== ride.id).map(o => powerCurve(o.samples))),
    };
  }, [ride, others, ftp]);
  // The ride over its distance, a point a stretch (every field the same stretches).
  const chart = useMemo(() => {
    const alt = overDistance(ride.samples, s => climb(s.alt, units)), field = (value: (s: RideSample) => number | undefined) => overDistance(ride.samples, value).map(p => p.v);
    return { d: alt.map(p => p.d), alt: alt.map(p => p.v), series: { p: field(s => s.p), hr: field(s => s.hr), c: field(s => s.c !== undefined && s.c > 0 ? s.c : undefined), v: field(s => speed(s.v, units)) } };
  }, [ride, units]);
  const curveBox = useRef<HTMLDivElement>(null), curveCanvas = useRef<HTMLCanvasElement>(null), curveW = useWidth(curveBox);

  // The power curve on a log scale of time: this ride's (gold) over your best on the others (grey).
  useEffect(() => {
    const canvas = curveCanvas.current; if (!canvas || !curveW || !a.curve.length) return;
    const h = 190, ctx = sized(canvas, curveW, h), longest = Math.max(...a.curve.map(p => p.seconds), ...a.best.map(p => p.seconds));
    const top = Math.max(...a.curve.map(p => p.watts), ...a.best.map(p => p.watts)) * 1.12, left = 34, bottom = h - 18;
    const x = (s: number) => left + Math.log(s) / Math.log(Math.max(2, longest)) * (curveW - left - 10), y = (w: number) => bottom - w / top * (bottom - 8);
    ctx.font = '700 9px "JetBrains Mono",monospace'; ctx.fillStyle = MUTED;
    for (const [s, label] of CURVE_MARKS) if (s <= longest) { ctx.fillStyle = GRID; ctx.fillRect(Math.round(x(s)), 8, 1, bottom - 8); ctx.fillStyle = MUTED; ctx.fillText(label, x(s) - 6, h - 4); }
    for (let w = 100; w < top; w += top > 900 ? 200 : 100) { ctx.fillStyle = GRID; ctx.fillRect(left, Math.round(y(w)), curveW - left - 10, 1); ctx.fillStyle = MUTED; ctx.fillText(String(w), 2, y(w) + 3); }
    const line = (curve: readonly CurvePoint[], color: string, dash: number[]) => { ctx.beginPath(); curve.forEach((p, i) => i ? ctx.lineTo(x(p.seconds), y(p.watts)) : ctx.moveTo(x(p.seconds), y(p.watts))); ctx.setLineDash(dash); ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]); };
    if (a.best.length) line(a.best, "rgba(139,148,158,.7)", [4, 4]);
    line(a.curve, ACCENT, []);
    for (const p of a.curve) { ctx.beginPath(); ctx.arc(x(p.seconds), y(p.watts), 2.5, 0, Math.PI * 2); ctx.fillStyle = ACCENT; ctx.fill(); }
  }, [a, curveW]);

  const bestAt = (s: number) => a.best.find(p => p.seconds === s)?.watts;
  const records = a.curve.filter(p => { const was = bestAt(p.seconds); return was !== undefined && p.watts > was; });
  const zoneTotal = a.zones.reduce((sum, s) => sum + s, 0);
  const segments = useMemo(() => rideSegments(ride.efforts ?? []), [ride]);
  // Four on top (average power, or with none measured average speed); the rest in More numbers.
  const { hero, more } = rideHero({ distanceM: ride.stats.distance, time: formatRideTime(ride.stats.time), climbM: ride.stats.climb, avgPowerW: a.power ? a.power.mean : null, avgSpeedMs: ride.stats.time ? ride.stats.distance / ride.stats.time : null }, units);
  const rest: Tile[] = [
    ...more,
    ...(a.power ? [{ label: "Normalized", value: a.np === null ? "—" : String(Math.round(a.np)), unit: "W" }, { label: "Max power", value: String(Math.round(a.power.max)), unit: "W" }] : []),
    ...(a.load ? [{ label: "IF · TSS", value: `${a.load.intensity.toFixed(2)} · ${Math.round(a.load.tss)}` }] : []),
    ...(a.hr ? [{ label: "Heart rate", value: String(Math.round(a.hr.mean)), unit: "bpm" }, { label: "Max heart rate", value: String(Math.round(a.hrPeak ?? a.hr.max)), unit: "bpm" }] : []),
    ...(a.cadence ? [{ label: "Cadence", value: String(Math.round(a.cadence.mean)), unit: "rpm" }] : []),
    // (Calories: the HUD says energy for kJ, the work done.)
    ...(ride.stats.kcal ? [{ label: "Calories", value: String(Math.round(ride.stats.kcal)), unit: "kcal" }] : []),
  ];

  return createPortal(<div className="setup-dialog-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
    <section ref={ref} className="setup-dialog ride-detail" role="dialog" aria-modal="true" aria-label={`${ride.title}: ride details`}>
      <header>
        <div><span className="setup-eyebrow">{new Date(ride.samples[0]?.t ?? ride.savedAt).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}{ride.estimated ? " · power estimated" : ""}</span><h2>{ride.title}</h2></div>
        {actions}
        <button type="button" data-dialog-close className="setup-close" aria-label="Close ride details" onClick={close}><span aria-hidden="true">✕</span></button>
      </header>
      <div className="setup-dialog-body">
        <NumberRow tiles={hero} label="The ride's numbers" />
        {rest.length > 0 && <More label="More numbers">
          <dl className="ride-detail-stats op-mono">{rest.map(t => <div key={t.label}><dt>{t.label}</dt><dd>{t.value}{t.unit && <small>{t.unit}</small>}</dd></div>)}</dl>
          {a.load && !ftpSet && <p className="ride-detail-note">IF, TSS and the zones take an FTP of {ftp} W, the default: set yours in Rider.</p>}
        </More>}

        <RideChart d={chart.d} alt={chart.alt} altUnit={climbUnit(units)} series={chart.series} units={units} />

        <h3 className="ride-detail-h">Power curve{a.best.length > 0 && <span className="op-mono"><i className="ride-detail-key" data-key="this" />this ride <i className="ride-detail-key" data-key="best" />your best on the other rides here</span>}</h3>
        {a.curve.length ? <>
          <div ref={curveBox} className="ride-detail-curve"><canvas ref={curveCanvas} style={{ height: 190 }} role="img" aria-label="Power curve" /></div>
          <ul className="ride-detail-best op-mono">{a.curve.filter(p => [5, 60, 300, 1200, 3600].includes(p.seconds)).map(p => <li key={p.seconds} data-record={(bestAt(p.seconds) ?? Infinity) < p.watts || undefined}><span>{durationLabel(p.seconds)}</span><b>{Math.round(p.watts)} W</b>{(bestAt(p.seconds) ?? Infinity) < p.watts && <em>best</em>}</li>)}</ul>
          {records.length > 0 && a.best.length > 0 && <p className="ride-detail-note">The best of the rides kept here for {records.map(p => durationLabel(p.seconds)).join(", ")}.</p>}
        </> : <p className="ride-detail-note">No measured power on this ride: the power curve and zones need a trainer or a power meter.</p>}

        {a.curve.length > 0 && zoneTotal > 0 && <>
          <h3 className="ride-detail-h">Time in zones<span className="op-mono">FTP {ftp} W{ftpSet ? "" : " (default)"}</span></h3>
          <ol className="ride-detail-zones">{POWER_ZONES.map((z, i) => <li key={z.name} data-zone={i + 1}>
            <span className="op-mono">Z{i + 1}</span><span>{z.name}</span>
            <i style={{ width: `${a.zones[i] / zoneTotal * 100}%` }} />
            <b className="op-mono">{formatRideTime(a.zones[i])}</b>
          </li>)}</ol>
        </>}

        {segments.length > 0 && <>
          <h3 className="ride-detail-h">Segments</h3>
          <ul className="ride-detail-best op-mono" aria-label="Segments">{segments.map(seg => <li key={seg.id} data-record={seg.rank === 1 || undefined}><span>{seg.name}{seg.count > 1 ? ` ×${seg.count}` : ""}</span><b>{lapClock(seg.bestMs)}</b>{seg.rank > 0 && <em>{seg.rank === 1 ? "PR" : seg.rank === 2 ? "2nd" : "3rd"}</em>}</li>)}</ul>
        </>}
      </div>
    </section>
  </div>, document.body);
}
