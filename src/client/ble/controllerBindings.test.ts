import { afterEach, expect, test } from "bun:test";
import { controllerDisconnected, controllerPacket, DEFAULT_MAPPING, learnNextButton, onControllerAction, onControllerButton, useControllers, type ControlAction } from "./controllers";
import { gamepadPacket } from "./gamepad";
import { buttonLabel } from "./keyboardController";

afterEach(() => { for (const id of ["pad", "click"]) controllerDisconnected(id); learnNextButton(null); useControllers.setState({ entries: {}, mapping: { ...DEFAULT_MAPPING }, lastAction: "", testing: false }); });
const pressed = (n: number) => Array.from({ length: 17 }, (_, i) => ({ pressed: i === n, touched: false, value: i === n ? 1 : 0 }));

test("learning takes the next press before menu navigation, once", () => {
  const menu: string[] = [], actions: ControlAction[] = [];
  const offMenu = onControllerButton(b => { menu.push(b); return true; }), offActions = onControllerAction(a => actions.push(a));
  let learned = "";
  learnNextButton(b => { learned = b; });
  controllerPacket("pad", gamepadPacket({ buttons: pressed(0), axes: [0] }), 0, Infinity);
  expect(learned).toBe("a");
  expect(menu).toEqual([]);
  // The next press goes where it always went.
  controllerPacket("pad", gamepadPacket({ buttons: pressed(1), axes: [0] }), 10, Infinity);
  expect(menu).toEqual(["b"]);
  offMenu(); offActions();
});

test("a taught key or gamepad button is kept; one button does one thing", () => {
  const { setMapping } = useControllers.getState();
  setMapping("key-PageUp", "shift-up");
  setMapping("pad-10", "attack");
  setMapping("bogus", "shift-up");
  expect(useControllers.getState().mapping["key-PageUp"]).toBe("shift-up");
  expect(useControllers.getState().mapping["pad-10"]).toBe("attack");
  expect(useControllers.getState().mapping.bogus).toBeUndefined();
  expect(buttonLabel("key-PageUp")).toBe("Key Page Up");
  expect(buttonLabel("key-BracketRight")).toBe("Key ]");
  expect(buttonLabel("pad-10")).toBe("Gamepad button 10");
});

test("every gamepad button can be bound; a pad the browser can't lay out gives numbers", () => {
  expect(gamepadPacket({ buttons: pressed(5), axes: [0] }).buttons).toEqual(["shift-up"]);
  expect(gamepadPacket({ buttons: pressed(7), axes: [0] }).buttons).toEqual(["pad-7"]);
  expect(gamepadPacket({ buttons: pressed(5), axes: [0], mapping: "" as GamepadMappingType }).buttons).toEqual(["pad-5"]);
});

test("holding a gamepad shift keeps shifting; a Bluetooth button that went quiet does not", async () => {
  const shifts: ControlAction[] = [], off = onControllerAction(a => { if (a === "shift-up") shifts.push(a); });
  controllerPacket("pad", gamepadPacket({ buttons: pressed(5), axes: [0] }), performance.now(), Infinity);
  await Bun.sleep(820);
  const held = shifts.length;
  controllerPacket("pad", gamepadPacket({ buttons: pressed(-1), axes: [0] }), performance.now(), Infinity);
  await Bun.sleep(250);
  // One on the press, then every 180 ms after 400 ms held: 3 or 4 by 820 ms; none after release.
  expect(held).toBeGreaterThanOrEqual(3);
  expect(held).toBeLessThanOrEqual(4);
  expect(shifts.length).toBe(held);
  shifts.length = 0;
  controllerPacket("click", { model: "Click", buttons: ["plus"], steer: 0, brake: 0 }, performance.now(), 2500);
  await Bun.sleep(700);
  expect(shifts.length).toBe(1);
  off();
});
