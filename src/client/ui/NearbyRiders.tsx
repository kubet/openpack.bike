// Riders around you on the road: the nearest few ahead and behind, with the gap
// in seconds at your speed (a real on-road gap, not a lap position), or in metres
// while you are stopped; and your ghost, however far, by its race with you (laps and
// all, its time gap where you are). Hidden when nobody is within reach.
import { liveRef, useGame } from "../store";
import { fmtRiderGap, useUnits } from "../units";
import { getTrack } from "../mapClient";
import { routeDelta } from "@shared/routeCurve";
import { isBotId, type Jersey } from "@shared/protocol";
import { jerseyKit } from "@shared/appearance";
import { JERSEY_WORDS } from "../jerseys";
import { NEARBY_REACH_M } from "../rideOns";

const AHEAD = 3, BEHIND = 2;
/** The ghost of your last ride: its tint on the road. */
const GHOST_COLOR = "#ffa033";

type NearRow = { id: string; name: string; color: string; bot: boolean; jersey?: Jersey };

/** A rider in the list; a person (not a bot, not the ghost) is a button: a tap gives them a ride on. */
function Row({ r, gap, behind = false }: { r: NearRow; gap: string; behind?: boolean }) {
  const inner = <><i style={{ background: r.color }} /><span>{r.name}{r.bot && <small className="hud-bot">bot</small>}{r.jersey && <small className="hud-bot" data-jersey={r.jersey}>{JERSEY_WORDS[r.jersey]}</small>}</span><b>{gap}</b></>;
  const cls = `hud-nearby-row${behind ? " is-behind" : ""}`;
  if (r.bot || r.id === "ghost") return <div className={cls}>{inner}</div>;
  return <button type="button" className={`${cls} is-person`} title="Ride on" aria-label={`Give ${r.name} a ride on (${gap}${r.jersey ? `, ${JERSEY_WORDS[r.jersey]}` : ""})`} onClick={() => { liveRef.rideOnTo = r.id; liveRef.rideOnRequest++; }}>{inner}</button>;
}

export function NearbyRiders() {
  const units = useUnits(s => s.units);
  const myS = useGame(s => s.myS), myV = useGame(s => s.myV), myName = useGame(s => s.myName), peers = useGame(s => s.peers), ghosts = useGame(s => s.ghostChoice !== "off");
  const track = getTrack();
  const rows = [...peers.values()].map(p => {
    const s = p.bufS.at(-1) ?? 0;
    // Positive: ahead of you along the road.
    const gap = routeDelta(s, myS, track.length, track.closed);
    // The jersey colour: the same colour you see on the road.
    return { id: p.id, name: p.name, color: p.appearance ? jerseyKit(p.appearance, p.jersey).jersey : "#f0c93a", gap, v: p.v, bot: isBotId(p.id), ...(p.jersey ? { jersey: p.jersey } : {}) };
  });
  // (Re-read with each of your moves, as the HUD refreshes.) The ghost is your race: laps and all,
  // and shown however far it is.
  if (ghosts && liveRef.ghostS !== null) rows.push({ id: "ghost", name: liveRef.ghostLabel || "Ghost", color: GHOST_COLOR, gap: liveRef.ghostAheadM ?? routeDelta(liveRef.ghostS, myS, track.length, track.closed), v: 0, bot: false });
  const near = rows.filter(r => r.id === "ghost" || Math.abs(r.gap) <= NEARBY_REACH_M);
  if (!near.length) return null;
  // The nearest few, and the ghost among them however far it is.
  const nearest = <T extends { id: string },>(list: T[], n: number) => { const top = list.slice(0, n), ghost = list.find(r => r.id === "ghost"); return ghost && !top.includes(ghost) ? [...top.slice(0, n - 1), ghost] : top; };
  const ahead = nearest(near.filter(r => r.gap > 0).sort((a, b) => a.gap - b.gap), AHEAD).reverse();
  const behind = nearest(near.filter(r => r.gap <= 0).sort((a, b) => b.gap - a.gap), BEHIND);
  // Rounded as the label shows it before it is split, so 59.6 s reads 1:00, not 60s, and 119.6 s 2:00, not 1:60.
  const clock = (signed: number) => {
    const exact = Math.abs(signed), seconds = exact < 10 ? Math.round(exact * 10) / 10 : Math.round(exact);
    return `${signed > 0 ? "+" : "−"}${seconds < 60 ? `${seconds < 10 ? seconds.toFixed(1) : seconds}s` : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`}`;
  };
  const label = (r: { id: string; gap: number }) => {
    if (Math.abs(r.gap) < 3) return "wheel";
    // The ghost: how long before you it rode where you are.
    if (r.id === "ghost" && liveRef.ghostGapS !== null) return clock(liveRef.ghostGapS);
    // Stopped or rolling slowly, time gaps mean nothing: show the distance instead.
    if (myV < 3) return fmtRiderGap(r.gap, units);
    return clock(r.gap / myV);
  };
  return (
    <aside className="hud-nearby" aria-label="Riders near you">
      {ahead.map(r => <Row key={r.id} r={r} gap={label(r)} />)}
      <div className="hud-nearby-row is-me"><i /><span>{myName || "You"}</span><b>you</b></div>
      {behind.map(r => <Row key={r.id} r={r} gap={label(r)} behind />)}
    </aside>
  );
}
