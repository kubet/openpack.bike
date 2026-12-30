// Ask your rides (paid riders, backend api/ask.go): a question in your own words, read by Jev into
// a query, answered by the server from your rides. Shown: the number, then how the question was
// read (the label says what was computed, and that an AI read it); nothing else is generated.
import { useState } from "react";
import { askRides, type AskQuery, type AskReply } from "../accountAnalysis";
import { climb as toClimb, climbUnit, distance as toDistance, distanceUnit, useUnits, type Units } from "../units";
import { formatRideTime } from "./RideSave";
import { formWord } from "../formWord";

const TRIES = ["best 20-min power this year", "distance this month", "am I fresh?"];
const WINDOW: Record<string, string> = { week: "this week", days7: "last 7 days", days30: "last 30 days", month: "this month", lastMonth: "last month", days90: "last 90 days", year: "this year", lastYear: "last year", days365: "last 12 months", all: "all time" };
const RECORD: Record<string, string> = { distance: "Longest ride", time: "Longest ride by time", climb: "Most climbing in a ride", energy: "Most energy in a ride" };
const TOTAL: Record<string, string> = { distance: "Distance", time: "Riding time", climb: "Climbing", energy: "Energy", rides: "Rides" };
/** How you ride (Your fitness's): six weeks, the highest heart rate of all the rides. */
const RIDING: Record<string, string> = { cadence: "Cadence, last 6 weeks", intensity: "Easy, of your riding in the last 6 weeks", hrmax: "Highest heart rate, all your rides", efficiency: "Power per beat, rides of 20 min+ in the last 6 weeks" };
const FITNESS: Record<string, string> = { fitness: "Fitness today", fatigue: "Fatigue today", form: "Form today", cp: "Critical power, from your model", wprime: "W′, from your model", ftp: "FTP, from your model (95 % of its 20 minutes)" };

/** A length of time as the question means it: 5-second, 20-min, 1-hour. */
export function lengthLabel(s: number): string {
  if (s < 60) return `${s}-second`;
  if (s % 3600 === 0) return `${s / 3600}-hour`;
  if (s % 60 === 0) return `${s / 60}-min`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const windowLabel = (w?: string) => !w ? "" : WINDOW[w] ?? (w.startsWith("since") ? `since ${w.slice(5)}` : `in ${w}`);
const day = (at: number) => new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: new Date(at).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });

/** The answer's number and unit, in the rider's units. */
export function answerValue(q: AskQuery, a: NonNullable<AskReply["answer"]>, units: Units): { value: string; unit: string } {
  switch (a.unit) {
    case "W": return { value: String(Math.round(a.value)), unit: a.se ? `W ± ${Math.round(a.se)}` : "W" };
    case "kJ": return q.metric === "wprime" ? { value: a.value.toFixed(1), unit: a.se ? `kJ ± ${a.se.toFixed(1)}` : "kJ" } : { value: Math.round(a.value).toLocaleString(), unit: "kJ" };
    case "s": return { value: formatRideTime(a.value), unit: "" };
    case "rides": return { value: String(a.value), unit: a.value === 1 ? "ride" : "rides" };
    case "load": return { value: String(Math.round(a.value)), unit: "" };
    case "rpm": case "bpm": case "%": return { value: String(Math.round(a.value)), unit: a.unit };
    case "W/bpm": return { value: a.value.toFixed(2), unit: "W/bpm" };
    case "m": return q.metric === "climb" ? { value: Math.round(toClimb(a.value, units)).toLocaleString(), unit: climbUnit(units) } : { value: toDistance(a.value, units).toFixed(1), unit: distanceUnit(units) };
  }
  // Form: a signed number and its word.
  return { value: `${Math.round(a.value) > 0 ? "+" : ""}${Math.round(a.value)}`, unit: formWord(a.value) };
}

/** What was computed, in words: how the question was read. */
export function queryLabel(q: AskQuery, a: AskReply["answer"]): string {
  const when = windowLabel(q.window);
  switch (q.kind) {
    case "best_power": {
      const held = a?.s && a.s !== q.duration ? ` (held ${formatRideTime(a.s)})` : "";
      return `Best ${lengthLabel(q.duration!)} power${held}, ${when}`;
    }
    case "total": return `${TOTAL[q.metric!]}, ${when}${a?.rides && q.metric !== "rides" ? ` · ${a.rides} ride${a.rides === 1 ? "" : "s"}` : ""}`;
    case "record": return `${RECORD[q.metric!]}, ${when}`;
    case "riding": {
      const of = (x: number) => Math.round(x / Math.max(1, a!.mix!.easy + a!.mix!.steady + a!.mix!.hard) * 100);
      const extra = q.metric === "intensity" && a?.mix ? ` · ${of(a.mix.steady)} % steady · ${of(a.mix.hard)} % hard` : q.metric === "efficiency" && a?.before ? ` · ${a.value >= a.before ? "+" : ""}${Math.round((a.value / a.before - 1) * 100)} % on the 6 weeks before` : "";
      return `${RIDING[q.metric!] ?? ""}${extra}`;
    }
  }
  return FITNESS[q.metric!] ?? "";
}

function emptyText(empty: string): string {
  if (empty === "power") return "No rides with power in that period.";
  if (empty === "long") return "No ride with power that long in that period.";
  if (empty === "rides") return "No rides in that period.";
  if (empty === "ftp") return "Training load needs your FTP or your max heart rate: set either in Rider & bike.";
  if (empty === "riding") return "No rides in the last 6 weeks.";
  if (empty === "cadence") return "No rides with cadence in the last 6 weeks.";
  if (empty === "zones") return "How hard needs zones: set your FTP or your max heart rate in Rider & bike.";
  if (empty === "hr") return "No rides with a heart rate yet.";
  if (empty === "ef") return "Power per beat needs a ride of 20 minutes or more with power and a heart rate.";
  return empty;
}

export function AskRides({ openRide }: { openRide?: (id: string, at: number) => void }) {
  const units = useUnits(s => s.units);
  const [q, setQ] = useState(""), [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<AskReply | { error: string } | null>(null);
  const ask = async (text = q) => {
    if (!text.trim() || busy) return;
    setQ(text); setBusy(true);
    setReply(await askRides(text.trim()));
    setBusy(false);
  };
  const unread = reply && "unread" in reply && reply.unread;
  return <section className="ask-rides" aria-label="Ask your rides">
    <form className="account-add" onSubmit={e => { e.preventDefault(); void ask(); }}>
      <input aria-label="Ask your rides" value={q} onChange={e => setQ(e.target.value)} maxLength={200} placeholder="Ask your rides: best 5-min power this year?" autoComplete="off" />
      <button type="submit" className="setup-primary" disabled={busy || !q.trim()}>{busy ? "…" : "Ask"}</button>
    </form>
    {reply && "error" in reply && <p className="ride-detail-note" role="alert">{reply.error}</p>}
    {unread && <p className="ride-detail-note">{unread === "metric" ? "Which number? Distance, time, climbing, energy or rides." : "That isn't a question about your numbers I can answer."} Try{" "}
      {TRIES.map((t, i) => <span key={t}>{i ? " · " : ""}<button type="button" className="page-link" onClick={() => void ask(t)}>{t}</button></span>)}</p>}
    {reply && "query" in reply && reply.query && <div className="ask-answer" aria-live="polite">
      {reply.answer ? <strong className="op-mono">{(v => <>{v.value}{v.unit && <small>{v.unit}</small>}</>)(answerValue(reply.query, reply.answer, units))}</strong>
        : <p className="ride-detail-note">{emptyText(reply.empty ?? "")}</p>}
      <p className="ask-read"><span className="op-mono">AI-read</span>{queryLabel(reply.query, reply.answer)}
        {reply.answer?.at && reply.query.kind !== "fitness" ? <> · {reply.answer.ride && openRide ? <button type="button" className="page-link" onClick={() => openRide(reply.answer!.ride!, reply.answer!.at!)}>{day(reply.answer.at)}</button> : day(reply.answer.at)}</> : null}</p>
    </div>}
  </section>;
}
