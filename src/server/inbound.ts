// What the Go rooms read of a person's message (backend/internal/game/room.go `inbound`): each field
// has its type, and a message with a field of another type isn't read at all (json.Unmarshal fails
// on it). The TypeScript room reads the same, so the two stay one room: a trainer's `est: true` made
// a measured racer here and no trainer there.
const NUMBERS = ["pedal", "brake", "seq", "attack", "ts", "s", "w", "wkg", "distance", "elapsed"] as const;
const STRINGS = ["t", "action", "to", "level"] as const, BOOLEANS = ["tt", "on"] as const;
const TRAINER = ["power", "cadence", "est"] as const;

const typed = (v: unknown, type: "number" | "string" | "boolean") => v === undefined || v === null || (typeof v === type && (type !== "number" || Number.isFinite(v)));

export function goReads(msg: unknown): boolean {
  if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return false;
  const m = msg as Record<string, unknown>, trainer = m.trainer;
  if (!NUMBERS.every(k => typed(m[k], "number")) || !STRINGS.every(k => typed(m[k], "string")) || !BOOLEANS.every(k => typed(m[k], "boolean"))) return false;
  return trainer === undefined || trainer === null || typeof trainer === "object" && !Array.isArray(trainer) && TRAINER.every(k => typed((trainer as Record<string, unknown>)[k], "number"));
}
