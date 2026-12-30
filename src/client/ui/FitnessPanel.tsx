// A signed-in rider's fitness, from every ride the account analysed (GET /me/fitness): the FTP, today's
// form and fitness's six weeks (the training load of 6 weeks, of 1 week, and the difference), the
// power model fitted to their best efforts (critical power, W′, sprint), and in its own window the
// last 180 days and their power profile. Descriptive, not a forecast; each number says where it is from.
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useModalFocus } from "./useModalFocus";
import type { Durability, Fitness, PMCDay, PowerModel, Riding } from "../accountAnalysis";
import { cardFtp, changeText, fitnessTrend, loadMissing } from "../fitnessChange";
import { ACCENT, GRID, MUTED, sized, useWidth } from "./chartKit";
import { AskRides } from "./AskRides";
import { ftpIsSet, useGame } from "../store";
import { useAccount } from "../account";
import { GOAL_CHOICES, hoursText, weekLine, weekRidden } from "../weekGoal";
import { formWord } from "../formWord";
import { CARD_BESTS } from "../ridePage";
import { More, NumberRow, type RowTile } from "./ScreenParts";

const FATIGUE = "#ff7a6b", FORM_UP = "rgba(143,216,165,.55)", FORM_DOWN = "rgba(255,122,107,.45)";
const CURVE_MARKS: [number, string][] = [[1, "1s"], [5, "5s"], [30, "30s"], [60, "1m"], [300, "5m"], [1200, "20m"], [3600, "1h"]];



/** Rides with power but none carrying load: no FTP was set, so fitness, fatigue and form would read
 *  0 for not knowing (they say what's missing instead). */
const noLoadNote = (f: Fitness) => ({ ftp: NO_FTP, power: NO_POWER, none: null })[loadMissing(f) ?? "none"];
const NO_POWER = "Fitness, fatigue and form come from rides on a trainer or a power meter: keyboard rides carry no training load.";
const NO_FTP = "Training load needs your FTP or your max heart rate: set either in Rider & bike (don't know your FTP? the Ramp test in Workout measures it in about 20 minutes).";

/** Where the six weeks' load came from for rides with no FTP set, in words; "" when all had one. */
export function loadFromText(f: { model?: number; hr?: number } | undefined): string {
  const n = (k: number) => `${k} ride${k === 1 ? "" : "s"}`, parts = [f?.model ? `${n(f.model)} from your power model's FTP` : "", f?.hr ? `${n(f.hr)} from your heart rate (against 90 % of the max you set)` : ""].filter(Boolean);
  return parts.length ? ` With no FTP set for them, ${parts.join(" and ")} got their load that way.` : "";
}

/** The line in the strip's place when it has nothing to show: no analysed ride yet; or rides with no
 *  load and no power model, what's missing said and the way into Your fitness beside it (the power
 *  profile, what to ride to measure it, and Ask your rides live in the window). */
function stripNote(f: Fitness): { text: string; open: boolean } | null {
  if (!f.rides || !f.pmc.length) return { text: "Each ride you save is analysed on your account: ride with a trainer or power meter to build your fitness and power model.", open: false };
  const missing = noLoadNote(f);
  return missing && !f.model.ok ? { text: missing, open: true } : null;
}
/** The strip has something to show: an FTP, today's form, or both. */
export const stripShows = (f: Fitness | null) => !!f && !stripNote(f);

/** The rider in the Rides tab's card, the way into Your fitness: the FTP the rest of the game uses
 *  (cardFtp: the one set, else the power model's, labelled an estimate), and with a training load
 *  today's form in a word. (No six-week arrow: the change the account sends is critical power's,
 *  not FTP's; Your fitness says it.) */
export function FitnessStrip({ fitness, open }: { fitness: Fitness | null; open: () => void }) {
  const today = fitness?.pmc.at(-1), myFtp = useGame(g => g.myFtp), ftpSet = useGame(g => g.myFtpSet);
  if (!fitness || !today || !stripShows(fitness)) return null;
  const ftp = cardFtp(fitness.model, myFtp, ftpSet), form = noLoadNote(fitness) ? null : today.tsb;
  const said = [ftp && `${ftp.est ? "estimated FTP" : "FTP"} ${ftp.watts === null ? "not measured yet" : `${ftp.watts} W`}`, form !== null && `form ${formWord(form)}`].filter(Boolean).join(", ");
  return <section className="fitness-strip" aria-label="Your fitness">
    <button type="button" className="fitness-open op-mono" aria-label={`Your fitness: ${said}`} onClick={open}>
      {ftp && <span><i>{ftp.est ? "Est. FTP" : "FTP"}</i><b>{ftp.watts ?? "—"}{ftp.watts !== null && <small>W</small>}</b></span>}
      {form !== null && <span data-form={form >= 0 ? "up" : "down"}><i>Form</i><b className="fitness-word">{formWord(form)}</b></span>}
      <em aria-hidden="true">▸</em>
    </button>
  </section>;
}

/** The strip's line when it has nothing to show (stripNote), under the card. */
export function FitnessNote({ fitness, open }: { fitness: Fitness | null; open: () => void }) {
  const note = fitness && stripNote(fitness);
  if (!note) return null;
  return <p className="ride-history-note fitness-note">{note.text}{note.open && <> <button type="button" className="page-link" onClick={open}>Your fitness ▸</button></>}</p>;
}

/** Your fitness: three numbers on top (the FTP, today's form, fitness's six weeks), the fitness
 *  chart, the power profile with the card's four bests; the model's numbers, then the week, how you
 *  ride and durability, each closed until asked for; Ask your rides last. */
export function FitnessDialog({ fitness, close, ask, openRide }: { fitness: Fitness; close: () => void; ask?: boolean; openRide?: (id: string, at: number) => void }) {
  const ref = useModalFocus(close), m = fitness.model, today = fitness.pmc.at(-1);
  const myFtp = useGame(g => g.myFtp), ftpSet = useGame(g => g.myFtpSet);
  // W′ coming back faster than the usual model, as the rider's own rides showed (shown from 1.1×,
  // as it reads; under it the guard and plans still use it).
  const fast = fitness.recovery && fitness.recovery.r >= 1.1 ? fitness.recovery : null;
  // With no load (no FTP, or the keyboard only), no form or fitness of 0: the FTP alone.
  const ftp = cardFtp(m, myFtp, ftpSet), form = today && !noLoadNote(fitness) ? today.tsb : null, trend = form === null ? null : fitnessTrend(fitness.pmc);
  const top: RowTile[] = [
    ...(ftp ? [{ label: ftp.est ? "Est. FTP" : "FTP", value: ftp.watts === null ? "—" : String(ftp.watts), unit: ftp.watts === null ? undefined : "W" }] : []),
    ...(form === null ? [] : [{ label: "Form", value: formWord(form), word: true, tone: form >= 0 ? "up" as const : "down" as const }]),
    ...(trend ? [trend] : []),
  ];
  // The card's four bests (all your rides, measured power only), as it shows them.
  const all = new Map(fitness.curveAll.map(p => [p.s, p.w])), hasBests = CARD_BESTS.some(([s]) => all.has(s));
  const bests: RowTile[] = CARD_BESTS.map(([s, label]) => { const w = all.get(s); return { label, value: w === undefined ? "—" : String(Math.round(w)), unit: w === undefined ? undefined : "W" }; });
  return createPortal(<div className="setup-dialog-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
    <section ref={ref} className="setup-dialog ride-detail fitness-dialog" role="dialog" aria-modal="true" aria-label="Your fitness">
      <header>
        <div><span className="setup-eyebrow">From {fitness.rides} analysed ride{fitness.rides === 1 ? "" : "s"}</span><h2>Your fitness</h2></div>
        <button type="button" data-dialog-close className="setup-close" aria-label="Close your fitness" onClick={close}><span aria-hidden="true">✕</span></button>
      </header>
      <div className="setup-dialog-body">
        <NumberRow tiles={top} label="Your fitness today" />
        {m.ok && <FtpOffer m={m} />}

        <h3 className="ride-detail-h">Fitness, fatigue, form{!noLoadNote(fitness) && <span className="op-mono"><i className="ride-detail-key" />fitness <i className="ride-detail-key" data-key="fatigue" />fatigue <i className="ride-detail-key" data-key="form" />form</span>}</h3>
        {noLoadNote(fitness) ? <p className="ride-detail-note">{noLoadNote(fitness)}</p> : <PMCChart days={recent(fitness.pmc)} />}

        <h3 className="ride-detail-h">Power profile<span className="op-mono"><i className="ride-detail-key" data-key="this" />90 days <i className="ride-detail-key" data-key="best" />all your rides{m.ok ? <> <i className="ride-detail-key" data-key="model" />model</> : null}</span></h3>
        <ProfileChart fitness={fitness} />
        {hasBests && <NumberRow tiles={bests} label="Best power" />}
        {m.ok ? <More label="Model details">
          {fitness.change && changeText(fitness.change) && <ul className="analysis-standouts analysis-change" aria-label="What changed"><li>{changeText(fitness.change)}</li></ul>}
          <dl className="ride-detail-stats op-mono analysis-model">
            <div><dt>Critical power</dt><dd>{Math.round(m.cp)}<small>W ± {Math.round(m.cpHalf ?? m.cpSee)}</small></dd></div>
            <div><dt>W′</dt><dd>{(m.wPrime / 1000).toFixed(1)}<small>kJ ± {((m.wPrimeHalf ?? m.wPrimeSee) / 1000).toFixed(1)}</small></dd></div>
            {m.pmaxFitted !== false && <div><dt>Sprint</dt><dd>{Math.round(m.pmax)}<small>W</small></dd></div>}
            {m.eftp > 0 && <div data-ftp><dt>FTP</dt><dd>{Math.round(m.eftp)}<small>W ± {Math.round(m.eftpHalf ?? 0)}</small></dd></div>}
            {fast && <div data-recovery><dt>W′ back</dt><dd>{fast.r.toFixed(1)}×<small>usual rate</small></dd></div>}
          </dl>
          <p className="ride-detail-note">Fitted to {m.efforts ?? m.points.length} of your best efforts in 90 days (Morton's three-parameter model). Critical power is the highest power you can sustain for a long time; W′ is the work you can do above it before you must ease off, and it comes back as you ride below it{fast ? <>: yours {fast.r.toFixed(1)}× as fast as the usual model (Skiba's) has it, from {fast.rides} of your rides that ran it low. Ride Lab, Work me out and race plans count it</> : null}. {m.eftp > 0 ? "FTP is 95 % of the model's 20-minute power, the usual rule; yours changes only when you use it." : "Ride all-out for 12–20 minutes and the model gives your FTP too."}</p>
        </More> : <p className="ride-detail-note">{m.need ?? "Not enough hard efforts yet to fit your power model."}</p>}

        <More label="More">
          {!noLoadNote(fitness) && <>
            <h3 className="ride-detail-h">Training load</h3>
            <p className="ride-detail-note">Each ride's training load (TSS: an hour at your threshold, your FTP, is 100) builds fitness over six weeks and fatigue over one; form is yesterday's fitness less yesterday's fatigue. It describes your training; it doesn't predict a race.{loadFromText(fitness.loadFrom)}{fitness.noLoad ? ` ${fitness.noLoad} ride${fitness.noLoad === 1 ? "" : "s"} with power had no FTP set, so ${fitness.noLoad === 1 ? "it adds" : "they add"} no load.` : ""}</p>
          </>}
          <WeekBlock />
          <RidingBlock r={fitness.riding} />
          <DurabilityBlock d={fitness.durability} />
        </More>

        {ask && <AskRides openRide={openRide} />}
      </div>
    </section>
  </div>, document.body);
}

/** The model's FTP against the rider's: when theirs is outside its interval, or was never set, one
 *  tap to use it (workouts, zones and training load follow it from then on). */
function FtpOffer({ m }: { m: PowerModel }) {
  const ftp = useGame(g => g.myFtp), setFtp = useGame(g => g.setFtp), [used, setUsed] = useState<number | null>(null);
  const w = Math.round(m.eftp), set = ftpIsSet();
  if (used !== null) return <p className="ride-detail-note fitness-ftp" role="status">FTP set to {used} W: workouts, zones and training load use it from now on.</p>;
  if (!(m.eftp > 0) || (set && Math.abs(ftp - m.eftp) <= (m.eftpHalf ?? 0))) return null;
  return <p className="ride-detail-note fitness-ftp">{set ? `Your FTP is set at ${ftp} W` : "You haven't set your FTP"}: your rides put it at {w} W.{" "}
    <button type="button" className="setup-text-button" onClick={() => { setFtp(w); setUsed(useGame.getState().myFtp); }}>Use {w} W</button></p>;
}

/** How the rider rides, from all their rides (Riding): how often and long, how hard, cadence, power
 *  per heartbeat and its change; the highest heart rate seen, offered as the max heart-rate zones
 *  need when none is set or it's over the one set. Numbers only where rides gave them. */
/** This week against the rider's weekly goal, and the goal's choice (chips, as the home's). */
function WeekBlock() {
  const goal = useGame(g => g.myWeekGoal), setGoal = useGame(g => g.setWeekGoal), ridden = weekRidden(useAccount(a => a.week));
  return <>
    <h3 className="ride-detail-h">This week<span className="op-mono">from Monday</span></h3>
    {goal !== null && <div className="week-goal-bar" role="progressbar" aria-label="Weekly goal" aria-valuemin={0} aria-valuemax={goal * 3600} aria-valuenow={Math.min(ridden, goal * 3600)} aria-valuetext={weekLine(ridden, goal)}><i style={{ width: `${Math.min(100, ridden / (goal * 36))}%` }} /></div>}
    <p className="ride-detail-note">{goal !== null ? `${weekLine(ridden, goal)}. ` : ridden >= 60 ? `${hoursText(ridden)} ridden. ` : ""}Rides on a trainer, a power meter or outdoors count; the keyboard's don't.{goal === null ? " Pick a goal to ride for:" : ""}</p>
    <div className="op-mode-chips week-goal-chips" role="radiogroup" aria-label="Weekly goal">
      {[null, ...GOAL_CHOICES].map(h => <button key={h ?? "none"} type="button" role="radio" aria-checked={goal === h} onClick={() => setGoal(h)}>{h === null ? "No goal" : `${h} h`}</button>)}
    </div>
  </>;
}

function RidingBlock({ r }: { r?: Riding }) {
  const hrMax = useGame(g => g.myHrMax), setHrMax = useGame(g => g.setHrMax), [used, setUsed] = useState<number | null>(null);
  if (!r || !r.rides) return null;
  const pct = (x: number) => Math.round(x / Math.max(1, r.mix!.easy + r.mix!.steady + r.mix!.hard) * 100);
  const efChange = r.ef && r.efBefore ? Math.round((r.ef / r.efBefore - 1) * 100) : null;
  const seen = r.hrSeen ? Math.round(r.hrSeen) : 0, offer = seen >= 120 && seen <= 230 && (hrMax === null || seen > hrMax);
  return <>
    <h3 className="ride-detail-h">How you ride<span className="op-mono">6 weeks</span></h3>
    <dl className="ride-detail-stats op-mono analysis-riding">
      <div><dt>Rides</dt><dd>{r.rides}<small>{Math.round(r.movingS / r.rides / 60)} min each</small></dd></div>
      <div><dt>Riding time</dt><dd>{(r.movingS / 3600).toFixed(1)}<small>h</small></dd></div>
      {r.cadence ? <div><dt>Cadence</dt><dd>{Math.round(r.cadence)}<small>rpm</small></dd></div> : null}
      {r.ef ? <div data-ef><dt>Power per beat</dt><dd>{r.ef.toFixed(2)}<small>W/bpm{efChange !== null ? ` · ${efChange >= 0 ? "+" : ""}${efChange} %` : ""}</small></dd></div> : null}
    </dl>
    <p className="ride-detail-note">{r.mix ? `${pct(r.mix.easy)} % of your riding easy, ${pct(r.mix.steady)} % steady, ${pct(r.mix.hard)} % hard (by ${r.mix.from === "power" ? "power: under 75 % of FTP, to 105 %, over" : r.mix.from === "hr" ? "heart rate: under 70 % of your max, to 90 %, over" : "power, or heart rate where a ride had no FTP"}). ` : ""}{r.ef ? `Power per beat is your normalized power over your average heart rate, on rides of 20 minutes or more${efChange !== null ? ", against the 6 weeks before" : ""}: as your aerobic fitness grows, the same beats buy more watts.` : ""}</p>
    {used !== null ? <p className="ride-detail-note fitness-hrmax" role="status">Max heart rate set to {used} bpm: rides from now on get heart-rate zones.</p>
      : offer ? <p className="ride-detail-note fitness-hrmax">{hrMax === null ? `Heart-rate zones need your max heart rate: yours has reached ${seen} bpm.` : `Your heart rate has reached ${seen} bpm, over the ${hrMax} you set.`}{" "}
        <button type="button" className="setup-text-button" onClick={() => { setHrMax(seen); setUsed(useGame.getState().myHrMax); }}>Use {seen} bpm</button></p> : null}
  </>;
}

/** Durability: the rider's best 5 and 20 minutes after 10 and 20 kJ/kg of work in a ride, each
 *  against their best from the start (backend/internal/analysis/durability.go). */
function DurabilityBlock({ d }: { d?: Durability }) {
  if (!d) return null;
  const at = (after: number, s: number) => d.best.find(b => b.after === after && b.s === s);
  // One effort past both thresholds is the best from each: said once, from the deeper one.
  const same = (s: number) => { const a = at(10, s), b = at(20, s); return !!a && !!b && a.ride === b.ride && a.w === b.w; };
  const tiles = [10, 20].flatMap(after => [300, 1200].map(s => ({ after, s, best: at(after, s), fresh: at(0, s) }))).filter(t => t.best && t.fresh && !(t.after === 10 && same(t.s)));
  const past = (after: number) => d.reached[String(after)] ?? 0;
  return <>
    <h3 className="ride-detail-h">Durability<span className="op-mono">late in a ride · 90 days</span></h3>
    {tiles.length > 0 && <dl className="ride-detail-stats op-mono analysis-durability">
      {tiles.map(t => <div key={`${t.after}-${t.s}`} data-after={t.after} data-s={t.s}><dt>{t.s / 60} min · {t.after} kJ/kg</dt><dd>{Math.round(t.best!.w)}<small>W · {Math.round(t.best!.w / t.fresh!.w * 100)} %</small></dd></div>)}
    </dl>}
    <p className="ride-detail-note">{tiles.length
      ? `Your best once you had done 10 and 20 kJ of work per kilogram in a ride, as a share of your best from the start: how you hold power late in a long ride. From ${past(10)} ride${past(10) === 1 ? "" : "s"} past 10 kJ/kg${past(20) ? ` (${past(20)} past 20)` : ""}. Only efforts you rode count: go hard late in a long ride to see what you hold.`
      : "How you hold power late in a ride: ride past 10 kJ of work per kilogram (about an hour at 2.8 W/kg) and go hard near the end to see your best then against your best fresh."}</p>
  </>;
}

/** The days worth a chart: from a week before the first ride, six weeks at the least. */
function recent(days: PMCDay[]) {
  const first = days.findIndex(d => d.tss > 0 || d.ctl > 0.05);
  return first < 0 ? days.slice(-42) : days.slice(Math.max(0, Math.min(first - 7, days.length - 42)));
}

function PMCChart({ days }: { days: PMCDay[] }) {
  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), width = useWidth(box);
  useEffect(() => {
    const c = canvas.current; if (!c || !width || days.length < 2) return;
    const h = 170, ctx = sized(c, width, h), left = 30, right = width - 6, top = 8, bottom = h - 18;
    const hi = Math.max(10, ...days.map(d => Math.max(d.ctl, d.atl))) * 1.15, lo = Math.min(-10, ...days.map(d => d.tsb)) * 1.15;
    const x = (i: number) => left + i / (days.length - 1) * (right - left), y = (v: number) => bottom - (v - lo) / (hi - lo) * (bottom - top);
    ctx.font = '700 9px "JetBrains Mono",monospace';
    for (const v of [0, Math.round(hi / 2 / 10) * 10, Math.round(lo / 2 / 10) * 10]) { ctx.fillStyle = v === 0 ? "rgba(255,255,255,.18)" : GRID; ctx.fillRect(left, Math.round(y(v)), right - left, 1); ctx.fillStyle = MUTED; ctx.fillText(String(v), 2, y(v) + 3); }
    // Month marks along the bottom.
    days.forEach((d, i) => { if (d.day.endsWith("-01")) { ctx.fillStyle = GRID; ctx.fillRect(Math.round(x(i)), top, 1, bottom - top); ctx.fillStyle = MUTED; ctx.fillText(new Date(d.day + "T12:00:00").toLocaleDateString([], { month: "short" }), x(i) + 3, h - 4); } });
    const bar = Math.max(1, (right - left) / days.length - 1);
    days.forEach((d, i) => { ctx.fillStyle = d.tsb >= 0 ? FORM_UP : FORM_DOWN; const y0 = y(0), y1 = y(d.tsb); ctx.fillRect(x(i) - bar / 2, Math.min(y0, y1), bar, Math.abs(y1 - y0)); });
    const line = (pick: (d: PMCDay) => number, color: string) => { ctx.beginPath(); days.forEach((d, i) => i ? ctx.lineTo(x(i), y(pick(d))) : ctx.moveTo(x(i), y(pick(d)))); ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.stroke(); };
    line(d => d.atl, FATIGUE);
    line(d => d.ctl, ACCENT);
  }, [days, width]);
  return <div ref={box} className="ride-detail-curve"><canvas ref={canvas} style={{ height: 170 }} role="img" aria-label="Fitness, fatigue and form day by day" /></div>;
}

function ProfileChart({ fitness }: { fitness: Fitness }) {
  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), width = useWidth(box);
  const m = fitness.model;
  const model = useMemo(() => m.ok ? fitness.curve90.map(p => ({ s: p.s, w: m.cp + m.wPrime / (p.s + m.wPrime / Math.max(1, m.pmax - m.cp)) })) : [], [fitness, m]);
  useEffect(() => {
    const c = canvas.current, ninety = fitness.curve90, all = fitness.curveAll; if (!c || !width || !all.length) return;
    const h = 190, ctx = sized(c, width, h), longest = Math.max(...all.map(p => p.s));
    const top = Math.max(...all.map(p => p.w)) * 1.12, left = 34, bottom = h - 18;
    const x = (s: number) => left + Math.log(s) / Math.log(Math.max(2, longest)) * (width - left - 10), y = (w: number) => bottom - w / top * (bottom - 8);
    ctx.font = '700 9px "JetBrains Mono",monospace';
    for (const [s, label] of CURVE_MARKS) if (s <= longest) { ctx.fillStyle = GRID; ctx.fillRect(Math.round(x(s)), 8, 1, bottom - 8); ctx.fillStyle = MUTED; ctx.fillText(label, x(s) - 6, h - 4); }
    for (let w = 100; w < top; w += top > 900 ? 200 : 100) { ctx.fillStyle = GRID; ctx.fillRect(left, Math.round(y(w)), width - left - 10, 1); ctx.fillStyle = MUTED; ctx.fillText(String(w), 2, y(w) + 3); }
    const line = (pts: { s: number; w: number }[], color: string, dash: number[]) => { ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(x(p.s), y(p.w)) : ctx.moveTo(x(p.s), y(p.w))); ctx.setLineDash(dash); ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.stroke(); ctx.setLineDash([]); };
    line(all, "rgba(139,148,158,.7)", [4, 4]);
    if (model.length) line(model, "rgba(195,155,255,.85)", [2, 3]);
    line(ninety, ACCENT, []);
    if (m.ok) for (const p of m.points) { ctx.beginPath(); ctx.arc(x(p.s), y(p.w), 2.5, 0, Math.PI * 2); ctx.fillStyle = "#c39bff"; ctx.fill(); }
  }, [fitness, model, width, m]);
  return <div ref={box} className="ride-detail-curve"><canvas ref={canvas} style={{ height: 190 }} role="img" aria-label="Your power profile" /></div>;
}
