// Tacx trainers that never got FTMS firmware speak ANT+ FE-C over Bluetooth (Tacx's "FE-C over
// BLE", 2015): each command is one ANT message (sync A4, length 9, acknowledged data 4F, channel 5,
// an 8-byte FE-C page, XOR checksum) written to FEC_WRITE; the trainer's pages come back on
// FEC_NOTIFY. ERG is page 0x31, the road is pages 0x32 (air) and 0x33 (grade, rolling resistance),
// and page 0x30 at 0% lets the load go.
import { gattWrite } from "./gattWrite";
import { deviceTrace } from "./diagnostics";
import type { TrainerControl } from "./types";

export const FEC_SERVICE = "6e40fec1-b5a3-f393-e0a9-e50e24dcca9e";
export const FEC_NOTIFY = "6e40fec2-b5a3-f393-e0a9-e50e24dcca9e";
export const FEC_WRITE = "6e40fec3-b5a3-f393-e0a9-e50e24dcca9e";

/** One FE-C page as the 13-byte ANT message written to the trainer. */
export function fecMessage(page: number[]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(13);
  bytes.set([0xa4, 0x09, 0x4f, 0x05, ...page.slice(0, 8)]);
  let checksum = 0;
  for (let i = 0; i < 12; i++) checksum ^= bytes[i];
  bytes[12] = checksum;
  return bytes;
}
const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];

/** Page 0x31: target power in 0.25 W. */
export const fecTargetPower = (watts: number) => fecMessage([0x31, 0xff, 0xff, 0xff, 0xff, 0xff, ...u16(Math.round(Math.max(0, Math.min(4000, watts)) * 4))]);
/** Page 0x32: wind coefficient (ρ·CdA, 0.01 kg/m), wind (km/h + 127), drafting factor (0.01; the draft is already in the coefficient). */
export const fecWind = (coefficient: number, windMps: number) => fecMessage([0x32, 0xff, 0xff, 0xff, 0xff, Math.round(Math.max(0, Math.min(1.86, coefficient)) * 100), Math.round(Math.max(-127, Math.min(127, windMps * 3.6))) + 127, 100]);
/** Page 0x33: grade ((% + 200) × 100), rolling resistance (5e-5). */
export const fecTrack = (grade: number, rollingResistance: number) => fecMessage([0x33, 0xff, 0xff, 0xff, 0xff, ...u16(Math.round((Math.max(-.2, Math.min(.2, grade)) * 100 + 200) * 100)), Math.round(Math.max(0, Math.min(.0127, rollingResistance)) / 5e-5)]);
/** Page 0x30: basic resistance, in 0.5% of the trainer's range (0: no load). */
export const fecBasicResistance = (share: number) => fecMessage([0x30, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, Math.round(Math.max(0, Math.min(1, share)) * 200)]);

/** The trainer's page 0x19 (specific trainer data): cadence and power; null for other pages. */
export function parseFecTrainerData(data: DataView): { power: number; cadence: number } | null {
  if (data.byteLength < 12 || data.getUint8(0) !== 0xa4 || data.getUint8(4) !== 0x19) return null;
  const cadence = data.getUint8(6), power = data.getUint8(9) | ((data.getUint8(10) & 0x0f) << 8);
  return { power: power === 0xfff ? 0 : power, cadence: cadence === 0xff ? 0 : cadence };
}

/** Writes without acknowledgement (FE-C over BLE has none); one at a time, as the trainer asks. */
export class FecControl implements TrainerControl {
  readonly simulation = true;
  readonly erg = true;
  /** A guard: the trainer doesn't say the most it makes (`ratedMaxW`), so smart gears take 600 W. */
  readonly powerRange = { min: 0, max: 2000, step: 1 };
  readonly ratedMaxW?: number;
  lastTarget: TrainerControl["lastTarget"];
  private queue: Promise<unknown> = Promise.resolve();
  private enabled = false;
  private closed = false;
  constructor(private readonly characteristic: BluetoothRemoteGATTCharacteristic) {}
  private send(...messages: Uint8Array<ArrayBuffer>[]): Promise<void> {
    const operation = this.queue.then(async () => {
      if (this.closed) throw new Error("Trainer control needs reconnecting.");
      for (const m of messages) { deviceTrace(this.characteristic.service?.device?.id ?? "trainer-control", "FE-C command", m); await gattWrite(this.characteristic, m); }
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
  async enable() { this.enabled = true; await this.send(fecTrack(0, .004)); }
  async disable() { this.enabled = false; await this.send(fecBasicResistance(0)); this.lastTarget = undefined; }
  async setGrade(grade: number) { if (!this.enabled) return; await this.send(fecTrack(grade, .004)); this.lastTarget = { kind: "simulation", grade, windMps: 0 }; }
  async setPower(watts: number) {
    if (!this.enabled) return;
    await this.send(fecTargetPower(Number.isFinite(watts) ? watts : 0));
    this.lastTarget = { kind: "power", watts: Math.round(Math.max(0, watts)) };
  }
  async setSimulation(p: { grade: number; windMps: number; rollingResistance: number; windResistance: number }) {
    if (!this.enabled) return;
    await this.send(fecWind(p.windResistance, p.windMps), fecTrack(p.grade, p.rollingResistance));
    this.lastTarget = { kind: "simulation", grade: p.grade, windMps: p.windMps };
  }
  dispose() { this.closed = true; this.enabled = false; }
}
