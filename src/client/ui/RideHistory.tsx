// The profile's Rides tab: one card on top, the rider (signed in, their FTP and today's form, the way
// into Your fitness; the weekly goal's week) over their best power; then the rides by day,
// newest first, those saved in this browser and, signed in, the account's from other devices among
// them. Continue one where it stopped, or open its page (graphs, power curve, zones), where it
// downloads as a .FIT file or is deleted. Signed in, the account's analysis stands in for the page
// (where the energy went, the climbs, the model).
import { useEffect, useMemo, useState } from "react";
import { powerCurve } from "../rideAnalysis";
import { accountRides, useAccount, type ServerRide } from "../account";
import { fetchFitness, type Fitness } from "../accountAnalysis";
import { RideAnalysis } from "./RideAnalysis";
import { FitnessDialog, FitnessNote, FitnessStrip, stripShows } from "./FitnessPanel";
import { racePlace } from "../raceStandings";
import { useLocation, useNavigate } from "react-router-dom";
import { distance as toDistance, distanceUnit, useUnits } from "../units";
import { useSavedRides } from "./useSavedRides";
import { formatRideTime } from "./RideSave";
import { downloadFit, SAVED_RIDES_KEPT } from "../world/savedRides";
import type { SavedRide } from "../rideRecorder";
import { RideDetail } from "./RideDetail";
import { recordCount } from "../segmentRecords";
import { weekRides } from "../weekGoal";
import { dayLabel } from "./dayLabel";
import { rideDays } from "./rideDays";
import { CARD_BESTS } from "../ridePage";

/** The week's riding in hours and minutes, the units small ("2 h 10", "45 min"; a clock's "20:00"
 *  read as eight in the evening). */
function weekTime(s: number) {
  const m = Math.round(s / 60), h = Math.floor(m / 60), r = m % 60;
  return h ? <>{h}<small>h</small>{r ? ` ${String(r).padStart(2, "0")}` : ""}</> : <>{m}<small>min</small></>;
}

export function RideHistory({ signedIn, signIn }: { signedIn: boolean; signIn: () => void }) {
  const nav = useNavigate(), units = useUnits(s => s.units), ask = useAccount(s => !!s.plan?.ask), checking = useAccount(s => s.status === "checking"), accountWeek = useAccount(s => s.week);
  const { rides, remove, loaded } = useSavedRides();
  const [open, setOpen] = useState<SavedRide | null>(null);
  const [account, setAccount] = useState<ServerRide[]>([]), [fitness, setFitness] = useState<Fitness | null>(null), [fitnessRead, setFitnessRead] = useState(false);
  const [analysing, setAnalysing] = useState<{ server: ServerRide; local?: SavedRide } | null>(null), [fitnessOpen, setFitnessOpen] = useState(false);
  useEffect(() => {
    setFitnessRead(false);
    if (!signedIn) { setAccount([]); setFitness(null); return; }
    let live = true;
    accountRides().then(r => { if (live) setAccount(r.rides); }).catch(() => {});
    fetchFitness().then(f => { if (live) setFitness(f); }).catch(() => {}).finally(() => { if (live) setFitnessRead(true); });
    return () => { live = false; };
  }, [signedIn]);
  // Come for it (the home's Your fitness): its window opens once there's fitness to show, once.
  const location = useLocation(), wantFitness = !!(location.state as { fitness?: boolean } | null)?.fitness;
  useEffect(() => {
    if (!wantFitness || !fitness) return;
    if (fitness.rides) setFitnessOpen(true);
    nav(location.pathname, { replace: true, state: null });
  }, [wantFitness, fitness]);
  const onAccount = useMemo(() => new Map(account.map(r => [r.clientId, r])), [account]);
  const openAccountRide = (id: string, at: number) => { const r = account.find(x => x.id === id); setAnalysing({ server: r ?? { id, startedAt: at, routeName: "Your ride" } as ServerRide, local: r && rides.find(l => l.id === r.clientId) }); };
  // A ride's page: the account's analysis when it's there, else its page in this browser.
  const openRide = (r: SavedRide) => onAccount.has(r.id) ? setAnalysing({ server: onAccount.get(r.id)!, local: r }) : setOpen(r);
  // The best power at each: signed in, the account's (every analysed ride, spikes taken out, measured
  // power only); a guest's, or an account with none analysed yet (or not read), the rides kept here
  // (measured seconds only: no keyboard, no basic trainer's estimate); none while that's unknown.
  // Each opens its ride as its row does.
  const bests = useMemo(() => {
    if (checking || signedIn && !fitnessRead) return [];
    if (fitness?.curveAll.length) {
      const at = new Map(fitness.curveAll.map(p => [p.s, p]));
      return CARD_BESTS.map(([s, label]) => { const p = at.get(s); return { label, watts: p?.w, open: p ? () => openAccountRide(p.ride, Date.parse(p.at)) : undefined }; });
    }
    const best = new Map<number, { watts: number; ride: SavedRide }>();
    for (const r of rides) if (!r.estimated) for (const p of powerCurve(r.samples, CARD_BESTS.map(b => b[0]))) {
      const was = best.get(p.seconds);
      if (!was || p.watts > was.watts) best.set(p.seconds, { watts: p.watts, ride: r });
    }
    return CARD_BESTS.map(([s, label]) => { const b = best.get(s); return { label, watts: b?.watts, open: b ? () => openRide(b.ride) : undefined }; });
  }, [checking, signedIn, fitnessRead, fitness, rides, account]);
  // The weekly goal's week, as Your fitness and the home say it (weekGoal.ts): the account's pedalled
  // rides from this Monday, on any device; the keyboard's don't count. A guest has none.
  const now = Date.now(), week = weekRides(signedIn ? accountWeek : undefined, now);
  const days = useMemo(() => rideDays(rides, account), [rides, account]);
  const fit = signedIn && stripShows(fitness), hasBests = bests.some(b => b.watts !== undefined);

  const carryOn = (r: SavedRide) => { try { localStorage.setItem("openpack:map", r.map); } catch { /* only a convenience */ } nav(`/play?map=${encodeURIComponent(r.map)}&resume=${r.id}`); };
  const where = (r: SavedRide) => r.finished ? "Finished" : r.closed ? `Lap ${r.stats.laps + 1}` : `${Math.min(100, Math.floor(r.s / (r.routeLength || 1) * 100))}% of the route`;
  // A raced ride says how it went: its race, or of several the best place.
  const raced = (r: { races?: SavedRide["races"] }) => {
    const races = r.races ?? [], placed = races.filter(x => x.place > 0).sort((a, b) => a.place / a.of - b.place / b.of);
    if (!races.length) return "";
    const best = placed[0], how = best ? racePlace(best) : "not placed";
    return races.length === 1 ? ` · ${races[0].tt ? "Time trial" : "Race"} ${how}` : ` · ${races.length} races, best ${how}`;
  };

  // Its personal records on segments, as Strava counts them.
  const records = (r: SavedRide) => { const n = recordCount(r.efforts); return n ? ` · ${n} PR${n === 1 ? "" : "s"}` : ""; };

  const keptActions = (r: SavedRide) => <KeptRideActions ride={r} remove={onAccount.has(r.id) ? undefined : () => { setOpen(null); setAnalysing(null); remove(r.id); }} />;
  // A row's name: what opens, and what the row says (a screen reader hears it all).
  const rowLabel = (kind: string, title: string, says: string) => `${kind} of ${title}: ${says}`;
  const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  return <div className="ride-history">
    {/* A guest's page already says "saved in this browser" over the tabs. */}
    {!signedIn && <p className="ride-history-note">The newest {SAVED_RIDES_KEPT} stay here. <button type="button" className="page-link" onClick={signIn}>Sign in</button> to keep them on any device.</p>}

    {(fit || week.rides > 0 || hasBests) && <div className="rides-card">
      {(fit || week.rides > 0) && <div className="rides-now">
        {fit && <FitnessStrip fitness={fitness} open={() => setFitnessOpen(true)} />}
        {week.rides > 0 && <dl className="rides-week op-mono" aria-label="This week">
          <div><dt>This week · {week.rides} {week.rides === 1 ? "ride" : "rides"}</dt><dd>{weekTime(week.s)}</dd></div>
        </dl>}
      </div>}
      {hasBests && <section className="rides-best" aria-label="Best power">
        <ul className="op-mono">{bests.map(b => <li key={b.label}>
          <button type="button" disabled={!b.open} onClick={b.open} aria-label={b.watts === undefined ? `Best ${b.label}: none yet` : `Best ${b.label}: ${Math.round(b.watts)} W, open its ride`}>
            <span>{b.label}</span><b>{b.watts === undefined ? "—" : <>{Math.round(b.watts)}<small>W</small></>}</b>
          </button>
        </li>)}</ul>
      </section>}
    </div>}
    {signedIn && <FitnessNote fitness={fitness} open={() => setFitnessOpen(true)} />}

    {days.map(([day, list]) => <section key={day} className="rides-day" aria-label={dayLabel(day, now)}>
      <h2>{dayLabel(day, now)}</h2>
      <ul>{list.map(({ kept, at, ride: r }) => kept ? <li key={r.id} className="rides-row" data-finished={r.finished || undefined}>
        <button type="button" className="rides-what" disabled={r.samples.length < 2} aria-label={rowLabel(onAccount.has(r.id) ? "Analysis" : "Details", r.title, `${clock(at)} · ${where(r)}${raced(r)}${records(r)}`)} onClick={() => openRide(r)}>
          <strong>{r.title}</strong>
          <small className="op-mono">{clock(at)} · {where(r)}{raced(r)}{records(r)}</small>
        </button>
        <span className="rides-stats op-mono"><b>{toDistance(r.stats.distance, units).toFixed(1)}<i>{distanceUnit(units)}</i></b><b>{formatRideTime(r.stats.time)}</b></span>
        {/* A ride too short for a page is deleted here. */}
        {(!r.finished || r.samples.length < 2) && <span className="rides-actions">
          {!r.finished && <button type="button" className="setup-text-button rides-continue" aria-label={`Continue ${r.title}`} onClick={() => carryOn(r)}>Continue ▸</button>}
          {r.samples.length < 2 && keptActions(r)}
        </span>}
      </li>
      // A ride on the account from another device: its analysis.
      : <li key={`account-${r.id}`} className="rides-row">
        <button type="button" className="rides-what" aria-label={rowLabel("Analysis", r.routeName, `${clock(r.startedAt)}${raced(r)}`)} onClick={() => setAnalysing({ server: r })}>
          <strong>{r.routeName}</strong>
          <small className="op-mono">{clock(r.startedAt)}{raced(r)}</small>
        </button>
        <span className="rides-stats op-mono"><b>{toDistance(r.distanceMeters, units).toFixed(1)}<i>{distanceUnit(units)}</i></b><b>{formatRideTime(r.movingSeconds)}</b></span>
      </li>)}</ul>
    </section>)}

    {open && <RideDetail ride={open} others={rides} close={() => setOpen(null)} actions={keptActions(open)} />}

    {analysing && <RideAnalysis rideId={analysing.server.id} title={analysing.local?.title ?? analysing.server.routeName} startedAt={analysing.server.startedAt} fitness={fitness}
      close={() => setAnalysing(null)} fallback={analysing.local && analysing.local.samples.length > 1 ? () => { const l = analysing.local!; setAnalysing(null); setOpen(l); } : undefined}
      actions={analysing.local && <KeptRideActions ride={analysing.local} />} />}
    {fitnessOpen && fitness && <FitnessDialog fitness={fitness} close={() => setFitnessOpen(false)} ask={ask}
      openRide={(id, at) => { setFitnessOpen(false); openAccountRide(id, at); }} />}

    {loaded && !rides.length && !account.length && <div className="rides-empty">
      <strong>No rides yet</strong>
      <p>Every ride saves itself as you go. It waits here to be continued or downloaded as a .FIT file.</p>
      <button type="button" className="setup-primary" onClick={() => nav("/")}>Pick a route ▸</button>
    </div>}
  </div>;
}

/** A kept ride's own actions, beside its page's close: its .FIT file, and delete (a second press: a
 *  saved ride can hold hours of riding). A ride on the account has no delete: it would only take
 *  this browser's copy, the ride staying on the account. */
function KeptRideActions({ ride, remove }: { ride: SavedRide; remove?: () => void }) {
  const [confirming, setConfirming] = useState(false);
  return <span className="ride-detail-actions">
    <button type="button" className="setup-text-button" disabled={ride.samples.length < 2} aria-label={`Download ${ride.title} as a .FIT file`} onClick={() => downloadFit({ title: ride.title, samples: ride.samples, events: ride.events, stats: ride.stats })}>.FIT</button>
    {remove && <button type="button" className="setup-text-button rides-delete" data-confirm={confirming || undefined} aria-label={confirming ? "Confirm: delete this ride" : `Delete ${ride.title}`} onBlur={() => setConfirming(false)} onClick={() => { if (confirming) { setConfirming(false); remove(); } else setConfirming(true); }}>{confirming ? "Delete?" : "Delete"}</button>}
  </span>;
}
