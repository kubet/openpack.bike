// Segment banner — drops in when the rider enters a named segment.
// Bare type over the world, no card: kind label in JetBrains Mono
// kicker style, segment name in Bebas Neue (matching the landing/setup
// headlines), accent colour driven by segment kind; a soft shadow
// keeps it legible on sky and snow.

import { useRef, useState, useEffect } from "react";
import { fmtClimb, fmtDistance, useUnits } from "../units";
import { useGame } from "../store";
import { getMap, routeKey } from "../mapClient";
import { myEfforts, segmentBoard, useAccount } from "../account";
import { accountBests, boardFor, lapClock, placeLine } from "../segmentBoards";
import { mergeBests, rankWords, segmentBests } from "../segmentRecords";
import { mapTitle } from "../world/routeList";
import { JERSEY_WORDS } from "../jerseys";
import { BannerQueue } from "./bannerQueue";
import { JERSEY_COLORS } from "@shared/appearance";

const KIND_COLORS: Record<string, string> = {
  sprint: "#f0c93a",   // yellow
  kom: "#e74c3c",      // red — climb
  descent: "#2ecc71",  // green
  rollers: "#3498db",  // blue
};

/** `segment`: a finished segment's banner (its place on the boards joins its line when it comes);
 *  `entered`: a segment just entered (the day's fastest joins its line). */
interface Banner { kind: string; name: string; meta?: string; color: string; segment?: string; entered?: string }

export function SegmentBanner() {
  const activeSegment = useGame((s) => s.activeSegment);
  const lastLap = useGame((s) => s.lastLap);
  const lastSegmentTime = useGame((s) => s.lastSegmentTime);
  const official = useGame((s) => s.officialSegment);
  const rideOn = useGame((s) => s.rideOn);
  const routeBadge = useGame((s) => s.routeBadge);
  const jerseyNote = useGame((s) => s.jerseyNote);
  const raceOut = useGame((s) => s.raceOut);
  // A race's panel holds that spot (its countdown, your place, your result): the best banner of the
  // race's time (`keep`: a jersey or a route's badge, then a record) waits it out (bannerQueue.ts).
  const racing = useGame((s) => !!s.race && s.race.id !== s.raceClosed && (s.race.phase === "countdown" || s.race.entrants.some(e => e.id === s.myId)));
  const [banner, setBanner] = useState<Banner | null>(null);
  const queue = useRef<BannerQueue<Banner> | null>(null);
  queue.current ??= new BannerQueue<Banner>(setBanner);
  // Up now; or after the one up (a segment's time behind the lap's banner on the same line, a
  // jersey behind the time).
  const show = (next: Banner, ms: number, keep = 0) => queue.current!.show(next, ms, keep);
  const showNext = (next: Banner, ms: number, keep = 0) => queue.current!.after(next, ms, keep);
  useEffect(() => () => queue.current!.stop(), []);
  useEffect(() => queue.current!.setRacing(racing), [racing]);
  // What the store held when the ride's HUD mounted belongs to the ride before: never announced.
  const atMount = useRef({ segment: activeSegment?.id, time: lastSegmentTime, lap: lastLap?.id, official, rideOn, badge: routeBadge?.id, jersey: jerseyNote, raceOut: raceOut?.id });

  // Signed in, your best on each of the route's segments from any device (the account's official
  // times) joins this browser's, so a record is a record wherever it was ridden.
  const signedIn = useAccount(s => s.status === "signedIn");
  useEffect(() => {
    if (!signedIn) return;
    let alive = true;
    const route = getMap().meta.name;
    void myEfforts(routeKey()).then(efforts => {
      if (!alive || !efforts) return;
      for (const [segment, times] of accountBests(efforts)) mergeBests(route, segment, times);
    });
    return () => { alive = false; };
  }, [signedIn]);

  // Segment entered: its name, your best on it, and the day's fastest on its board
  // when the board answers.
  useEffect(() => {
    if (!activeSegment || activeSegment.id === atMount.current.segment) return;
    const segment = activeSegment, best = segmentBests(getMap().meta.name, segment.id)[0];
    show({ kind: segment.kind, name: segment.name, meta: best ? `your best ${lapClock(best)}` : undefined, color: KIND_COLORS[segment.kind] ?? "#f0c93a", entered: segment.id }, 4000);
    let alive = true;
    void segmentBoard(routeKey(), segment.id, "trainer", "day").then(day => {
      const top = day?.rows[0];
      // (Yourself already reads as your best.)
      if (alive && top && !top.you) queue.current!.amend(b => b.entered === segment.id ? { ...b, meta: [b.meta, `fastest today ${lapClock(top.ms)} ${top.name}`].filter(Boolean).join(" · ") } : b);
    });
    return () => { alive = false; };
  }, [activeSegment?.id]);

  // Segment finished: your time, and where it places among your best (Strava's medals in words).
  useEffect(() => {
    if (!lastSegmentTime || lastSegmentTime === atMount.current.time) return;
    const segment = getMap().meta.segments?.find(s => s.id === lastSegmentTime.id);
    if (!segment) return;
    showNext({
      kind: rankWords(lastSegmentTime.rank) ? `${segment.kind ?? "segment"} · ${rankWords(lastSegmentTime.rank)}` : `${segment.kind ?? "segment"} done`,
      name: lapClock(lastSegmentTime.timeMs),
      meta: segment.name,
      color: lastSegmentTime.isPR ? "#2ecc71" : KIND_COLORS[segment.kind ?? ""] ?? "#f0c93a",
      segment: segment.id,
    }, 6000, lastSegmentTime.isPR ? 1 : 0);
  }, [lastSegmentTime]);

  // The room's official time: signed in, its place on the day's board joins the banner's line (or
  // why it is on none). The board is read again while it hasn't this time yet (kept a moment later,
  // longer on a busy server), within the banner's life.
  useEffect(() => {
    if (!official || official === atMount.current.official || useAccount.getState().status !== "signedIn") return;
    const segment = getMap().meta.segments?.find(s => s.id === official.id);
    if (!segment) return;
    let alive = true;
    // (The time's banner may be up, waiting behind another, or held back by a race.)
    const add = (line: string) => { if (alive) queue.current!.amend(b => b.segment === official.id ? { ...b, meta: `${segment.name} · ${line}` } : b); };
    const board = boardFor(official);
    if ("none" in board) { add(`not on the boards: ${board.none.replace(/\.$/, "").toLowerCase()}`); return; }
    if (official.towed) { add("kept together: not on the boards"); return; }
    void (async () => {
      for (let tries = 0; tries < 4 && alive; tries++) {
        const day = await segmentBoard(routeKey(), official.id, board.cat, "day");
        if (day?.you && day.you.ms <= official.ms + 1) { const line = placeLine(day, lapClock, board.cat === "kb"); if (line) add(line); return; }
        await new Promise(r => setTimeout(r, 700));
      }
    })();
    return () => { alive = false; };
  }, [official]);

  // A segment jersey won (the day's fastest on the route's sprint or climb) or lost to a faster time.
  useEffect(() => {
    if (!jerseyNote || jerseyNote === atMount.current.jersey) return;
    const what = jerseyNote.jersey === "sprint" ? "sprint" : "climb";
    const color = jerseyNote.jersey === "sprint" ? JERSEY_COLORS.sprint.jersey : JERSEY_COLORS.kom.accent;
    showNext(jerseyNote.led
      ? { kind: JERSEY_WORDS[jerseyNote.jersey], name: "Fastest", meta: `the day's fastest ${what} here, measured · you wear the ${jerseyNote.jersey === "kom" ? "sprint" : "climber's"} jersey`, color }
      : jerseyNote.won
      ? { kind: JERSEY_WORDS[jerseyNote.jersey], name: "Yours", meta: `the day's fastest ${what} here, measured`, color }
      : jerseyNote.beaten ? { kind: JERSEY_WORDS[jerseyNote.jersey], name: "Taken", meta: `someone rode the ${what} faster today`, color: "#8b949e" }
      : { kind: JERSEY_WORDS[jerseyNote.jersey], name: "Over", meta: `your ${what} time is over a day old`, color: "#8b949e" }, 5000, jerseyNote.won ? 2 : 0);
  }, [jerseyNote]);

  // Out of a race at its start: why (the race panel just went).
  useEffect(() => {
    if (!raceOut || raceOut.id === atMount.current.raceOut) return;
    show({ kind: "race", name: "Out at the start", meta: raceOut.noReading ? "no power reading from your trainer: wake it or pedal, and join the next one" : "races are ridden on measured power", color: "#8b949e" }, 6000);
  }, [raceOut]);

  // Ride ons: one from someone, yours gone through, or none to give (no one in the riders list).
  useEffect(() => {
    if (!rideOn || rideOn === atMount.current.rideOn) return;
    if (rideOn.kind === "from") show({ kind: "ride on", name: rideOn.name, meta: "gave you a ride on", color: "#2ecc71" }, 4000);
    else if (rideOn.kind === "to") show({ kind: "ride on · sent", name: rideOn.name, color: "#f0c93a" }, 2500);
    else show({ kind: "ride on", name: "No one near", meta: "ride ons go to the riders listed near you", color: "#8b949e" }, 2500);
  }, [rideOn]);

  // Loops: a lap summary when the rider crosses the line.
  useEffect(() => {
    if (!lastLap || lastLap.id === atMount.current.lap) return;
    show({
      kind: lastLap.pb ? `Lap ${lastLap.lap} · personal best` : `Lap ${lastLap.lap} done`,
      name: lapClock(lastLap.timeMs),
      meta: `${fmtDistance(lastLap.distance, useUnits.getState().units)} · ↑ ${fmtClimb(lastLap.climb, useUnits.getState().units)}${lastLap.bestMs > 0 ? ` · best ${lapClock(lastLap.bestMs)}` : ""}`,
      color: lastLap.pb ? "#2ecc71" : "#f0c93a",
    }, 5000);
  }, [lastLap?.id]);

  // A route ridden whole for the first time: its badge (routeBadges.ts), over that lap's line.
  useEffect(() => {
    if (!routeBadge || routeBadge.id === atMount.current.badge) return;
    showNext({ kind: "route badge", name: mapTitle(getMap(), useUnits.getState().units), meta: "ridden whole for the first time", color: "#f0c93a" }, 7000, 2);
  }, [routeBadge?.id]);

  if (!banner || racing) return null;

  return (
    <div
      className="hud-segment-banner"
      role="status"
      style={{ ["--seg-accent" as unknown as string]: banner.color }}
    >
      <span className="hud-segment-banner-kind">
        <span className="hud-segment-banner-dot" />
        {banner.kind}
      </span>
      <span className="hud-segment-banner-name">{banner.name}</span>
      {banner.meta && <span className="hud-segment-banner-meta">{banner.meta}</span>}
    </div>
  );
}
