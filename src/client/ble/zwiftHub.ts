// Zwift's own trainer protocol: trainers that shift by themselves (Zwift Hub Classic and One,
// KICKR CORE Zwift One, JetBlack Victory…). Sent the road (grade, wind, rolling resistance, air) and
// the virtual gear's ratio, the trainer makes the load at its own flywheel speed, as Zwift's virtual
// shifting does: a shift is felt at once, with no ERG target chasing the legs.
//
// Wire format (Makinolo, "The Zwift trainer protocol", 2024, and qdomyos-zwift's Zwift Hub driver,
// whose recorded bytes the tests check): on the controllers' characteristics (zwiftProtocol.ts),
// after "RideOn" + 02 01, commands are opcode 04 + a protobuf HubCommand:
//   HubCommand { 3: power target (W, unused here: ERG goes over FTMS); 4: SimulationParam; 5: PhysicalParam }
//   SimulationParam { 1: wind (m/s × 100, sint32); 2: incline (% × 100, sint32); 3: CWa (ρ·CdA × 10000); 4: Crr × 100000 }
//   PhysicalParam { 2: gear ratio × 10000; 4: bike kg × 100; 5: rider kg × 100 }
// Opcode 00 with field 1 = 520 asks the trainer for its gear ratio (sent after each gear, as Zwift does).
import { gattWrite } from "./gattWrite";

/** "RideOn" and the app's protocol version, as Zwift opens a session with a trainer. */
export const HUB_RIDE_ON = Uint8Array.of(0x52, 0x69, 0x64, 0x65, 0x4f, 0x6e, 0x02, 0x01);
/** The session's next message as Zwift sends it (its meaning undocumented). */
const HUB_HELLO = Uint8Array.of(0x41, 0x08, 0x05);
/** Asks for the gear ratio in use (field 1 = 520): Zwift's way to have a new gear taken up. */
export const HUB_GEAR_QUERY = Uint8Array.of(0x00, 0x08, 0x88, 0x04);

function varint(value: number): number[] {
  const out: number[] = [];
  let v = Math.max(0, Math.floor(value));
  while (v >= 128) { out.push((v % 128) | 128); v = Math.floor(v / 128); }
  out.push(v);
  return out;
}
const uintField = (field: number, value: number) => [...varint(field * 8), ...varint(value)];
// sint32: zigzag (0 → 0, −1 → 1, 1 → 2, …).
const sintField = (field: number, value: number) => uintField(field, value >= 0 ? value * 2 : -value * 2 - 1);
const messageField = (field: number, bytes: number[]) => [...varint(field * 8 + 2), ...varint(bytes.length), ...bytes];

export interface HubSimulation { windMps: number; grade: number; cwa: number; crr: number }
export interface HubPhysical { gearRatio?: number; bikeKg?: number; riderKg?: number }

/** A HubCommand (opcode 04): the road, and the physical setup (only what is given). (ERG targets go
 *  over FTMS, which these trainers speak too.) */
export function hubCommand(command: { simulation?: HubSimulation; physical?: HubPhysical }): Uint8Array<ArrayBuffer> {
  const body: number[] = [];
  if (command.simulation) {
    const s = command.simulation;
    body.push(...messageField(4, [...sintField(1, Math.round(s.windMps * 100)), ...sintField(2, Math.round(s.grade * 10000)), ...uintField(3, Math.round(s.cwa * 10000)), ...uintField(4, Math.round(s.crr * 100000))]));
  }
  if (command.physical) {
    const p = command.physical, fields: number[] = [];
    if (p.gearRatio !== undefined) fields.push(...uintField(2, Math.round(p.gearRatio * 10000)));
    if (p.bikeKg !== undefined) fields.push(...uintField(4, Math.round(p.bikeKg * 100)));
    if (p.riderKg !== undefined) fields.push(...uintField(5, Math.round(p.riderKg * 100)));
    body.push(...messageField(5, fields));
  }
  return Uint8Array.from([0x04, ...body]);
}

/** What the trainer is sent while it shifts by itself. `grade` a fraction (0.05 = 5 %), `cwa` ρ·CdA (kg/m). */
export interface NativeRoad { grade: number; windMps: number; crr: number; cwa: number; gearRatio: number; riderKg: number; bikeKg: number }

/** A trainer's own virtual shifting over Zwift's protocol: opened once a connection, then sent the
 *  road and the gear as they change (a change too small to feel is not sent). */
export class ZwiftNativeGears {
  private started = false;
  /** What the trainer holds: its physical setup and its road, as last sent. */
  private physical: Pick<NativeRoad, "gearRatio" | "riderKg" | "bikeKg"> | null = null;
  private road: HubSimulation | null = null;
  constructor(private readonly write: BluetoothRemoteGATTCharacteristic) {}

  private send(bytes: Uint8Array<ArrayBuffer>) { return gattWrite(this.write, bytes); }

  /** Opens the session (once a connection): RideOn, then Zwift's hello. Every start (a mode taking
   *  over again) forgets what was sent: FTMS wrote its own flat road between, so the next update
   *  sends the gear and the road whole. */
  async start() {
    this.physical = this.road = null;
    if (this.started) return;
    await this.send(HUB_RIDE_ON);
    await this.send(HUB_HELLO);
    this.started = true;
  }

  /** Sends what changed since the session opened: the weights, the gear (then asks it back, as Zwift
   *  does), and the road. True when anything was written. */
  async update(road: NativeRoad): Promise<boolean> {
    const held = this.physical, was = this.road;
    const weights = !held || Math.abs(held.riderKg - road.riderKg) >= .05 || Math.abs(held.bikeKg - road.bikeKg) >= .05;
    const gear = !held || Math.abs(held.gearRatio - road.gearRatio) >= 1e-4;
    const simulation = !was || Math.abs(was.grade - road.grade) >= .0005 || Math.abs(was.windMps - road.windMps) >= .1 || Math.abs(was.cwa - road.cwa) >= .005 || Math.abs(was.crr - road.crr) >= .0001;
    if (weights || gear) {
      await this.send(hubCommand({ physical: { gearRatio: road.gearRatio, ...(weights ? { bikeKg: road.bikeKg, riderKg: road.riderKg } : {}) } }));
      await this.send(HUB_GEAR_QUERY);
      this.physical = { gearRatio: road.gearRatio, riderKg: weights ? road.riderKg : held!.riderKg, bikeKg: weights ? road.bikeKg : held!.bikeKg };
    }
    if (simulation) {
      const next = { windMps: road.windMps, grade: road.grade, cwa: road.cwa, crr: road.crr };
      await this.send(hubCommand({ simulation: next }));
      this.road = next;
    }
    return weights || gear || simulation;
  }
}
