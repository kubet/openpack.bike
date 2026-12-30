// Wahoo KICKRs from before their 2021 FTMS firmware (and the SNAP, which never got it) take control
// on a Wahoo characteristic inside the Cycling Power service: unlock, then ERG targets. Only ERG is
// used here (its bytes agree across every open implementation); openpack's virtual gears drive the
// road through ERG targets, so the ride is the same. Each command is acknowledged `01 <op> 01`.
import { gattWrite } from "./gattWrite";
import { deviceTrace } from "./diagnostics";
import type { TrainerControl } from "./types";

export const WAHOO_CONTROL = "a026e005-0a7d-4ab3-97fa-f1500f9feb8b";
const UNLOCK = Uint8Array.of(0x20, 0xee, 0xfc), ERG = 0x42;

export class WahooLegacyControl implements TrainerControl {
  readonly simulation = false;
  readonly erg = true;
  /** A guard: the trainer doesn't say the most it makes (`ratedMaxW`), so smart gears take 600 W. */
  readonly powerRange = { min: 0, max: 2000, step: 1 };
  readonly ratedMaxW?: number;
  lastTarget: TrainerControl["lastTarget"];
  private queue: Promise<unknown> = Promise.resolve();
  private pending: { opcode: number; resolve: () => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  private enabled = false;
  private closed = false;
  constructor(private readonly characteristic: BluetoothRemoteGATTCharacteristic, private readonly timeoutMs = 3000) {
    characteristic.addEventListener("characteristicvaluechanged", this.onValue);
  }
  private onValue = (event: Event) => {
    const data = (event.target as BluetoothRemoteGATTCharacteristic).value, pending = this.pending;
    if (!data || data.byteLength < 3 || data.getUint8(0) !== 0x01 || !pending || data.getUint8(1) !== pending.opcode) return;
    clearTimeout(pending.timer); this.pending = null;
    if (data.getUint8(2) === 0x01) pending.resolve(); else pending.reject(new Error(`Trainer rejected the command (code ${data.getUint8(2)}).`));
  };
  /** One command at a time; a lost acknowledgement is retried once (these writes are known to drop). */
  private command(bytes: Uint8Array<ArrayBuffer>, tries = 2): Promise<void> {
    const attempt = () => new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending = null; reject(Object.assign(new Error("Trainer did not acknowledge the control command."), { timeout: true })); }, this.timeoutMs);
      this.pending = { opcode: bytes[0], resolve, reject, timer };
      deviceTrace(this.characteristic.service?.device?.id ?? "trainer-control", "Wahoo command", bytes);
      Promise.resolve().then(() => gattWrite(this.characteristic, bytes)).catch(error => { if (this.pending?.timer === timer) { clearTimeout(timer); this.pending = null; reject(error); } });
    });
    const operation = this.queue.then(async () => {
      if (this.closed) throw new Error("Trainer control needs reconnecting.");
      for (let i = 1; ; i++) { try { return await attempt(); } catch (error) { if (i >= tries || this.closed) throw error; } }
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
  async enable() { await this.command(UNLOCK); this.enabled = true; await this.writePower(0); }
  async disable() { this.enabled = false; await this.writePower(0); }
  async setGrade() { throw new Error("This trainer takes power targets (ERG), not a grade."); }
  async setSimulation() { throw new Error("This trainer takes power targets (ERG), not a grade."); }
  async setPower(watts: number) { if (!this.enabled) return; await this.writePower(watts); }
  private async writePower(watts: number) {
    const w = Math.round(Math.max(0, Math.min(2000, Number.isFinite(watts) ? watts : 0)));
    await this.command(Uint8Array.of(ERG, w & 0xff, (w >> 8) & 0xff));
    this.lastTarget = { kind: "power", watts: w };
  }
  dispose() {
    this.closed = true; this.enabled = false;
    this.characteristic.removeEventListener("characteristicvaluechanged", this.onValue);
    if (this.pending) { clearTimeout(this.pending.timer); this.pending.reject(new Error("Trainer disconnected")); this.pending = null; }
  }
}
