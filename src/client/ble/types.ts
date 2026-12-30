import type {ZwiftNativeGears} from "./zwiftHub";
// Pluggable BLE-fitness-sensor types. The manager treats each sensor uniformly;
// individual files (heartRate.ts, power.ts, ftms.ts …) implement the GATT specifics.

export type SensorKind = "hr" | "power" | "cadence" | "speed" | "ftms" | "control" | "controller";
export type DeviceRole = "power"|"cadence"|"hr"|"control"|"controller";
export interface DeviceCapabilities {power:boolean;cadence:boolean;hr:boolean;simulation:boolean;erg:boolean;controller:boolean}
export const EMPTY_CAPABILITIES:DeviceCapabilities={power:false,cadence:false,hr:false,simulation:false,erg:false,controller:false};
export interface ControllerPacket {model:"Click"|"Click 2"|"Play"|"Ride"|"Bridge"|"Gamepad"|"Keyboard";buttons:string[];steer:number;brake:number;values?:Record<string,number>;gear?:number}
export interface TrainerControl {
  simulation:boolean;erg:boolean;powerRange:{min:number;max:number;step:number};
  /** The most the trainer says it makes (W): FTMS's supported power range, read on connecting.
   *  Absent when it doesn't say (its powerRange is then only a guard). */
  ratedMaxW?:number;
  lastTarget?:{kind:"power"|"simulation";watts?:number;grade?:number;windMps?:number};
  enable():Promise<void>;disable():Promise<void>;setGrade(grade:number):Promise<void>;setPower(watts:number,limit?:number):Promise<void>;
  setSimulation(parameters:{grade:number;windMps:number;rollingResistance:number;windResistance:number}):Promise<void>;
  /** The trainer's own calibration (FTMS spin-down), when it offers one: resolves with the speed band
   *  (km/h) to pass before coasting; `onStatus` then gets FTMS spin-down statuses (SPIN_DOWN). */
  startSpinDown?(onStatus:(status:number)=>void):Promise<{low:number;high:number}|null>;
  /** The trainer shifts by itself (Zwift's protocol, zwiftHub.ts): smart gears send it the road and
   *  the gear instead of watts. */
  native?:ZwiftNativeGears;
}

export interface SensorReading {
  kind: SensorKind;
  /** Primary value: BPM, Watts, RPM, m/s, etc. */
  value: number;
  /** Per-kind extras (e.g. RR intervals for HR, torque for power). */
  meta?: Record<string, unknown>;
  /** monotonic ms timestamp at parse time. */
  ts: number;
}

export interface ConnectedSensor {
  /** Stable id across reconnects (BluetoothDevice.id). */
  id: string;
  /** User-visible name. */
  name: string;
  kind: SensorKind;
  protocol?:string;
  capabilities?:DeviceCapabilities;
  control?:TrainerControl;
  /** Its power is estimated from wheel speed (a basic trainer's curve), not measured. */
  estimated?:boolean;
  /** Disconnect cleanly. Idempotent. */
  disconnect(): Promise<void>;
}

export type BleEvent =
  | { t: "scanning" }
  | { t: "connecting"; name: string }
  | { t: "connected"; sensor: ConnectedSensor }
  | { t: "disconnected"; id: string; kind: SensorKind }
  | { t: "data"; reading: SensorReading; id?:string }
  | { t: "raw"; kind: SensorKind; bytes: Uint8Array; ts: number }
  | { t: "error"; message: string };
