// The room's race on the HUD: the countdown (join from here), your place in your category and the
// road left while racing, and the results by category with each person's honest-numbers verdict. A
// time trial says so: no one drafts in it.
import { useEffect, useMemo, useState } from "react";
import { raceTrace, raceWhy, recordRaceTick, wPrimeBalance } from "../raceWhy";
import { fetchFitness } from "../accountAnalysis";
import { useAccount } from "../account";
import { distance, distanceUnit, fmtDistance, fmtGap, fmtWeight, useUnits, type Units } from "../units";
import { liveRef, useGame } from "../store";
import { getMap } from "../mapClient";
import { selectedTelemetry } from "../ble/state";
import { currentRecording, noteRaceResult } from "../rideRecorder";
import { categoryOf, ordinal, raceCategories, raceDistanceLabel, raceLap, raceStandings, raceTime, type RaceCategoryKey, type Standing } from "../raceStandings";
import { useRacePacePlan } from "../racePacePlan";
import { RACE_NEED_TEXT } from "../raceAccess";
import { useRaceNeed } from "../raceAccessState";

const CATEGORY: Record<RaceCategoryKey, string> = { trainer: "Trainer", kb: "Keyboard" };
/** Live W′ shows under this per cent of the rider's W′. */
const LOW_W_LIVE = 25;

const VERDICT: Record<string, { mark: string; title: string }> = {
  verified: { mark: "✓", title: "Measured power, all within what riders hold" },
  unmeasured: { mark: "⌨", title: "Keyboard power: not measured" },
  estimated: { mark: "≈", title: "Power estimated from wheel speed (a basic trainer): not measured" },
  flagged: { mark: "⚠", title: "Not verified" },
};

export function RacePanel() {
  const units = useUnits(s => s.units), race = useGame(s => s.race), myId = useGame(s => s.myId), raceAction = useGame(s => s.raceAction), trackLength = useGame(s => s.trackLength);
  const peers = useGame(s => s.peers), need = useRaceNeed();
  useGame(s => s.myS); // re-render with the HUD
  const closedId = useGame(s => s.raceClosed), [, setNow] = useState(0);
  // Your finish, with your place in your category, goes with the ride (its history shows it).
  const myFinish = useGame(s => s.race?.entrants.find(e => e.id === s.myId && e.finishMs !== undefined && e.verdict));
  useEffect(() => {
    const g = useGame.getState(), current = g.race;
    if (!myFinish || !current) return;
    const category = categoryOf(myFinish) ?? "trainer", rows = raceStandings(current, () => null, g.trackLength, getMap().closed !== false, g.myId, category), me = rows.find(r => r.me);
    if (me) noteRaceResult({ at: current.startAt, distance: current.distance, timeMs: myFinish.finishMs!, place: me.place, of: rows.length, category, ...(myFinish.verdict ? { verdict: myFinish.verdict } : {}), ...(current.tt ? { tt: true as const } : {}) });
  }, [myFinish]);
  // The category shown in the results (yours unless you pick the other), per race.
  const [shown, setShown] = useState<{ race: number; category: RaceCategoryKey } | null>(null);
  // The countdown ticks on its own (the HUD may be still while paused).
  useEffect(() => { if (race?.phase !== "countdown") return; const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t); }, [race?.phase]);
  // In the countdown, a plan for the road ahead (from your power model or FTP).
  const plan = useRacePacePlan(race, !!race?.entrants.some(e => e.id === myId), selectedTelemetry().mode === "keyboard");
  // In the race, a signed-in rider's power model (Ride Lab, at their own recovery rate): their W′
  // while it runs, and going into the final after it.
  const signedIn = useAccount(a => a.status === "signedIn"), inRace = !!race?.entrants.some(e => e.id === myId);
  const [model, setModel] = useState<{ race: number; cp: number; wPrime: number; recovery?: number } | null>(null);
  useEffect(() => {
    const id = race?.id;
    if (!signedIn || id === undefined || !inRace || model?.race === id) return;
    void fetchFitness().then(f => { if (f?.model.ok) setModel({ race: id, cp: f.model.cp, wPrime: f.model.wPrime, recovery: f.recovery?.r }); }).catch(() => {});
  }, [signedIn, race?.id, inRace]);
  // W′ left (a share, whole per cent) while racing, from the ride's seconds so far.
  const [wLeft, setWLeft] = useState<number | null>(null);
  // While it runs, every entrant's progress a second apart (raceWhy.ts), for the line after it.
  useEffect(() => {
    if (race?.phase !== "racing") { setWLeft(null); return; }
    const t = setInterval(() => {
      const g = useGame.getState(), r = g.race;
      if (!r || r.phase !== "racing") return;
      if (model?.race === r.id) {
        const samples = currentRecording()?.samples ?? [], bal = samples.length ? wPrimeBalance(samples, model) : [];
        const share = bal.length ? Math.round(bal[bal.length - 1] / model.wPrime * 100) : null;
        setWLeft(w => w === share ? w : share);
      }
      const at = (id: string) => { if (id === g.myId) return liveRef.mySnap; const p = g.peers.get(id); return p && p.bufS.length ? { s: p.bufS[p.bufS.length - 1], lap: p.lap } : null; };
      const progress = new Map(raceStandings(r, at, g.trackLength, getMap().closed !== false, g.myId).map(x => [x.id, Number.isFinite(x.progress) ? x.progress : null]));
      recordRaceTick(r, Date.now() + liveRef.serverOffset, id => progress.get(id) ?? null);
    }, 1000);
    return () => clearInterval(t);
  }, [race?.id, race?.phase, model]);
  // Finished: why it went as it did, in a line (where the gap to the winner grew, the W′ left for
  // the final, the draft); again as others finish.
  const finished = race?.entrants.filter(e => e.finishMs !== undefined && e.verdict).length ?? 0;
  const why = useMemo(() => {
    const tr = raceTrace(), g = useGame.getState(), r = g.race, mine = r?.entrants.find(e => e.id === g.myId);
    if (!r || !tr || tr.id !== r.id || tr.startAt !== r.startAt || mine?.finishMs === undefined) return null;
    // The gap to the winner (to second, when you won) only for a placed time.
    const rows = raceStandings(r, () => null, g.trackLength, getMap().closed !== false, g.myId, categoryOf(mine) ?? "trainer").filter(x => x.finishMs !== undefined && x.place > 0);
    const rival = !rows.some(x => x.id === mine.id) ? undefined : rows[0]?.id === mine.id ? rows[1] : rows[0];
    const from = r.startAt - liveRef.serverOffset, to = from + mine.finishMs;
    // (A time trial has no draft to speak of.)
    const all = (currentRecording()?.samples ?? []).filter(x => x.t <= to), seconds = all.filter(x => x.t >= from).map(x => ({ t: x.t - from, p: x.p, dr: r.tt ? undefined : x.dr, d: x.d, alt: x.alt }));
    // W′ (from the ride's start: the warm-up counts) where the final begins: 500 m out in a race of
    // 3 km or less, else 1 km.
    let final = null;
    if (model?.race === r.id && seconds.length) {
      const toGo = r.distance <= 3000 ? 500 : 1000, bal = wPrimeBalance(all, model), start = all.length - seconds.length;
      const at = seconds.findIndex(s => s.d - seconds[0].d >= r.distance - toGo);
      if (at >= 0) final = { share: bal[start + at] / model.wPrime, toGo };
    }
    return raceWhy(tr, { id: mine.id, finishMs: mine.finishMs }, rival ? { id: rival.id, name: rival.name, finishMs: rival.finishMs! } : null, seconds, m => fmtDistance(m, useUnits.getState().units, 1), final);
  }, [race?.id, myFinish?.finishMs, finished, model]);
  if (!race) return null;
  const mine = race.entrants.find(e => e.id === myId), closed = getMap().closed !== false;
  const where = (id: string) => {
    if (id === myId) return liveRef.mySnap;
    const p = peers.get(id);
    return p && p.bufS.length ? { s: p.bufS[p.bufS.length - 1], lap: p.lap } : null;
  };
  const categories = raceCategories(race), myCategory = mine ? categoryOf(mine) : null;
  const category = shown?.race === race.id ? shown.category : myCategory ?? categories[0];
  const rows = raceStandings(race, where, trackLength, closed, myId, category), me = rows.find(r => r.me);
  const named = myCategory === "kb" || categories.length > 1 ? `${CATEGORY[category ?? "trainer"]} · ` : "";
  const laps = raceLap(race.distance, trackLength, closed, me?.progress);
  const km = `${laps ? `${laps.of} LAPS · ` : ""}${raceDistanceLabel(race.distance, trackLength, closed, units).toUpperCase()}`, kind = race.tt ? "TIME TRIAL" : "RACE";

  if (race.phase === "countdown") {
    // A quick race's room calls its race as a scheduled one does, but it reads as any race.
    const scheduled = race.event && !race.quick;
    const left = Math.max(0, Math.ceil((race.startAt - (Date.now() + liveRef.serverOffset)) / 1000));
    // (The seconds are a timer, not read out each tick.)
    return <section className="race-panel" data-phase="countdown">
      <header><span>{scheduled ? `SCHEDULED ${kind}` : kind} · {km}</span><b role="timer">{left >= 60 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : left}</b></header>
      <p>{scheduled ? `Starts at ${new Date(race.startAt - liveRef.serverOffset).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}: everyone here is in, and lines up on one grid.${selectedTelemetry().mode === "keyboard" ? " On the keyboard you'll be out at the start: races are ridden on a trainer or power meter." : ""}` : !mine ? `${rows.filter(r => !r.bot).length} in so far, and the pack.` : selectedTelemetry().mode === "keyboard" ? "You're in, but on the keyboard you'll be out at the start: races are ridden on a trainer or power meter." : race.tt ? "You're in: everyone starts together, and no one drafts: you ride alone." : "You're in: everyone lines up on one start grid at zero."}</p>
      {mine && plan && <p className="race-plan">{plan}</p>}
      {mine?.kg !== undefined && selectedTelemetry().mode !== "keyboard" && <p className="race-weight">You race at {fmtWeight(mine.kg, units)}, your highest this week: a lighter weight counts in races once it has stood 7 days.</p>}
      {mine && liveRef.inputSource === "trainer" && liveRef.inputSignal !== "live" && <p className="race-need">No power reading: pedal, or wake your trainer. Without one you're out at the start.</p>}
      {mine ? <button type="button" className="setup-text-button" onClick={() => raceAction("leave")}>Leave the race</button>
        : need ? <p className="race-need">{RACE_NEED_TEXT[need]}</p>
        : <button type="button" className="setup-primary" onClick={() => raceAction("join")}>Join the race</button>}
    </section>;
  }

  if (race.phase === "racing" && mine && mine.finishMs === undefined && me) {
    const at = rows.indexOf(me), around = rows.filter((_, i) => Math.abs(i - at) <= 2 || i === 0).slice(0, 5);
    return <section className="race-panel" data-phase="racing" data-category={category}>
      <header><span>{kind} · {laps ? `${laps.lap === laps.of ? "LAST LAP" : `LAP ${laps.lap}/${laps.of}`} · ` : ""}{named}{ordinal(me.place)} OF {rows.filter(r => r.place).length}</span><b>{distance(Math.max(0, race.distance - me.progress), units).toFixed(2)}<i>{distanceUnit(units).toUpperCase()} TO GO</i></b></header>
      <ol>{around.map(r => <Row key={r.id} r={r} me={me} />)}</ol>
      {/* W′ only when it runs low (on the rider's own model): what the legs have left for an attack. */}
      {wLeft !== null && wLeft < LOW_W_LIVE && <p className="race-plan race-wbal">{wLeft > 0 ? `W′ ${wLeft} % left` : "W′ spent"}</p>}
      {/* The room's rule: a racer on the keyboard rolls (a trainer still reconnecting, say). */}
      {selectedTelemetry().mode === "keyboard" && <p className="race-need">On the keyboard you roll: the race counts your trainer's or power meter's watts.</p>}
    </section>;
  }

  // Finished, a spectator, or done: the results (closable).
  if (closedId === race.id || (!mine && race.phase === "racing")) return null;
  const my = mine && rows.find(r => r.me);
  return <section className="race-panel" data-phase="results" data-category={category}>
    <header><span>{race.phase === "done" ? "RESULTS" : "FINISHED · RIDERS STILL OUT"} · {race.tt ? "TIME TRIAL · " : ""}{km}</span>
      <button type="button" className="race-close" aria-label="Close the results" onClick={() => useGame.setState({ raceClosed: race.id })}>✕</button></header>
    {categories.length > 1 && <div className="race-categories" role="tablist" aria-label="Category">{categories.map(c => <button key={c} type="button" role="tab" aria-selected={c === category} onClick={() => setShown({ race: race.id, category: c })}>{CATEGORY[c]}</button>)}</div>}
    {my?.verdict && <p className="race-verdict" data-verdict={my.verdict}>{my.verdict === "verified" ? "✓ Your numbers are verified." : my.verdict === "unmeasured" ? "Too little measured power to check, so your time isn't placed." : my.verdict === "estimated" ? "Your power is estimated from wheel speed, so your time isn't placed." : `Not placed: ${my.flag}`}</p>}
    {why && <p className="race-plan race-why">{why}</p>}
    <ol>{rows.map(r => <Row key={r.id} r={r} me={me} results={race.phase === "done" ? "done" : "out"} />)}</ol>
    {/* Done, the same race again from here (a loop: a point-to-point route has less road left). */}
    {race.phase === "done" && closed && !need && <button type="button" className="setup-primary race-again" onClick={() => raceAction("start", race.distance, race.tt)}>{race.tt ? "Time trial again" : "Race again"} · {km}</button>}
  </section>;
}

/** A rider's gap to you, ahead (+) or behind (−); level with you (within a wheel, or rounding to
 *  nothing) "wheel", as the riders near you say it: never "−0 m". */
function sideGap(metres: number, units: Units) {
  const text = fmtGap(Math.abs(metres), units);
  return Math.abs(metres) < 3 || /^0 /.test(text) ? "wheel" : `${metres > 0 ? "+" : "−"}${text}`;
}

/** `results`: the race is done (the unfinished did not finish) or riders are still out on it. */
function Row({ r, me, results }: { r: Standing; me?: Standing; results?: "done" | "out" }) {
  const units = useUnits(s => s.units);
  const v = r.verdict ? VERDICT[r.verdict] : null;
  const gap = r.finishMs !== undefined ? raceTime(r.finishMs) : results === "done" ? "DNF" : results === "out" ? fmtDistance(r.progress > 0 ? r.progress : 0, units) : me && !r.me ? sideGap(r.progress - me.progress, units) : "";
  return <li data-me={r.me}>
    <span className="race-place">{r.place || "–"}</span>
    <span className="race-name">{r.name}{r.bot && <small className="hud-bot">bot</small>}</span>
    {v && <span className="race-mark" data-verdict={r.verdict} title={r.flag ? `${v.title}: ${r.flag}` : v.title}>{v.mark}</span>}
    <span className="race-gap">{gap}</span>
  </li>;
}
