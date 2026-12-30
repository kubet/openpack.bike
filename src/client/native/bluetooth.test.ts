import { beforeEach, expect, test } from "bun:test";
import { deviceFilters } from "../ble/deviceManager";
import { listenToNative, toBase64, type NativeEvent } from "./bridge";
import { canonicalUuid, matchesRequest, nativeBluetooth, type Advert } from "./bluetooth";

const HR = canonicalUuid(0x180d), MEASUREMENT = canonicalUuid(0x2a37), FTMS = canonicalUuid(0x1826), CONTROL = canonicalUuid(0x2ad9);

test("UUIDs take Web Bluetooth's 128-bit lower-case form", () => {
  expect(canonicalUuid(0x180d)).toBe("0000180d-0000-1000-8000-00805f9b34fb");
  expect(canonicalUuid("6E40FEC1-B5A3-F393-E0A9-E50E24DCCA9E")).toBe("6e40fec1-b5a3-f393-e0a9-e50e24dcca9e");
  expect(canonicalUuid("heart_rate")).toBe(HR);
  expect(() => canonicalUuid("not-a-uuid")).toThrow(TypeError);
});

const ad = (over: Partial<Advert>): Advert => ({ id: "x", name: null, rssi: -60, services: [], manufacturer: [], ...over });

test("the chooser offers what the game's own filters ask for", () => {
  const trainer = ad({ name: "Wahoo KICKR 1234", services: [FTMS, canonicalUuid(0x1818)] }), strap = ad({ name: "HRM-Pro", services: [HR] });
  const tacx = ad({ name: "Tacx Flux 2" }), click2 = ad({ name: "Zwift Click", manufacturer: [{ company: 0x094a, data: toBase64(Uint8Array.of(0x0b, 1, 2)) }] });
  const control = { filters: deviceFilters("control", "auto") }, hr = { filters: deviceFilters("hr", "auto") }, pads = { filters: deviceFilters("controller", "click2") };
  expect([trainer, strap, tacx].map(d => matchesRequest(d, control))).toEqual([true, false, true]);
  expect([trainer, strap].map(d => matchesRequest(d, hr))).toEqual([false, true]);
  // Click 2 advertises only maker data: Zwift's company id and a type byte.
  expect(matchesRequest(click2, pads)).toBe(true);
  expect(matchesRequest(ad({ manufacturer: [{ company: 0x094a, data: toBase64(Uint8Array.of(0x05)) }] }), pads)).toBe(false);
  expect(matchesRequest(ad({ manufacturer: [{ company: 0x0001, data: toBase64(Uint8Array.of(0x0b)) }] }), pads)).toBe(false);
  // Show all: anything with a name.
  expect([strap, ad({})].map(d => matchesRequest(d, { acceptAllDevices: true }))).toEqual([true, false]);
});

// A fake app: one heart strap with a control point, answering as companion/ios's Bridge.swift does.
let calls: Record<string, unknown>[] = [], connected = false, failNext = "";
function emit(event: NativeEvent) { (globalThis as unknown as { __openpackNative: (e: NativeEvent) => void }).__openpackNative(event); }
beforeEach(() => {
  calls = []; connected = false; failNext = "";
  const store = new Map<string, string>([["op:app-bluetooth", JSON.stringify([{ id: "strap", name: "HRM-Pro" }])]]);
  Object.assign(globalThis, {
    window: globalThis,
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
    webkit: { messageHandlers: { openpack: { postMessage: async (m: Record<string, unknown>) => {
      calls.push(m);
      if (failNext) { const name = failNext; failNext = ""; return { ok: false, error: { name, message: "The device went away." } }; }
      switch (m.op) {
        case "connect": connected = true; return { ok: true };
        case "disconnect": connected = false; return { ok: true };
        case "services": return { ok: true, value: [HR].filter(s => !m.service || s === m.service) };
        case "characteristics": return { ok: true, value: [{ uuid: MEASUREMENT, properties: ["notify"] }, { uuid: CONTROL, properties: ["write", "indicate"] }].filter(c => !m.characteristic || c.uuid === m.characteristic) };
        case "read": return { ok: true, value: toBase64(Uint8Array.of(0, 77)) };
        default: return { ok: true };
      }
    } } } },
  });
  listenToNative();
});

test("a remembered device connects, notifies, writes and reports a drop, as in Chrome", async () => {
  const bluetooth = nativeBluetooth();
  const [device] = await bluetooth.getDevices();
  expect(device.id).toBe("strap");
  expect((await bluetooth.getDevices())[0]).toBe(device);
  await expect(device.gatt.getPrimaryService(0x180d)).rejects.toMatchObject({ name: "NetworkError" });
  await device.gatt.connect();
  expect(device.gatt.connected).toBe(true);
  const service = await device.gatt.getPrimaryService(0x180d);
  await expect(device.gatt.getPrimaryService(0x1826)).rejects.toMatchObject({ name: "NotFoundError" });
  const hr = await service.getCharacteristic(0x2a37);
  expect(await service.getCharacteristic(0x2a37)).toBe(hr);
  expect(hr.properties.notify && !hr.properties.write).toBe(true);
  const beats: number[] = [];
  hr.addEventListener("characteristicvaluechanged", e => beats.push((e.target as typeof hr).value!.getUint8(1)));
  await hr.startNotifications();
  expect(calls.at(-1)).toMatchObject({ op: "notify", id: "strap", service: HR, characteristic: MEASUREMENT, on: true });
  emit({ type: "value", id: "strap", service: HR, characteristic: MEASUREMENT, value: toBase64(Uint8Array.of(0, 142)) });
  expect(beats).toEqual([142]);
  // A read fires the event too (Chrome does) and keeps the value.
  expect((await hr.readValue()).getUint8(1)).toBe(77);
  expect(beats).toEqual([142, 77]);
  const control = await service.getCharacteristic(0x2ad9);
  await control.writeValueWithResponse(Uint8Array.of(5, 200, 0));
  expect(calls.at(-1)).toMatchObject({ op: "write", characteristic: CONTROL, value: toBase64(Uint8Array.of(5, 200, 0)), withResponse: true });
  await control.writeValue(new Uint8Array([9, 1, 2, 3]).subarray(1, 3));
  expect(calls.at(-1)).toMatchObject({ value: toBase64(Uint8Array.of(1, 2)), withResponse: true });
  await expect(hr.writeValueWithoutResponse(new Uint8Array(513))).rejects.toMatchObject({ name: "InvalidModificationError" });
  failNext = "NetworkError";
  await expect(control.writeValueWithResponse(Uint8Array.of(0))).rejects.toMatchObject({ name: "NetworkError", message: "The device went away." });
  // The app says the link dropped: one event, objects of the old link go quiet.
  let drops = 0;
  device.addEventListener("gattserverdisconnected", () => drops++);
  emit({ type: "disconnected", id: "strap" });
  emit({ type: "disconnected", id: "strap" });
  expect([drops, device.gatt.connected]).toEqual([1, false]);
  emit({ type: "value", id: "strap", service: HR, characteristic: MEASUREMENT, value: toBase64(Uint8Array.of(0, 99)) });
  expect(beats).toEqual([142, 77]);
  await expect(hr.readValue()).rejects.toMatchObject({ name: "NetworkError" });
  // Reconnected: fresh objects; disconnect() is announced like a drop.
  await device.gatt.connect();
  const again = await (await device.gatt.getPrimaryService(0x180d)).getCharacteristic(0x2a37);
  expect(again).not.toBe(hr);
  device.gatt.disconnect();
  expect([drops, device.gatt.connected, calls.at(-1)?.op]).toEqual([2, false, "disconnect"]);
});

test("disconnect() during connect() cancels it", async () => {
  const [device] = await nativeBluetooth().getDevices();
  const pending = device.gatt.connect();
  device.gatt.disconnect();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(device.gatt.connected).toBe(false);
});

test("requestDevice checks its options as Chrome does", async () => {
  const bluetooth = nativeBluetooth();
  await expect(bluetooth.requestDevice({})).rejects.toThrow(TypeError);
  await expect(bluetooth.requestDevice({ acceptAllDevices: true, filters: [{ services: [0x180d] }] })).rejects.toThrow(TypeError);
  await expect(bluetooth.requestDevice({ filters: [{}] })).rejects.toThrow(TypeError);
});
