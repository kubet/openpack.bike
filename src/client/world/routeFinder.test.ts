import { expect, test } from "bun:test";
import { TICK_DT } from "@shared/protocol";
import { loadMap, mapExists, mapVersion } from "../../server/mapLoader";
import { Room } from "../../server/room";
import { routeWorks } from "../../server/routeWork";

// Minimal localStorage and window for the stores.
const memory = new Map<string, string>();
(globalThis as { window?: unknown }).window ??= { addEventListener() {}, removeEventListener() {} };
(globalThis as { localStorage?: unknown }).localStorage ??= { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) };
const { basisLabel, minutesLabel, onKeyboard, routeFit } = await import("./routeFinder");
const { useSensors } = await import("../ble/state");

const shapeOf = async (name: string) => (await routeWorks({ load: loadMap, exists: mapExists, version: n => mapVersion(n) }, 10, null)(name))!.shape;

/** The room's physics for one rider alone, of a set weight: on the keyboard with the pedal held
 *  down, or on a trainer's steady watts. Seconds to ride the route (a lap of a loop). */
async function roomSeconds(name: string, kg: number, trainerW?: number) {
  const map = await loadMap(name), room = new Room(map) as unknown as { add: Room["add"]; integrate(r: unknown): void };
  const r = room.add({ data: { id: "r" }, send() {} } as unknown as Parameters<Room["add"]>[0], "R", undefined, undefined, undefined, undefined, kg);
  r.brake = 0; r.pedal = 1;
  if (trainerW !== undefined) r.trainerPower = trainerW;
  let t = 0;
  while (map.closed === false ? r.s < map.length : r.lap < 1) { r.inputAt = Date.now(); room.integrate(r); t += TICK_DT; }
  return t;
}

// Summit Road said 2 h 11 to a rider on the keyboard (65% of the 200 W default FTP): alone, the room
// rides the keyboard at 220 W and 75 kg, whatever weight was set, in 1 h 21. (A climb and a flat
// time trial: the weight, and the drag that comes with it.)
test("a route's time is the room's for this rider alone: the keyboard's at any weight set, a trainer's at 65% of FTP at the rider's", async () => {
  const crit = await shapeOf("harbour_crit");
  for (const name of ["summit_road", "coastline_tt"]) {
    const shape = await shapeOf(name);
    for (const kg of [60, 95]) expect(Math.abs(routeFit(shape, 0, true, 200, kg).lapMinutes * 60 / await roomSeconds(name, kg) - 1)).toBeLessThan(.02);
    // On a trainer at 250 W FTP, 95 kg: 163 W at 95 kg.
    expect(Math.abs(routeFit(shape, 0, false, 250, 95).lapMinutes * 60 / await roomSeconds(name, 95, 163) - 1)).toBeLessThan(.02);
  }
  // As the list says it: a lap of Harbour Crit, on the keyboard at 95 kg and on that trainer.
  expect(minutesLabel(routeFit(crit, 0, true, 200, 95).lapMinutes)).toBe("6 min");
  expect(minutesLabel(routeFit(crit, 0, false, 250, 95).lapMinutes)).toBe("7 min");
  // Ride for 45 minutes: laps of the loop.
  expect(routeFit(crit, 45, true, 200, 95).laps).toBe(8);
});

test("the keyboard is what moves the rider: a trainer paired but the keyboard chosen is the keyboard", () => {
  useSensors.setState({ mode: "keyboard", sources: { power: "t", cadence: null, hr: null, control: "t" } });
  expect(onKeyboard(useSensors.getState())).toBe(true);
  useSensors.setState({ mode: "trainer" });
  expect(onKeyboard(useSensors.getState())).toBe(false);
  useSensors.setState({ mode: "keyboard", sources: { power: null, cadence: null, hr: null, control: null } });
});

test("the line says what the times are for: your FTP, the default one, or the keyboard alone", () => {
  expect(basisLabel(false, 250, true)).toBe("Times at an endurance effort: 163 W, 65% of your 250 W FTP.");
  expect(basisLabel(false, 200, false)).toBe("Times at an endurance effort: 130 W, 65% of the 200 W default FTP.");
  expect(basisLabel(true, 200, false)).toBe("Times on the keyboard, riding alone: 220 W.");
});
