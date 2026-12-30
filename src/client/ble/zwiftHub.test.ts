import { expect, test } from "bun:test";
import { hubCommand, HUB_GEAR_QUERY, HUB_RIDE_ON, ZwiftNativeGears } from "./zwiftHub";

const hex = (bytes: Uint8Array) => [...bytes].map(b => b.toString(16).padStart(2, "0")).join(" ");

test("commands byte for byte as Zwift sends them (qdomyos-zwift's recorded Zwift Hub session)", () => {
  // Gear 2.4; then gear 2.4 with an 8.31 kg bike and an 85 kg rider.
  expect(hex(hubCommand({ physical: { gearRatio: 2.4 } }))).toBe("04 2a 04 10 c0 bb 01");
  expect(hex(hubCommand({ physical: { gearRatio: 2.4, bikeKg: 8.31, riderKg: 85 } }))).toBe("04 2a 0a 10 c0 bb 01 20 bf 06 28 b4 42");
  // The road: no wind, 1.73 %, Zwift's CWa 0.51 and Crr 0.004.
  expect(hex(hubCommand({ simulation: { windMps: 0, grade: .0173, cwa: .51, crr: .004 } }))).toBe("04 22 0b 08 00 10 da 02 18 ec 27 20 90 03");
  // A descent and a tailwind: negative values zigzagged (−0.85 % is 169, −1 m/s is 199).
  expect(hex(hubCommand({ simulation: { windMps: -1, grade: -.0085, cwa: .51, crr: .004 } }))).toBe("04 22 0c 08 c7 01 10 a9 01 18 ec 27 20 90 03");
  expect(hex(HUB_RIDE_ON)).toBe("52 69 64 65 4f 6e 02 01");
  expect(hex(HUB_GEAR_QUERY)).toBe("00 08 88 04");
});

test("a session: opened once, then only what changed is sent; a shift is the gear and its query", async () => {
  const writes: string[] = [];
  const characteristic = { properties: { write: true, writeWithoutResponse: false }, writeValueWithResponse: async (b: Uint8Array) => { writes.push(hex(b)); } } as unknown as BluetoothRemoteGATTCharacteristic;
  const gears = new ZwiftNativeGears(characteristic);
  await gears.start(); await gears.start();
  expect(writes).toEqual(["52 69 64 65 4f 6e 02 01", "41 08 05"]);
  const road = { grade: .02, windMps: 0, crr: .004, cwa: .4, gearRatio: 2.4, riderKg: 75, bikeKg: 8 };
  writes.length = 0;
  expect(await gears.update(road)).toBe(true);
  expect(writes).toEqual([hex(hubCommand({ physical: { gearRatio: 2.4, bikeKg: 8, riderKg: 75 } })), "00 08 88 04", hex(hubCommand({ simulation: { windMps: 0, grade: .02, cwa: .4, crr: .004 } }))]);
  // Nothing new: nothing sent; a grade change too small to feel, neither, and it isn't forgotten.
  writes.length = 0;
  expect(await gears.update(road)).toBe(false);
  expect(await gears.update({ ...road, grade: .0203 })).toBe(false);
  expect(await gears.update({ ...road, grade: .0206 })).toBe(true);
  expect(writes).toEqual([hex(hubCommand({ simulation: { windMps: 0, grade: .0206, cwa: .4, crr: .004 } }))]);
  // A shift: the gear (weights unchanged, not resent) and the query.
  writes.length = 0;
  await gears.update({ ...road, grade: .0206, gearRatio: 2.62 });
  expect(writes).toEqual(["04 2a 04 10 d8 cc 01", "00 08 88 04"]);
});

// Gears taking over again (ERG → Auto → gears around a free block): FTMS wrote its own flat road
// between, so the next update sends the gear and the road whole, not "nothing changed".
test("a session started again sends its gear and road whole", async () => {
  const writes: string[] = [];
  const characteristic = { properties: { write: true, writeWithoutResponse: false }, writeValueWithResponse: async (b: Uint8Array) => { writes.push(hex(b)); } } as unknown as BluetoothRemoteGATTCharacteristic;
  const gears = new ZwiftNativeGears(characteristic), road = { grade: .02, windMps: 0, crr: .004, cwa: .4, gearRatio: 2.4, riderKg: 75, bikeKg: 8 };
  await gears.start(); await gears.update(road);
  await gears.start(); writes.length = 0;
  expect(await gears.update(road)).toBe(true);
  expect(writes).toEqual([hex(hubCommand({ physical: { gearRatio: 2.4, bikeKg: 8, riderKg: 75 } })), "00 08 88 04", hex(hubCommand({ simulation: { windMps: 0, grade: .02, cwa: .4, crr: .004 } }))]);
});
