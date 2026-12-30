// The ride menu's Boards: the route's timed segments and who is fastest on each (the room times them,
// the API keeps each rider's best), today or all time, all times or solo ones (ridden mostly out of
// a draft), on a trainer or on the keyboard. Your own row is marked, your place shown under the
// first ten when you are further down, and your own efforts in a line under each board.
import { useEffect, useState } from "react";
import { getMap, routeKey } from "../mapClient";
import { myEfforts, segmentBoard, useAccount } from "../account";
import { historyLine, lapClock, type Board, type MyEffort } from "../segmentBoards";
import { ordinal } from "../raceStandings";
import { fmtDistance, useUnits } from "../units";

const KIND: Record<string, string> = { sprint: "Sprint", kom: "Climb", descent: "Descent", rollers: "Rollers" };

export function SegmentBoards() {
  const segments = getMap().meta.segments ?? [], signedIn = useAccount(s => s.status === "signedIn"), units = useUnits(s => s.units);
  const [shown, setShown] = useState<"day" | "all" | "day-solo" | "all-solo">("day");
  const period = shown.startsWith("day") ? "day" : "all", solo = shown.endsWith("solo");
  const [mine, setMine] = useState<MyEffort[] | null>(null);
  useEffect(() => { let alive = true; if (signedIn) void myEfforts(routeKey()).then(e => { if (alive) setMine(e); }); return () => { alive = false; }; }, [signedIn]);
  // The boards are measured power's: the keyboard is for play (raceAccess.ts).
  const cat = "trainer";
  const [boards, setBoards] = useState<Record<string, Board | null | undefined>>({});
  useEffect(() => {
    let alive = true;
    setBoards({});
    for (const s of segments) void segmentBoard(routeKey(), s.id, cat, period, solo).then(b => { if (alive) setBoards(all => ({ ...all, [s.id]: b })); });
    return () => { alive = false; };
  }, [shown, cat]);
  return <div className="menu-boards">
    <div className="menu-fields">
      <label className="control-field">Board<select aria-label="Board" value={shown} onChange={e => setShown(e.target.value as typeof shown)}>
        <option value="day">The last 24 hours</option><option value="all">All time</option>
        <option value="day-solo">Solo, the last 24 hours</option><option value="all-solo">Solo, all time</option>
      </select></label>
    </div>
    {!signedIn && <p className="ride-save-note">Sign in to put your times on the boards: the room times every segment you ride on a trainer or power meter, over its start and end.</p>}
    {segments.map(s => {
      const board = boards[s.id];
      return <section key={s.id} className="menu-board" aria-label={`${s.name} board`}>
        <h3><b data-kind={s.kind ?? "segment"}>{KIND[s.kind ?? ""] ?? "Segment"}</b>{s.name}<small>{fmtDistance(s.endS >= s.startS ? s.endS - s.startS : getMap().length - s.startS + s.endS, units, 1)}</small></h3>
        {board === undefined ? <p className="menu-board-empty">Loading…</p>
          : board === null ? <p className="menu-board-empty">The boards can't be read right now.</p>
          : !board.rows.length ? <p className="menu-board-empty">No {solo ? "solo " : ""}times yet{period === "day" ? " today" : ""}: be the first.</p>
          : <ol>
              {board.rows.map(r => <li key={`${r.rank}-${r.name}-${r.at}`} data-you={r.you || undefined}><span>{ordinal(r.rank)}</span><span>{r.name}</span><b>{lapClock(r.ms)}</b></li>)}
              {board.you && !board.rows.some(r => r.you) && <li data-you><span>{ordinal(board.you.rank)}</span><span>{board.you.name} · of {board.riders}</span><b>{lapClock(board.you.ms)}</b></li>}
            </ol>}
        {(line => line && <p className="menu-board-mine op-mono">{line}</p>)(historyLine((mine ?? []).filter(e => e.segment === s.id && e.cat === cat), lapClock))}
      </section>;
    })}
  </div>;
}
