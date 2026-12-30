import { expect, test } from "bun:test";
import { connectTrainer } from "./trainer";
import { FEC_NOTIFY, FEC_SERVICE, FEC_WRITE, fecMessage, fecTargetPower, fecTrack, fecWind, parseFecTrainerData } from "./fecControl";
import { WAHOO_CONTROL } from "./wahooControl";
import type { SensorReading } from "./types";

class Characteristic extends EventTarget {
  value?: DataView; writes: number[][] = []; onWrite?: (bytes: number[]) => void;
  async startNotifications() { return this; } async stopNotifications() { return this; }
  async writeValueWithResponse(bytes: Uint8Array) { const b = [...bytes]; this.writes.push(b); this.onWrite?.(b); }
  emit(bytes: number[]) { this.value = new DataView(Uint8Array.from(bytes).buffer); this.dispatchEvent(new Event("characteristicvaluechanged")); }
}
function device(services: Map<number | string, Map<number | string, Characteristic>>) {
  const object = new EventTarget() as EventTarget & { id: string; name: string; gatt: any }; object.id = "mock"; object.name = "Tacx Vortex 12345";
  object.gatt = { connected: false, connect: async () => { object.gatt.connected = true; return object.gatt; }, disconnect: () => { object.gatt.connected = false; object.dispatchEvent(new Event("gattserverdisconnected")); },
    getPrimaryService: async (id: number | string) => { const chars = services.get(id); if (!chars) throw new Error("Missing service"); return { getCharacteristic: async (c: number | string) => { const ch = chars.get(c); if (!ch) throw new Error("Missing characteristic"); return ch; } }; } };
  return object as unknown as BluetoothDevice;
}

test("FE-C messages: the ANT frame, its XOR checksum, and each page's units", () => {
  // Tacx's own example: 200 W target power.
  expect([...fecTargetPower(200)]).toEqual([0xa4, 0x09, 0x4f, 0x05, 0x31, 0xff, 0xff, 0xff, 0xff, 0xff, 0x20, 0x03, 0xa4 ^ 0x09 ^ 0x4f ^ 0x05 ^ 0x31 ^ 0xff ^ 0xff ^ 0xff ^ 0xff ^ 0xff ^ 0x20 ^ 0x03]);
  // 5% grade: (5 + 200) × 100 = 20500; rolling resistance 0.004 = 80 × 5e-5.
  expect([...fecTrack(.05, .004)].slice(4, 12)).toEqual([0x33, 0xff, 0xff, 0xff, 0xff, 20500 & 0xff, 20500 >> 8, 80]);
  // ρ·CdA 0.43 kg/m, 2 m/s headwind (7.2 km/h → 134), no extra drafting.
  expect([...fecWind(.43, 2)].slice(4, 12)).toEqual([0x32, 0xff, 0xff, 0xff, 0xff, 43, 134, 100]);
  expect(fecMessage([0x30, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0]).length).toBe(13);
  // The trainer's page 0x19: cadence 90, power 0x1F4 = 500 W (12 bits).
  expect(parseFecTrainerData(new DataView(Uint8Array.of(0xa4, 9, 0x4e, 5, 0x19, 1, 90, 0, 0, 0xf4, 0x31, 0, 0).buffer))).toEqual({ power: 500, cadence: 90 });
});

test("a Tacx without FTMS is controlled over FE-C, and reads power from its pages", async () => {
  const write = new Characteristic(), notify = new Characteristic(), readings: SensorReading[] = [];
  const sensor = await connectTrainer({ device: device(new Map([[FEC_SERVICE, new Map<number | string, Characteristic>([[FEC_WRITE, write], [FEC_NOTIFY, notify]])]])), role: "control", onReading: r => readings.push(r), onDisconnect: () => {} });
  expect(sensor.protocol).toBe("Tacx FE-C");
  expect(sensor.capabilities!.simulation && sensor.capabilities!.erg).toBe(true);
  notify.emit([0xa4, 9, 0x4e, 5, 0x19, 1, 88, 0, 0, 0xfa, 0x00, 0, 0]);
  expect(readings.find(r => r.kind === "power")?.value).toBe(250);
  const control = sensor.control!;
  await control.enable();
  await control.setPower(200);
  expect(write.writes.at(-1)!.slice(4, 12)).toEqual([0x31, 0xff, 0xff, 0xff, 0xff, 0xff, 0x20, 0x03]);
  await control.setSimulation({ grade: .05, windMps: 0, rollingResistance: .004, windResistance: .43 });
  expect(write.writes.slice(-2).map(w => w[4])).toEqual([0x32, 0x33]);
  await control.disable();
  expect(write.writes.at(-1)!.slice(4, 12)).toEqual([0x30, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0]);
  await sensor.disconnect();
});

test("an old KICKR is unlocked and held to ERG targets on Wahoo's characteristic, with acknowledgements", async () => {
  const cps = new Characteristic(), wahoo = new Characteristic();
  // The trainer acknowledges each command: 01 <opcode> 01.
  wahoo.onWrite = bytes => queueMicrotask(() => wahoo.emit([0x01, bytes[0], 0x01]));
  const sensor = await connectTrainer({ device: device(new Map([[0x1818, new Map<number | string, Characteristic>([[0x2a63, cps], [WAHOO_CONTROL, wahoo]])]])), role: "control", onReading: () => {}, onDisconnect: () => {} });
  expect(sensor.protocol).toBe("Wahoo");
  expect(sensor.capabilities!.erg).toBe(true);
  expect(sensor.capabilities!.simulation).toBe(false);
  await sensor.control!.enable();
  await sensor.control!.setPower(250);
  expect(wahoo.writes).toEqual([[0x20, 0xee, 0xfc], [0x42, 0, 0], [0x42, 0xfa, 0x00]]);
  await sensor.disconnect();
});

test("a lost Wahoo acknowledgement is retried once, then the command fails", async () => {
  const cps = new Characteristic(), wahoo = new Characteristic();
  let answered = 0;
  wahoo.onWrite = bytes => { if (bytes[0] === 0x20 || answered++ > 0) queueMicrotask(() => wahoo.emit([0x01, bytes[0], 0x01])); };
  const sensor = await connectTrainer({ device: device(new Map([[0x1818, new Map<number | string, Characteristic>([[0x2a63, cps], [WAHOO_CONTROL, wahoo]])]])), role: "control", onReading: () => {}, onDisconnect: () => {} });
  const { WahooLegacyControl } = await import("./wahooControl");
  const control = new WahooLegacyControl(wahoo as unknown as BluetoothRemoteGATTCharacteristic, 60);
  await control.enable();                       // ERG 0 needed a second try
  expect(wahoo.writes.filter(w => w[0] === 0x42).length).toBe(2);
  await sensor.disconnect();
});

test("a Wahoo command unanswered twice fails as a timeout, so the ride drops and reconnects the trainer", async () => {
  const wahoo = new Characteristic();
  wahoo.onWrite = bytes => { if (bytes[0] === 0x20) queueMicrotask(() => wahoo.emit([0x01, 0x20, 0x01])); };
  const { WahooLegacyControl } = await import("./wahooControl");
  const control = new WahooLegacyControl(wahoo as unknown as BluetoothRemoteGATTCharacteristic, 30);
  const failed = await control.enable().then(() => null, error => error as { timeout?: boolean });
  expect(failed?.timeout).toBe(true);
});
