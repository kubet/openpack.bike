// What Your fitness and a ride's pages (RideDetail, RideAnalysis) share: a row of big numbers in the
// Rides card's look, a closed "More" for the rest, and the ride's one chart (its height profile,
// one metric over it, picked with chips).
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { distance, distanceUnit, type Units } from "../units";
import { RIDE_METRICS, chartMetrics, type MetricId, type Tile } from "../ridePage";
import { GRID, MUTED, sized, useWidth } from "./chartKit";

/** A tile's value as a word (form), in the display face; `tone`: its colour. */
export type RowTile = Tile & { word?: boolean; tone?: "up" | "down" };

/** One row of big numbers (a phone: two by two). */
export function NumberRow({ tiles, label }: { tiles: RowTile[]; label: string }) {
  if (!tiles.length) return null;
  return <dl className="ride-detail-stats ride-hero op-mono" aria-label={label}>{tiles.map(t => <div key={t.label} data-form={t.tone}>
    <dt>{t.label}</dt><dd className={t.word ? "fitness-word" : undefined}>{t.value}{t.unit && <small>{t.unit}</small>}</dd>
  </div>)}</dl>;
}

/** The rest, closed until asked for. */
export function More({ label, children }: { label: string; children: ReactNode }) {
  return <details className="ride-more"><summary className="setup-text-button">{label}</summary>{children}</details>;
}

const H = 200, TOP = 18;
/** The ride over its distance: the height profile behind, one metric over it (its own scale from 0),
 *  a crosshair and the numbers under the pointer. Every array is one point a distance (`d`, metres),
 *  in the rider's units. */
export function RideChart({ d, alt, altUnit, series, units }: { d: readonly number[]; alt: readonly (number | null)[]; altUnit: string; series: Partial<Record<MetricId, readonly (number | null)[]>>; units: Units }) {
  const offered = useMemo(() => chartMetrics(series), [series]);
  const [chosen, setChosen] = useState<MetricId | null>(null);
  const id = chosen && offered.includes(chosen) ? chosen : offered[0] ?? null;
  const metric = RIDE_METRICS.find(m => m.id === id) ?? null, values = id ? series[id] ?? [] : [];
  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), width = useWidth(box);
  const [hover, setHover] = useState<number | null>(null);
  const d0 = d[0] ?? 0, span = Math.max(1, (d.at(-1) ?? 1) - d0);
  const hasAlt = alt.some(v => v !== null);
  useEffect(() => {
    const c = canvas.current; if (!c || !width || d.length < 2) return;
    const ctx = sized(c, width, H), x = (m: number) => (m - d0) / span * width, bottom = H - 1;
    ctx.font = '800 9px "JetBrains Mono",monospace';
    ctx.fillStyle = GRID; ctx.fillRect(0, bottom, width, 1);
    // The height, behind: its own range over the lower two thirds.
    if (hasAlt) {
      const v = alt.filter((a): a is number => a !== null), lo = Math.min(...v), hi = Math.max(lo + 1, ...v), y = (a: number) => bottom - (a - lo) / (hi - lo) * (H - TOP) * .66;
      ctx.beginPath(); let open = false, last = 0;
      alt.forEach((a, k) => { if (a === null) return; if (open) ctx.lineTo(x(d[k]), y(a)); else { ctx.moveTo(x(d[k]), y(a)); open = true; } last = x(d[k]); });
      ctx.strokeStyle = "rgba(143,163,184,.5)"; ctx.lineWidth = 1; ctx.stroke();
      ctx.lineTo(last, bottom); ctx.lineTo(x(d[alt.findIndex(a => a !== null)]), bottom); ctx.closePath(); ctx.fillStyle = "rgba(143,163,184,.16)"; ctx.fill();
      ctx.fillStyle = MUTED; ctx.textAlign = "right"; ctx.fillText(`HEIGHT · ${Math.round(lo)}–${Math.round(hi)} ${altUnit}`, width - 6, 12); ctx.textAlign = "left";
    }
    // The metric over it, from 0.
    if (metric) {
      const v = values.filter((a): a is number => a !== null), hi = Math.max(1, ...v) * 1.06, y = (a: number) => bottom - a / hi * (bottom - TOP);
      ctx.beginPath(); let open = false;
      values.forEach((a, k) => { if (a === null) { open = false; return; } if (open) ctx.lineTo(x(d[k]), y(a)); else { ctx.moveTo(x(d[k]), y(a)); open = true; } });
      ctx.strokeStyle = metric.color; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = MUTED; ctx.fillText(`${metric.label.toUpperCase()} · max ${Math.max(...v).toFixed(metric.digits)} ${metric.unit(units)}`, 6, 12);
    }
    if (hover !== null) { ctx.fillStyle = "rgba(240,201,58,.75)"; ctx.fillRect(Math.round(x(hover)), 0, 1, H); }
  }, [d, alt, values, metric, width, hover, d0, span, hasAlt, altUnit, units]);
  if (d.length < 2 || (!hasAlt && !metric)) return null;
  const k = hover === null ? -1 : d.reduce((best, v, i) => Math.abs(v - hover) < Math.abs(d[best] - hover) ? i : best, 0);
  const pick = (ev: React.PointerEvent<HTMLCanvasElement>) => { const r = ev.currentTarget.getBoundingClientRect(); setHover(d0 + Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * span); };
  const read = k < 0 ? null : [`${distance(d[k], units).toFixed(1)} ${distanceUnit(units)}`, alt[k] === null ? null : `${Math.round(alt[k]!)} ${altUnit}`,
    metric && values[k] !== null && values[k] !== undefined ? `${values[k]!.toFixed(metric.digits)} ${metric.unit(units)}` : null].filter(Boolean).join(" · ");
  return <>
    <h3 className="ride-detail-h">The ride<span className="op-mono">{read ?? "Hover or touch the graph for the numbers"}</span></h3>
    {offered.length > 1 && <div className="op-mode-chips ride-metrics" role="radiogroup" aria-label="Graph">
      {offered.map(m => { const it = RIDE_METRICS.find(x => x.id === m)!; return <button key={m} type="button" role="radio" aria-checked={m === id} aria-label={it.label} onClick={() => setChosen(m)}>
        {it.short === it.label ? it.label : <><span className="ride-metric-long">{it.label}</span><span className="ride-metric-short" aria-hidden="true">{it.short}</span></>}
      </button>; })}
    </div>}
    <div ref={box} className="ride-detail-graph"><canvas ref={canvas} style={{ height: H }} onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setHover(null)} role="img"
      aria-label={`The ride over its distance: ${[hasAlt && "height", metric?.label.toLowerCase()].filter(Boolean).join(" and ")}`} /></div>
  </>;
}
