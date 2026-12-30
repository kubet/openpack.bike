// Scheduled rides on the home page's Race and Group tabs (events.ts): the next one of that kind (or
// a shared link's), on one line: when and where, how many are in, with I'm in (signed in) or Ride
// once its room is open; and,
// signed in, "Later…" beside the race lengths (or the group's options) to schedule the chosen
// route for a time, its picker in place of the tab's note while open.
import { useEffect, useMemo, useState } from "react";
import { useAccount } from "../account";
import { fmtDistance, useUnits } from "../units";
import { raceDistanceLabel } from "../raceStandings";
import { EVENT_SOONEST_MS, downloadCalendar, eventLink, eventOpen, eventWhat, eventWhen, listEvents, scheduleEvent, setEventIn, type RideEvent } from "../events";
import type { ModeEvents } from "./ModePanel";

/** The local date-time an input shows for `t` (minutes, no seconds). */
const localInput = (t: number) => new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
/** The first half hour at least 15 minutes away: a time worth gathering for. */
const nextHalfHour = (now: number) => Math.ceil((now + 15 * 60000) / 1800000) * 1800000;

/** A kind's scheduled rides, kept fresh (every 30 s; open or not re-read every 15 s). */
export function useScheduledRides(kind: RideEvent["kind"]) {
  const signedIn = useAccount(s => s.status === "signedIn");
  const [events, setEvents] = useState<RideEvent[]>([]), [, tick] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () => listEvents(kind).then(list => { if (live && list) setEvents(list); });
    load();
    const loader = setInterval(load, 30000), clock = setInterval(() => tick(n => n + 1), 15000);
    return () => { live = false; clearInterval(loader); clearInterval(clock); };
  }, [kind, signedIn]);
  const replace = (e: RideEvent) => setEvents(list => list.some(x => x.id === e.id) ? list.map(x => x.id === e.id ? e : x) : [...list, e].sort((a, b) => a.startAt - b.startAt));
  return { events, replace, signedIn };
}

/** Whether "Later…" is offered: signed in, on a built-in route (your own is for you and those you invite). */
export const canSchedule = (signedIn: boolean, route?: string) => signedIn && !!route && !route.startsWith("route_");

/** The picker: a start time, Schedule (the link copied), Cancel. */
export function ScheduleLater({ kind, route, distance, together, done }: { kind: RideEvent["kind"]; route: string; distance?: number; together?: boolean; done: (e: RideEvent | null, note?: string) => void }) {
  const [when, setWhen] = useState(() => localInput(nextHalfHour(Date.now()))), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const schedule = async () => {
    const startAt = new Date(when).getTime();
    if (!(startAt >= Date.now() + EVENT_SOONEST_MS)) { setError("Pick a start at least 5 minutes from now."); return; }
    // Once: a second click while it is on its way would schedule it twice.
    setBusy(true);
    const res = await scheduleEvent({ map: route, kind, startAt, ...(kind === "race" ? { distance } : { together: !!together }) });
    setBusy(false);
    if ("error" in res) { setError(res.error); return; }
    const copied = await navigator.clipboard?.writeText(eventLink(res.event)).then(() => true, () => false);
    done(res.event, copied ? "Scheduled: its link is copied, to share." : "Scheduled.");
  };
  return <>
    <div className="op-mode-row op-event-picker">
      <input type="datetime-local" aria-label="Start" value={when} min={localInput(Date.now() + EVENT_SOONEST_MS)} onChange={e => setWhen(e.target.value)} />
      <button type="button" className="op-mode-button" disabled={busy} onClick={schedule}>{busy ? "Scheduling…" : "Schedule"}</button>
      <button type="button" className="setup-text-button" onClick={() => done(null)}>Cancel</button>
    </div>
    {error && <p className="op-mode-note" role="alert">{error}</p>}
  </>;
}

/** The next ride (a shared link's instead): one line, so the tab still fits the home page. */
export function ScheduledRides({ kind, list, replace, signedIn, titleOf, routeOf, ride, focus }: { kind: RideEvent["kind"]; list: RideEvent[]; replace: (e: RideEvent) => void; signedIn: boolean } & ModeEvents) {
  const units = useUnits(s => s.units);
  // The next ride that can still be ridden: a race once started can't be entered (its countdown is
  // over), so it doesn't hold the one line from the race after it.
  const open = list.filter(e => !(e.kind === "race" && e.startAt <= Date.now()));
  const shown = useMemo(() => (focus && focus.kind === kind ? [focus, ...open.filter(e => e.id !== focus.id)] : open).slice(0, 1), [list, focus, kind]);
  if (!shown.length) return null;
  const km = (e: RideEvent) => (m: number) => { const r = routeOf(e.map); return raceDistanceLabel(m, r?.length ?? 0, r?.closed ?? false, units); };
  const title = (e: RideEvent) => `${eventWhat(e, km(e))} · ${titleOf(e.map)}`;
  return <ul className="op-events" aria-label={kind === "race" ? "Scheduled races" : "Scheduled group rides"}>{shown.map(e => {
    const open = eventOpen(e);
    return <li key={e.id} data-open={open} data-focus={focus?.id === e.id || undefined}>
      <span className="op-event-when">{eventWhen(e.startAt)}</span>
      <span className="op-event-what" title={`Scheduled by ${e.by}`}>{title(e)} <small>· {e.riders} in</small></span>
      {open ? <button type="button" className="op-mode-button op-event-ride" onClick={() => ride(e)}>Ride</button>
        : signedIn ? <button type="button" className="op-mode-button" aria-pressed={!!e.in} onClick={() => setEventIn(e.id, !e.in).then(x => { if (x) replace(x); })}>{e.in ? "In ✓" : "I'm in"}</button>
        : <span />}
      {e.in && !open ? <button type="button" className="setup-text-button" onClick={() => downloadCalendar(e, title(e))}>Calendar</button> : <span />}
    </li>;
  })}</ul>;
}
