// Who may race (the rooms keep the same rule: backend/internal/game/race.go, src/server/room.ts): a
// person with an account, on measured power (a smart trainer or a power meter). The keyboard is for
// play: no races, no boards, no records. The rider's state is read in raceAccessState.ts. At the gun
// the rooms also need a reading from the trainer (none for 3 s is none): a trainer paired but silent
// is out then, and the rider is told why (outAtTheGun).

import type { RaceView } from "@shared/protocol";

export type RaceNeed = "account" | "power";

/** What a race needs that the rider hasn't got (the account first), or null when they can race. */
export function raceNeed(signedIn: boolean, power: boolean): RaceNeed | null {
  if (!signedIn) return "account";
  if (!power) return "power";
  return null;
}

/** On measured power: riding on the trainer input with a power source paired that measures (a smart
 *  trainer or a power meter). A basic trainer's wheel-speed estimate isn't a measurement: the rooms
 *  take it out at the gun, as they do the keyboard. */
export function onMeasuredPower(mode: "keyboard" | "trainer", powerSource: string | null, estimated: boolean): boolean {
  return mode === "trainer" && !!powerSource && !estimated;
}

/** Why, in a sentence. */
export const RACE_NEED_TEXT: Record<RaceNeed, string> = {
  // (Both, said at once: a keyboard rider signed up and only then heard the trainer was needed too.)
  account: "Races are for riders with an account, on a smart trainer or a power meter. Signing in is free.",
  power: "Races are ridden on a smart trainer or a power meter: the keyboard is for play, and a basic trainer's wheel-speed estimate isn't measured.",
};

/** Out at the gun: in the race's countdown, then, from its start, the race under way without you or
 *  called off (alone in it, it is). Leaving before the start isn't, however near it (`left`: the race
 *  this rider asked to leave). The rooms say nothing of it: the rider's panel just went. */
export function outAtTheGun(before: RaceView | null, race: RaceView | null, me: string, serverNow: number, left: number | null = null): boolean {
  if (!before || before.phase !== "countdown" || !before.entrants.some(e => e.id === me) || before.id === left || serverNow < before.startAt - 500) return false;
  return !race || race.id === before.id && race.phase !== "countdown" && !race.entrants.some(e => e.id === me);
}
