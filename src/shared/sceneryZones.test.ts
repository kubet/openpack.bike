import { expect, test } from "bun:test";
import { ZONE_BLEND, zoneAtStation, zoneMarks } from "./sceneryZones";

const marks = zoneMarks([{ s: 1000, zone: "forest" }, { s: 5000, zone: "open" }], true);

test("a zone holds from its start to the next; a loop's last runs round to its first", () => {
  expect(marks[0]).toEqual({ s: 0, zone: "open" });
  expect(zoneAtStation(marks, 3000, .5)).toBe("forest");
  expect(zoneAtStation(marks, 7000, .5)).toBe("open");
  expect(zoneAtStation(zoneMarks([{ s: 1000, zone: "forest" }], false), 500, .5)).toBeNull();
  expect(zoneMarks(undefined, true)).toEqual([]);
});

test("where zones meet they mix over the blend: half and half at the line, all the new one past it", () => {
  const share = (s: number) => Array.from({ length: 1000 }, (_, k) => zoneAtStation(marks, s, (k + .5) / 1000)).filter(z => z === "open").length / 1000;
  expect(share(5000)).toBeCloseTo(.5, 1);
  expect(share(5000 + ZONE_BLEND)).toBe(1);
  expect(share(5000 - ZONE_BLEND)).toBe(0);
  expect(share(5000 + ZONE_BLEND / 2)).toBeCloseTo(.75, 1);
});
