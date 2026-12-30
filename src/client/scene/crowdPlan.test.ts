import { describe, expect, test } from "bun:test";
import { CROWD_M, crowdPlan } from "./crowdPlan";

const road = { length: 12000, closed: true, halfWidthAt: () => 4 };
const palettes = { shirts: 8, legs: 5, skins: 5 };

describe("crowdPlan", () => {
  test("a climb's top is lined on both sides, packed at the line, thin where the crowd begins", () => {
    const [fans] = crowdPlan(road, [{ id: "kom", name: "Rim", kind: "kom", startS: 3000, endS: 8500 }], palettes);
    expect(fans.length).toBeGreaterThan(120);
    expect(fans.length).toBeLessThan(260);
    expect(fans.every(f => f.s <= 8500 && f.s >= 8500 - CROWD_M.kom)).toBe(true);
    expect(fans.some(f => f.lateral < 0) && fans.some(f => f.lateral > 0)).toBe(true);
    const near = fans.filter(f => f.s > 8500 - 50).length, far = fans.filter(f => f.s < 8500 - CROWD_M.kom + 50).length;
    expect(near).toBeGreaterThan(far * 3);
  });

  test("everyone stands off the asphalt and its verge, facing back down the road", () => {
    const [fans] = crowdPlan(road, [{ id: "kom", name: "Rim", kind: "kom", startS: 3000, endS: 8500 }], palettes);
    for (const f of fans) {
      expect(Math.abs(f.lateral)).toBeGreaterThanOrEqual(5.6);
      expect(Math.abs(f.lateral)).toBeLessThanOrEqual(8);
      // Back down the road, and turned toward it: away from their own side.
      expect(Math.cos(f.face)).toBeLessThan(0);
      expect(Math.sin(f.face) * Math.sign(f.lateral)).toBeLessThan(0);
      expect(f.shirt).toBeLessThan(8); expect(f.legs).toBeLessThan(5); expect(f.skin).toBeLessThan(5);
    }
  });

  test("a sprint gets a short crowd, a short kick a share of its length, and bridges and other segments none", () => {
    const [sprint, kick] = crowdPlan(road, [
      { id: "s", name: "Sprint", kind: "sprint", startS: 0, endS: 1200 },
      { id: "k", name: "Kick", kind: "kom", startS: 1000, endS: 1250 },
      { id: "d", name: "Down", kind: "descent", startS: 5000, endS: 6000 },
    ], palettes);
    expect(sprint.every(f => f.s >= 1200 - CROWD_M.sprint)).toBe(true);
    expect(kick.every(f => f.s >= 1250 - 250 * .6)).toBe(true);
    expect(crowdPlan({ ...road, onDeck: s => s > 8300 }, [{ id: "kom", name: "Rim", kind: "kom", startS: 3000, endS: 8500 }], palettes)[0].every(f => f.s <= 8300)).toBe(true);
  });

  test("the same segment, the same crowd", () => {
    const a = crowdPlan(road, [{ id: "kom", name: "Rim", kind: "kom", startS: 3000, endS: 8500 }], palettes);
    expect(crowdPlan(road, [{ id: "kom", name: "Rim", kind: "kom", startS: 3000, endS: 8500 }], palettes)).toEqual(a);
  });
});
