// Snapshots in binary (protocol v2, backend/SCALING.md): 18 bytes a rider instead of about 80 in
// JSON. A rider is named by its slot in the room (given in its `join` and the receiver's own in
// `welcome`); the numbers are the JSON snapshot's, as the room rounds them (centimetres, whole
// watts). Little-endian. The Go room writes the same bytes (room.go appendSnapRiderBinary).
//
//   frame:  u8 type (1) · u32 tick · f64 ts (Unix ms) · u16 count · count × entry
//   entry:  u16 slot · u32 s (cm) · u16 v (cm/s) · u16 power (W) · u16 lap · u16 draft (W)
//           · u8 cadence (rpm; 255: none) · u8 flags (1: celebrating) · i16 tow (tenths of N)

export const SNAP_FRAME = 1, SNAP_HEAD_BYTES = 15, SNAP_ENTRY_BYTES = 18;
const NO_CADENCE = 255;

/** One rider as a snapshot entry carries it (the JSON snapshot's numbers, by slot). */
export interface SlotSnap { slot: number; s: number; v: number; lap: number; power: number; draft: number; cadence?: number; tow?: number; celebrating?: boolean }

const u16 = (x: number) => Math.max(0, Math.min(65535, Math.round(x)));

/** Writes a rider's entry at `at` in `view`. */
export function writeSnapEntry(view: DataView, at: number, r: SlotSnap) {
  view.setUint16(at, r.slot, true);
  view.setUint32(at + 2, Math.max(0, Math.min(4294967295, Math.round(r.s * 100))), true);
  view.setUint16(at + 6, u16(r.v * 100), true);
  view.setUint16(at + 8, u16(r.power), true);
  view.setUint16(at + 10, u16(r.lap), true);
  view.setUint16(at + 12, u16(r.draft), true);
  view.setUint8(at + 14, r.cadence === undefined ? NO_CADENCE : Math.max(0, Math.min(254, Math.round(r.cadence))));
  view.setUint8(at + 15, r.celebrating ? 1 : 0);
  view.setInt16(at + 16, Math.max(-32768, Math.min(32767, Math.round((r.tow ?? 0) * 10))), true);
}

/** A rider's entry on its own (a room writes each rider's once a tick, then copies them). */
export function snapEntry(r: SlotSnap): Uint8Array {
  const b = new Uint8Array(SNAP_ENTRY_BYTES);
  writeSnapEntry(new DataView(b.buffer), 0, r);
  return b;
}

/** A frame of these entries. */
export function snapFrame(tick: number, ts: number, entries: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(SNAP_HEAD_BYTES + entries.length * SNAP_ENTRY_BYTES), view = new DataView(out.buffer);
  view.setUint8(0, SNAP_FRAME);
  view.setUint32(1, tick >>> 0, true);
  view.setFloat64(5, ts, true);
  view.setUint16(13, entries.length, true);
  entries.forEach((e, i) => out.set(e, SNAP_HEAD_BYTES + i * SNAP_ENTRY_BYTES));
  return out;
}

/** A frame read back (null: not a snapshot frame, or cut short). */
export function readSnapFrame(data: ArrayBuffer | Uint8Array): { tick: number; ts: number; riders: SlotSnap[] } | null {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length < SNAP_HEAD_BYTES || bytes[0] !== SNAP_FRAME) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), count = view.getUint16(13, true);
  if (bytes.length !== SNAP_HEAD_BYTES + count * SNAP_ENTRY_BYTES) return null;
  const riders: SlotSnap[] = [];
  for (let i = 0, at = SNAP_HEAD_BYTES; i < count; i++, at += SNAP_ENTRY_BYTES) {
    const cadence = view.getUint8(at + 14), flags = view.getUint8(at + 15), tow = view.getInt16(at + 16, true) / 10;
    riders.push({
      slot: view.getUint16(at, true), s: view.getUint32(at + 2, true) / 100, v: view.getUint16(at + 6, true) / 100,
      power: view.getUint16(at + 8, true), lap: view.getUint16(at + 10, true), draft: view.getUint16(at + 12, true),
      ...(cadence !== NO_CADENCE ? { cadence } : {}), ...(tow ? { tow } : {}), ...(flags & 1 ? { celebrating: true } : {}),
    });
  }
  return { tick: view.getUint32(1, true), ts: view.getFloat64(5, true), riders };
}
