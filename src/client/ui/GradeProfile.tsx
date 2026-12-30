// Garmin-style elevation profile + live grade readout.
//
// • Short routes show the whole route; long ones (over WINDOW_FROM) show the road
//   just behind you and the next few kilometres, scrolling as you ride.
// • Bars are coloured by the grade over their own stretch of road (downhill blue,
//   flat green, then yellow → orange → red as the climb steepens), so a long route
//   shows its climbs rather than point-to-point noise.
// • A marker shows the rider; a big colour-coded grade % sits above the chart, and beside it, in
//   the same type, the road's hills (hills.ts): on one, how far to its top or bottom and the height
//   left, with a bar of what is done; on the flat, the next within 3 km; and the draft the wheel
//   ahead gives (painted on the road and over the wheel's head they were too small to read).

import { useEffect, useMemo, useRef, useState } from "react";
import { fmtAhead, fmtClimb, useUnits } from "../units";
import { liveRef, useGame } from "../store";
import { raceLeft } from "../raceStandings";
import { useSensors } from "../ble/state";
import { getMap, getTrack } from "../mapClient";
import { hillNow, roadHeight, routeHills } from "../hills";
import { drawProfile, elevationTable, gradeColor, type ProfileScale, type ProfileStyle } from "./profileGraph";

const W = 474;
const H = 70;
// Kilometre marks along the bottom, without numbers: the panel stays the grade and the road.
const BARS: ProfileStyle = { kind: "bars", bars: 180, padTop: 6, padBottom: 4, ticks: 0 };

export function GradeProfile() {
  const myGrade = useGame((s) => s.myGrade), units = useUnits((s) => s.units);
  const ref = useRef<HTMLCanvasElement>(null);
  const scale = useRef<ProfileScale>(null);
  const table = useMemo(elevationTable, []);
  // The road's hills (every rise and fall of 8 m and more: hills.ts).
  // (On the physics road, as the chart and the grade are: not the drawn road's re-graded heights.)
  const hills = useMemo(() => { const track = getTrack(), heightAt = roadHeight(track); return { track, heightAt, list: routeHills(heightAt, track.length, track.closed) }; }, []);
  // The hill you're on or the next: up or down, on it or not, the way to its top or bottom (or to its
  // foot), its height (left, or all of it), the share done and its colour; rounded, so a change
  // re-renders the card a few times a hill.
  const [hill, setHill] = useState<{ up: boolean; on: boolean; dist: string; height: number; done: number; color: string } | null>(null);
  // The draft the wheel ahead gives, in whole per cent (the POWER reads green with it).
  const draft = useGame(s => s.myDraftShare > .05 ? Math.round(s.myDraftShare * 100) : null);

  // Redrawn at 10 Hz from the live position, so the scale keeps easing even while stopped.
  useEffect(() => {
    const canvas = ref.current, ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const draw = () => {
      // Drawn at the width the panel gives it (the card is 500 px, less on a narrow phone).
      const dpr = window.devicePixelRatio || 1, w = Math.round(canvas.clientWidth) || W;
      if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(H * dpr); }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const g = useGame.getState(), s = g.myS;
      scale.current = drawProfile(ctx, w, H, table, s, units, scale.current, BARS);
      // In a race, the road ends at its finish line.
      const at = hillNow(hills.list, s, hills.track.length, hills.track.closed, hills.heightAt, raceLeft(g.race, g.myId, liveRef.mySnap, hills.track.length, hills.track.closed));
      const next = !at ? null : at.state === "on"
        ? (at.toGo < 20 ? null : { up: at.hill.gain > 0, on: true, dist: fmtAhead(at.toGo, units), height: Math.round(at.left), done: Math.round(at.done * 100), color: gradeColor(at.hill.gain / Math.max(1, at.hill.length)) })
        : { up: at.hill.gain > 0, on: false, dist: fmtAhead(at.in, units), height: Math.round(Math.abs(at.hill.gain)), done: 0, color: "" };
      setHill(was => was?.up === next?.up && was?.on === next?.on && was?.dist === next?.dist && was?.height === next?.height && was?.done === next?.done ? was : next);
    };
    draw();
    const id = setInterval(draw, 100);
    return () => clearInterval(id);
  }, [table, units, hills]);

  // To one decimal, and a grade that rounds to 0 is 0 (not "-0.0").
  const fmt = (grade: number) => { const p = Math.round(grade * 1000) / 10 || 0; return `${p >= 0 ? "+" : ""}${p.toFixed(1)}%`; };
  // What the trainer makes of the road. In ERG it holds watts whatever the grade, so the grade is
  // only the road (it sets the speed), not what the legs feel; in Follow route with the hill feel
  // turned down, the legs feel less of a climb than the road shows.
  const mode = useSensors(s => s.resistance === "on" ? s.controlMode : null), difficulty = useSensors(s => s.difficulty);
  const watts = useSensors(s => s.controlLive?.unit === "W" ? Math.round(s.controlLive.appliedTarget ?? s.controlLive.target) : null);
  const coachWind = useSensors(s => s.resistance === "on" ? s.controlLive?.coachWind : undefined);
  const erg = mode === "erg";
  // (Virtual gears ride the real road; a simulation's hill feel softens its climbs only.)
  const felt = mode === "route" && myGrade > 0 ? Math.min(.15, myGrade * difficulty) : null;
  const feltDiffers = felt !== null && fmt(felt) !== fmt(myGrade);
  return (
    <div className="hud-grade">
      <div className="grade-readout" data-erg={erg || undefined} style={erg ? undefined : { color: gradeColor(myGrade) }}>
        <span className="label">{erg ? "ROAD" : "GRADE"}</span>
        <span className="value">{fmt(myGrade)}</span>
        {erg && <span className="grade-feel" title="ERG: the trainer holds the set watts whatever the grade; the road only sets your speed">ERG holds {watts ?? "—"} W</span>}
        {feltDiffers && coachWind === undefined && <span className="grade-feel" title="The hill feel (Setup → Resistance) scales the climbs the trainer gives you">feels {fmt(felt!)}</span>}
        {(hill !== null || draft !== null) && <span className="grade-more">
          {hill !== null && <span className={hill.on ? "grade-top" : "grade-next"}><span className="label">{hill.on ? (hill.up ? "TO TOP" : "TO BOTTOM") : hill.up ? "CLIMB IN" : "DESCENT IN"}</span><span className="value">{!hill.on && <span className="grade-in">in </span>}{hill.dist}</span><span className="value grade-up">{hill.up ? "↑" : "↓"} {fmtClimb(hill.height, units)}</span></span>}
          {draft !== null && <span className="grade-draft"><span className="label">DRAFT</span><span className="value">{draft}%</span></span>}
        </span>}
      </div>
      {/* How much of the hill you're on is behind you (the rest to go), in its colour: over the
          chart's top edge, so the card keeps its height (clear of a phone's touch controls). */}
      <div className="grade-chart">
        {hill?.on && <div className="grade-climb" role="meter" aria-label={hill.up ? "Climb done" : "Descent done"} aria-valuemin={0} aria-valuemax={100} aria-valuenow={hill.done}><span style={{ width: `${hill.done}%`, background: hill.color }} /></div>}
        <canvas ref={ref} />
      </div>
    </div>
  );
}
